// dev-fake provider: scripted scrum lines, no network. Only for dev and tests (see fakeAllowed in index.ts).
import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { BYTES_PER_MS, SttError, isDevanagari, type FileResult, type LiveSession, type SpeechProvider, type SttSegment } from './types';

export const SCRIPT = [
  'Good morning sab log, chalo scrum start karte hain.',
  'Kal maine client dashboard ka layout finish kiya, आज charts pe kaam karunga.',
  'Aman will send the revised banner to the client by Friday.',
  'Priya, can you fix the login bug by tomorrow?',
  'Haan, मैं कल तक login bug fix kar dungi.',
  'Payment gateway integration abhi blocked hai, API keys नहीं मिलीं.',
  'Rahul, please follow up with the vendor for the keys today.',
  'We decided to ship v2 on Monday.',
  'Release notes ka draft Neha Thursday tak share karegi.',
  'QA ko staging build चाहिए by Wednesday evening.',
  'Any blockers on the mobile app? Nahi, sab theek chal raha hai.',
  'Theek hai, thanks everyone, कल same time milte hain.',
];

const LINE_MS = 3000;
const lang = (t: string) => (isDevanagari(t) ? 'hi' : 'en');

export function createFake(): SpeechProvider {
  const jobs = new Map<string, { readyAt: number; segments: SttSegment[] }>();

  return {
    id: 'dev-fake',
    capabilities: () => ({ live: true, batch: true, languages: ['en', 'hi', 'hinglish'], diarization: true, maxLiveMinutes: 240 }),

    async openLiveSession({ channel }) {
      let onPartial: (t: string, s: number) => void = () => {};
      let onFinal: (s: SttSegment[]) => void = () => {};
      let onClose: (i: { clean: boolean }) => void = () => {};
      let streamMs = 0;
      let line = 0; // index of the line being "spoken"
      let partialSent = false;
      let closed = false;

      const final = (endMs: number) => {
        const startMs = line * LINE_MS;
        const text = SCRIPT[line % SCRIPT.length];
        const speaker = channel === 'mic' ? `speaker_${(line % 2) + 1}` : undefined;
        onFinal([{ startMs, endMs, text, speaker, language: lang(text), confidence: 0.9 }]);
        line++;
        partialSent = false;
      };
      const end = () => {
        if (closed) return;
        closed = true;
        onClose({ clean: true });
      };

      const session: LiveSession = {
        sendAudio(pcm) {
          if (closed) return;
          streamMs += pcm.byteLength / BYTES_PER_MS;
          for (;;) {
            const start = line * LINE_MS;
            if (!partialSent && streamMs >= start + LINE_MS / 2) {
              const text = SCRIPT[line % SCRIPT.length];
              onPartial(text.slice(0, Math.ceil(text.length / 2)).trim(), start);
              partialSent = true;
            } else if (streamMs >= start + LINE_MS) final(start + LINE_MS);
            else break;
          }
        },
        onPartial: (cb) => void (onPartial = cb),
        onFinal: (cb) => void (onFinal = cb),
        onError: (_cb: (e: SttError) => void) => {},
        onClose: (cb) => void (onClose = cb),
        async finish() {
          if (!closed && streamMs > line * LINE_MS) final(Math.round(streamMs));
          end();
        },
        close: end,
      };
      return session;
    },

    async transcribeFile({ filePath, diarize }) {
      const durMs = await durationMs(filePath);
      const step = durMs / SCRIPT.length;
      const segments = SCRIPT.map((text, i) => ({
        startMs: Math.round(i * step),
        endMs: Math.round((i + 1) * step),
        text,
        speaker: diarize ? `speaker_${(i % 2) + 1}` : undefined,
        language: lang(text),
        confidence: 0.9,
      }));
      const jobId = randomUUID();
      jobs.set(jobId, { readyAt: Date.now() + 1000, segments });
      return { jobId };
    },

    async getFileResult(jobId): Promise<FileResult> {
      const j = jobs.get(jobId);
      if (!j) return { state: 'failed', error: new SttError('job_lost', 'Unknown job', true) };
      return Date.now() < j.readyAt ? { state: 'pending' } : { state: 'done', segments: j.segments };
    },
  };
}

async function durationMs(filePath: string): Promise<number> {
  try {
    const { stdout } = await promisify(execFile)('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', filePath]);
    const s = parseFloat(stdout);
    if (s > 0) return Math.round(s * 1000);
  } catch {}
  return Math.round(((await stat(filePath)).size / 16000) * 1000); // rough: ~128 kbps compressed audio
}
