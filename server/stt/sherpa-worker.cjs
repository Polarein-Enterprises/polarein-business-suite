// Long-lived child process for the sherpa-onnx pieces that must not block the web/collab event loop (they are
// synchronous and CPU-bound): Silero voice-activity detection (MIT) and 3D-Speaker speaker embeddings (Apache-2.0).
// Spawned and talked to by server/stt/sherpa.ts. Protocol: one JSON object per line on stdin and stdout; audio is
// base64 16 kHz mono 16-bit little-endian PCM. Env: SHERPA_VAD_MODEL, SHERPA_EMBEDDING_MODEL.
const sherpa = require('sherpa-onnx-node');
const readline = require('node:readline');

const SR = 16000;
const MIN_EMBED_SAMPLES = Number(process.env.SHERPA_MIN_EMBED_MS || 1000) * 16;
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const toFloat = (b64) => {
  const b = Buffer.from(b64, 'base64');
  const i16 = new Int16Array(b.buffer, b.byteOffset, Math.floor(b.length / 2));
  const f = new Float32Array(i16.length);
  for (let i = 0; i < i16.length; i++) f[i] = i16[i] / 32768;
  return f;
};
const toB64 = (f) => {
  const i16 = new Int16Array(f.length);
  for (let i = 0; i < f.length; i++) i16[i] = Math.max(-32768, Math.min(32767, Math.round(f[i] * 32768)));
  return Buffer.from(i16.buffer).toString('base64');
};

let extractor = null;
const embed = (samples) => {
  if (!extractor || samples.length < MIN_EMBED_SAMPLES) return null;
  const s = extractor.createStream();
  s.acceptWaveform({ sampleRate: SR, samples });
  if (!extractor.isReady(s)) return null;
  return Array.from(extractor.compute(s));
};
if (process.env.SHERPA_EMBEDDING_MODEL) {
  extractor = new sherpa.SpeakerEmbeddingExtractor({ model: process.env.SHERPA_EMBEDDING_MODEL, numThreads: 2 });
}

const vads = new Map();
const newVad = (maxSec) =>
  new sherpa.Vad(
    {
      sileroVad: { model: process.env.SHERPA_VAD_MODEL, threshold: 0.5, minSilenceDuration: 0.3, minSpeechDuration: 0.25, maxSpeechDuration: maxSec, windowSize: 512 },
      sampleRate: SR,
      numThreads: 1,
      debug: false,
    },
    60,
  );
const drain = (sid, vad, withEmbedding) => {
  while (!vad.isEmpty()) {
    const seg = vad.front(false);
    vad.pop();
    out({ ev: 'seg', sid, startSample: seg.start, pcm: toB64(seg.samples), emb: withEmbedding ? embed(seg.samples) : null });
  }
};

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  let m;
  try {
    m = JSON.parse(line);
  } catch {
    return;
  }
  try {
    if (m.op === 'health') {
      out({ id: m.id, ok: true, sherpa: require('sherpa-onnx-node/package.json').version, vad: Boolean(process.env.SHERPA_VAD_MODEL), embedding: Boolean(extractor), dim: extractor ? extractor.dim : 0 });
    } else if (m.op === 'vad_open') {
      vads.set(m.sid, { vad: newVad(m.maxSpeechSec || 8), embed: m.embed !== false, fed: 0, speaking: false });
      out({ id: m.id, ok: true });
    } else if (m.op === 'vad_feed') {
      const v = vads.get(m.sid);
      if (v) {
        const f = toFloat(m.pcm);
        v.vad.acceptWaveform(f);
        v.fed += f.length;
        drain(m.sid, v.vad, v.embed);
        const d = v.vad.isDetected();
        if (d !== v.speaking) {
          v.speaking = d;
          out({ ev: 'speech', sid: m.sid, speaking: d, atSample: v.fed }); // lets the live session show words before the sentence ends
        }
      }
    } else if (m.op === 'vad_flush') {
      const v = vads.get(m.sid);
      if (v) {
        v.vad.flush();
        drain(m.sid, v.vad, v.embed);
      }
      out({ id: m.id, ok: true });
    } else if (m.op === 'vad_close') {
      vads.delete(m.sid);
      out({ id: m.id, ok: true });
    } else if (m.op === 'embed') {
      out({ id: m.id, ok: true, emb: embed(toFloat(m.pcm)) });
    } else if (m.op === 'embed_file') {
      const w = sherpa.readWave(m.path);
      if (w.sampleRate !== SR) throw new Error('need 16 kHz audio');
      // Enrolment: embed up to 20 s windows of the file and average, so one cough does not decide.
      const win = 20 * SR;
      const embs = [];
      for (let i = 0; i < w.samples.length && embs.length < 6; i += win) {
        const e = embed(w.samples.subarray(i, i + win));
        if (e) embs.push(e);
      }
      out({ id: m.id, ok: true, embs });
    } else out({ id: m.id, ok: false, error: `unknown op ${m.op}` });
  } catch (e) {
    out({ id: m.id, ok: false, error: String(e && e.message ? e.message : e).slice(0, 300) });
  }
});
rl.on('close', () => process.exit(0));
