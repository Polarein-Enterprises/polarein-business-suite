// Deepgram adapter. Docs (Dec 2026):
//   live   https://developers.deepgram.com/reference/speech-to-text/listen-streaming
//   batch  https://developers.deepgram.com/reference/speech-to-text/listen-pre-recorded
//   multi  https://developers.deepgram.com/docs/multilingual-code-switching
//   diar.  https://developers.deepgram.com/docs/diarization (`diarize` is deprecated -> `diarize_model`)
import { openAsBlob } from 'node:fs';
import { extname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { SttError, normLang, normSpeaker, type FileResult, type Language, type SpeechProvider, type SttSegment } from './types';
import { call, liveSession, openSocket, requireKey, wsSocket, type AdapterOptions, type LiveEvent } from './transport';

// Nova-3 covers Hindi monolingually and code-switching (incl. Hindi) with language=multi.
const LANG: Record<Language, string> = { en: 'en-IN', hi: 'hi', hinglish: 'multi' };
const MODEL = 'nova-3';
const BASE = 'api.deepgram.com/v1/listen';

interface DgWord { word: string; punctuated_word?: string; start: number; end: number; confidence?: number; speaker?: number; language?: string }

/** Group consecutive words by speaker into segments. */
function wordsToSegments(words: DgWord[], fallbackLang?: string): SttSegment[] {
  const out: SttSegment[] = [];
  let cur: { words: DgWord[]; speaker?: number } | undefined;
  const flush = () => {
    if (!cur) return;
    const w = cur.words;
    const text = w.map((x) => x.punctuated_word ?? x.word).join(' ').trim();
    if (text) out.push({
      startMs: Math.round(w[0].start * 1000),
      endMs: Math.round(w[w.length - 1].end * 1000),
      text,
      speaker: normSpeaker(cur.speaker),
      language: majorityLang(w) ?? fallbackLang,
      confidence: avg(w.map((x) => x.confidence)),
    });
  };
  for (const w of words) {
    if (!cur || cur.speaker !== w.speaker) (flush(), (cur = { words: [], speaker: w.speaker }));
    cur.words.push(w);
  }
  flush();
  return out;
}

function majorityLang(words: DgWord[]): string | undefined {
  const n = new Map<string, number>();
  for (const w of words) if (w.language) n.set(w.language, (n.get(w.language) ?? 0) + 1);
  return normLang([...n].sort((a, b) => b[1] - a[1])[0]?.[0]);
}
const avg = (xs: (number | undefined)[]) => {
  const v = xs.filter((x): x is number => typeof x === 'number');
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : undefined;
};

/** One server message on the live socket -> partial / finals. `lang` fills language when the provider omits it. */
export function parseDeepgramLive(msg: any, lang?: string): LiveEvent {
  if (msg?.type !== 'Results') return {}; // Metadata, UtteranceEnd, SpeechStarted, non-fatal Error (SchemaError)
  const alt = msg.channel?.alternatives?.[0];
  const text = String(alt?.transcript ?? '').trim();
  if (!text) return {};
  const startMs = Math.round(msg.start * 1000);
  if (!msg.is_final) return { partial: { text, startMs } };
  const words: DgWord[] = alt.words ?? [];
  const finals = words.length
    ? wordsToSegments(words, normLang(alt.languages?.[0]) ?? lang)
    : [{ startMs, endMs: Math.round((msg.start + msg.duration) * 1000), text, language: normLang(alt.languages?.[0]) ?? lang, confidence: alt.confidence }];
  return { finals };
}

/** Pre-recorded response (utterances=true) -> segments. Falls back to channel words. */
export function parseDeepgramBatch(json: any, lang?: string): SttSegment[] {
  const utts: any[] | undefined = json?.results?.utterances;
  if (utts?.length) {
    return utts
      .map((u) => ({
        startMs: Math.round(u.start * 1000),
        endMs: Math.round(u.end * 1000),
        text: String(u.transcript ?? '').trim(),
        speaker: normSpeaker(u.speaker),
        language: majorityLang(u.words ?? []) ?? lang,
        confidence: u.confidence,
      }))
      .filter((s) => s.text);
  }
  return wordsToSegments(json?.results?.channels?.[0]?.alternatives?.[0]?.words ?? [], lang);
}

const MIME: Record<string, string> = {
  '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.mp4': 'audio/mp4', '.webm': 'audio/webm',
  '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.flac': 'audio/flac', '.aac': 'audio/aac',
};

export function createDeepgram(opts: AdapterOptions = {}): SpeechProvider {
  const key = () => requireKey(opts.apiKey ?? process.env.DEEPGRAM_API_KEY, 'DEEPGRAM_API_KEY');
  const socket = opts.socket ?? wsSocket;
  const f = opts.fetch ?? fetch;
  // Pre-recorded is synchronous: run it in the background and keep the outcome here until read.
  // ponytail: in-memory, so a restart loses running jobs (getFileResult -> retryable 'job_lost').
  const jobs = new Map<string, FileResult>();

  return {
    id: 'deepgram',
    capabilities: () => ({
      live: true,
      batch: true,
      languages: ['en', 'hi', 'hinglish'],
      diarization: true,
      maxLiveMinutes: 120, // no documented limit; the gateway reconnects before this
    }),

    async openLiveSession({ language, keywords }) {
      const q = new URLSearchParams({
        model: MODEL,
        language: LANG[language],
        encoding: 'linear16',
        sample_rate: '16000',
        channels: '1',
        interim_results: 'true',
        punctuate: 'true',
        smart_format: 'true',
        diarize_model: 'latest',
      });
      if (language === 'hinglish') q.set('endpointing', '100'); // recommended for code-switching streams
      for (const k of keywords ?? []) q.append('keyterm', k);
      const sock = await openSocket(socket, `wss://${BASE}?${q}`, { Authorization: `Token ${key()}` });
      const lang = normLang(LANG[language]);
      return liveSession(sock, {
        encode: (pcm) => pcm,
        parse: (m) => parseDeepgramLive(m, lang),
        endMessage: JSON.stringify({ type: 'CloseStream' }),
        keepAlive: { message: JSON.stringify({ type: 'KeepAlive' }), everyMs: 4000 }, // closes after ~10 s silence otherwise
      });
    },

    async transcribeFile({ filePath, language, diarize }) {
      const auth = `Token ${key()}`;
      const q = new URLSearchParams({ model: MODEL, language: LANG[language], punctuate: 'true', smart_format: 'true', utterances: 'true' });
      if (diarize) q.set('diarize_model', 'latest');
      const type = MIME[extname(filePath).toLowerCase()] ?? 'application/octet-stream';
      const body = await openAsBlob(filePath, { type }); // lazy, not read into memory up front
      const jobId = randomUUID();
      jobs.set(jobId, { state: 'pending' });
      const lang = normLang(LANG[language]);
      call(f, `https://${BASE}?${q}`, { method: 'POST', headers: { Authorization: auth, 'Content-Type': type }, body })
        .then((r) => r.json())
        .then((j) => jobs.set(jobId, { state: 'done', segments: parseDeepgramBatch(j, lang) }))
        .catch((e) => jobs.set(jobId, { state: 'failed', error: e instanceof SttError ? e : new SttError('bad_response', String(e?.message), true) }));
      return { jobId };
    },

    async getFileResult(jobId) {
      const r = jobs.get(jobId);
      if (!r) return { state: 'failed', error: new SttError('job_lost', 'Unknown job (server restarted?)', true) };
      if (r.state !== 'pending') jobs.delete(jobId);
      return r;
    },
  };
}
