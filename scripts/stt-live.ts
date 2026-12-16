// Streams one audio file through the live engine in real time (100 ms frames), the way the recorder does, and prints
// what comes back and when. Measures: first words after speech starts, delay of each finished line, speaker labels.
//   pnpm exec tsx --env-file=.env scripts/stt-live.ts <audio file> [--lang en|hi|hinglish] [--speakers]
import { execFileSync } from 'node:child_process';
import { createWhisper } from '../server/stt/whisper';
import { stopSherpa } from '../server/stt/sherpa';
import { stopServer } from '../server/stt/whisper-server';
import type { Language } from '../server/stt/types';

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith('--') && args[args.indexOf(a) - 1] !== '--lang');
const language = (args[args.indexOf('--lang') + 1] ?? 'hinglish') as Language;
if (!file) (console.error('Usage: stt-live.ts <audio> [--lang en|hi|hinglish] [--speakers]'), process.exit(1));
const pcm = execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', file, '-f', 's16le', '-ac', '1', '-ar', '16000', 'pipe:1'], { maxBuffer: 1 << 30 });
const s = await createWhisper().openLiveSession({ language, channel: 'mic', speakers: args.includes('--speakers') });
const t0 = Date.now();
const at = () => ((Date.now() - t0) / 1000).toFixed(2).padStart(6);
let first: number | undefined;
s.onPartial((t, ms) => ((first ??= Date.now() - t0), console.log(`${at()}s partial @${(ms / 1000).toFixed(1)}s: ${t}`)));
s.onFinal((segs) => {
  first ??= Date.now() - t0;
  for (const x of segs) console.log(`${at()}s FINAL   ${(x.startMs / 1000).toFixed(1)}-${(x.endMs / 1000).toFixed(1)}s [${x.speaker ?? '-'}] [${x.language}] ${x.text}  (lag ${(((Date.now() - t0) - x.endMs) / 1000).toFixed(1)}s)`);
});
s.onError((e) => console.error('ERROR', e.code, e.message));
for (let i = 0; i < pcm.length; i += 3200) {
  s.sendAudio(pcm.subarray(i, i + 3200));
  await new Promise((r) => setTimeout(r, 100 - Math.min(90, Math.max(0, Date.now() - t0 - (i / 3200 + 1) * 100 + 100)) * 0)); // 100 ms per frame
}
const tEnd = Date.now() - t0;
await s.finish();
console.log(`audio ${(pcm.length / 32000).toFixed(1)} s, streamed in ${(tEnd / 1000).toFixed(1)} s, flush took ${((Date.now() - t0 - tEnd) / 1000).toFixed(1)} s, first words at ${((first ?? 0) / 1000).toFixed(2)} s`);
stopSherpa();
stopServer();
