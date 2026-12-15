// Compare speech providers on the firm's own recordings (spec 7.3, open input 7).
//   pnpm tsx --env-file=.env scripts/stt-compare.ts <folder> [--lang hinglish|hi|en] [--live] [--8k] [--show-text]
// Every audio file in <folder> goes through every configured real provider's batch API (and, with --live,
// through a live session streamed in real time via ffmpeg). An optional <name>.txt next to the audio is the
// reference transcript for word error rate. Transcript text is never printed unless --show-text is passed.
import { spawn, execFile } from 'node:child_process';
import { mkdtempSync, readdirSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, extname, basename } from 'node:path';
import { promisify } from 'node:util';
import { configuredProviders, getSpeechProvider, type Language, type SpeechProvider, type SttSegment } from '../server/stt/index';

// USD per audio hour. Check current pricing before deciding:
//   https://deepgram.com/pricing   https://www.sarvam.ai/api-pricing
const COST_PER_HOUR: Record<string, { batch: number; live: number }> = {
  deepgram: { batch: 0.0052 * 60, live: 0.0092 * 60 }, // Nova-3 multilingual pay-as-you-go
  sarvam: { batch: 30 / 85, live: 30 / 85 }, // ~₹30/hour at ~₹85/USD
};

const AUDIO = new Set(['.wav', '.mp3', '.m4a', '.mp4', '.webm', '.ogg', '.opus', '.flac', '.aac']);
const args = process.argv.slice(2);
const flag = (f: string) => args.includes(f);
const folder = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--lang');
const language = (args[args.indexOf('--lang') + 1] ?? 'hinglish') as Language;
if (!folder || (args.includes('--lang') && !['en', 'hi', 'hinglish'].includes(language))) {
  console.error('Usage: stt-compare.ts <folder> [--lang hinglish|hi|en] [--live] [--8k] [--show-text]');
  process.exit(1);
}
const ffmpegArgs = (input: string, extra: string[]) => ['-hide_banner', '-loglevel', 'error', '-i', input, ...extra];

// --- word error rate --------------------------------------------------------------------------
function words(s: string): string[] {
  // Lowercase, drop punctuation (incl. the Devanagari danda), keep letters + combining marks (matras) + digits.
  return s.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
}
function wer(ref: string, hyp: string): number {
  const r = words(ref), h = words(hyp);
  if (!r.length) return h.length ? 1 : 0;
  let prev = Array.from({ length: h.length + 1 }, (_, j) => j);
  for (let i = 1; i <= r.length; i++) {
    const cur = [i];
    for (let j = 1; j <= h.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (r[i - 1] === h[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[h.length] / r.length;
}

// --- runs -------------------------------------------------------------------------------------
async function durationS(file: string): Promise<number> {
  const { stdout } = await promisify(execFile)('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]);
  return parseFloat(stdout) || 0;
}
const joinText = (segs: SttSegment[]) => segs.map((s) => s.text).join(' ');

async function runBatch(p: SpeechProvider, file: string) {
  const t0 = Date.now();
  const { jobId } = await p.transcribeFile({ filePath: file, language, diarize: true });
  for (;;) {
    const r = await p.getFileResult(jobId);
    if (r.state === 'done') return { text: joinText(r.segments), seconds: (Date.now() - t0) / 1000, speakers: new Set(r.segments.map((s) => s.speaker).filter(Boolean)).size };
    if (r.state === 'failed') throw r.error;
    await new Promise((r) => setTimeout(r, 2000));
  }
}

/** Stream the file as 16 kHz PCM in real time; measure first-partial latency and mean final lag. */
async function runLive(p: SpeechProvider, file: string) {
  const s = await p.openLiveSession({ language, channel: 'mic' });
  const segs: SttSegment[] = [];
  const lags: number[] = [];
  let t0 = 0;
  let firstPartialS: number | undefined;
  s.onPartial(() => (firstPartialS ??= (Date.now() - t0) / 1000));
  s.onFinal((f) => {
    segs.push(...f);
    for (const x of f) lags.push(Date.now() - t0 - x.endMs);
  });
  let failure: Error | undefined;
  s.onError((e) => (failure = e));
  // -re paces reading at real time, so latencies match a real meeting.
  const ff = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-re', '-i', file, '-f', 's16le', '-ac', '1', '-ar', '16000', 'pipe:1']);
  let buf = Buffer.alloc(0);
  for await (const chunk of ff.stdout) {
    t0 ||= Date.now();
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 3200) (s.sendAudio(buf.subarray(0, 3200)), (buf = buf.subarray(3200)));
  }
  if (buf.length) s.sendAudio(buf);
  await s.finish();
  if (failure) throw failure;
  return { text: joinText(segs), firstPartialS, lagS: lags.length ? lags.reduce((a, b) => a + b, 0) / lags.length / 1000 : undefined };
}

// --- main -------------------------------------------------------------------------------------
const providers = configuredProviders().filter((id) => id !== 'dev-fake');
if (!providers.length) {
  console.error('No provider configured: set DEEPGRAM_API_KEY and/or SARVAM_API_KEY.');
  process.exit(1);
}
const files = readdirSync(folder).filter((f) => AUDIO.has(extname(f).toLowerCase())).sort();
if (!files.length) {
  console.error(`No audio files in ${folder}`);
  process.exit(1);
}
const tmp = mkdtempSync(join(tmpdir(), 'stt-compare-'));
const fmt = (n: number | undefined, d = 2) => (n === undefined || Number.isNaN(n) ? '–' : n.toFixed(d));
const rows: string[] = [];
const texts: string[] = [];
const totals = new Map<string, number[]>();

try {
  for (const f of files) {
    let input = join(folder, f);
    const refPath = join(folder, basename(f, extname(f)) + '.txt');
    const ref = existsSync(refPath) ? readFileSync(refPath, 'utf8') : undefined;
    if (flag('--8k')) {
      const out = join(tmp, basename(f, extname(f)) + '.8k.wav');
      await promisify(execFile)('ffmpeg', ffmpegArgs(input, ['-ac', '1', '-ar', '8000', out]));
      input = out;
    }
    const dur = await durationS(input);
    for (const id of providers) {
      const p = getSpeechProvider(id);
      const modes: ('batch' | 'live')[] = flag('--live') && p.capabilities().live ? ['batch', 'live'] : ['batch'];
      for (const mode of modes) {
        const label = `${f} | ${id} | ${mode}`;
        try {
          const r = mode === 'batch' ? await runBatch(p, input) : await runLive(p, input);
          const w = ref === undefined ? undefined : wer(ref, r.text);
          if (w !== undefined) totals.set(`${id} ${mode}`, [...(totals.get(`${id} ${mode}`) ?? []), w]);
          const delay = 'seconds' in r ? `${fmt(r.seconds, 1)} s (${fmt(r.seconds / dur, 2)}× RT)` : `first partial ${fmt(r.firstPartialS, 1)} s, final lag ${fmt(r.lagS, 1)} s`;
          const extra = 'speakers' in r ? `${r.speakers} speakers` : '';
          rows.push(`| ${label} | ${fmt(dur / 60, 1)} min | ${w === undefined ? 'no ref' : (w * 100).toFixed(1) + '%'} | ${delay} | $${fmt(COST_PER_HOUR[id]?.[mode])} | ${extra} |`);
          if (flag('--show-text')) texts.push(`### ${label}\n\n${r.text}\n`);
        } catch (e) {
          const err = e as { code?: string; retryable?: boolean; message?: string };
          rows.push(`| ${label} | ${fmt(dur / 60, 1)} min | error: ${err.code ?? 'error'}${err.retryable ? ' (retryable)' : ''} | – | – | |`);
        }
      }
    }
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

console.log(`\nLanguage: ${language}${flag('--8k') ? ', downsampled to 8 kHz' : ''}\n`);
console.log('| File / provider / mode | Length | WER | Delay | Cost per hour | Notes |');
console.log('|---|---|---|---|---|---|');
for (const r of rows) console.log(r);
if (totals.size) {
  console.log('\n| Provider / mode | Mean WER | Files with ref |\n|---|---|---|');
  for (const [k, errs] of totals) console.log(`| ${k} | ${((errs.reduce((a, b) => a + b, 0) / errs.length) * 100).toFixed(1)}% | ${errs.length} |`);
}
if (texts.length) console.log('\n' + texts.join('\n'));
