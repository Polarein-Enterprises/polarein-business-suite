// Sarvam AI adapter (Saaras v4). Docs (Dec 2026):
//   live   https://docs.sarvam.ai/api-reference/speech-to-text/transcribe/realtime/ws
//          https://docs.sarvam.ai/api/api-guides-tutorials/speech-to-text/realtime-streaming
//   batch  https://docs.sarvam.ai/api/api-guides-tutorials/speech-to-text/batch-api
//          https://docs.sarvam.ai/api-reference/speech-to-text/stt/job/{initiate,upload,start,status,download}
//   modes  https://docs.sarvam.ai/api/api-guides-tutorials/models/saaras
// Diarization is batch-only; the realtime API returns no speaker or confidence.
import { openAsBlob } from 'node:fs';
import { basename } from 'node:path';
import { SttError, normLang, normSpeaker, type FileResult, type Language, type SpeechProvider, type SttSegment } from './types';
import { call, liveSession, openSocket, requireKey, wsSocket, type AdapterOptions, type LiveCtx, type LiveEvent } from './transport';

// `codemix` writes English words in Latin and Hindi words in Devanagari: what Hinglish meetings need.
const LANG: Record<Language, { code: string; mode: string }> = {
  en: { code: 'en-IN', mode: 'transcribe' },
  hi: { code: 'hi-IN', mode: 'transcribe' },
  hinglish: { code: 'hi-IN', mode: 'codemix' },
};
const MODEL = 'saaras:v4';
const API = 'https://api.sarvam.ai/speech-to-text/job/v1';

const ms = (s: unknown) => Math.round(Number(s) * 1000);

/** One server message on the realtime socket -> partial / finals / fatal error. */
export function parseSarvamLive(msg: any, ctx: LiveCtx, lang?: string): LiveEvent {
  switch (msg?.event) {
    case 'transcript.partial': {
      const text = String(msg.text ?? '').trim();
      return text ? { partial: { text } } : {}; // no timestamps on partials: session uses the last final's end
    }
    case 'transcript.final': {
      const text = String(msg.text ?? '').trim();
      if (!text) return {};
      const hasTs = typeof msg.start_s === 'number' && typeof msg.end_s === 'number';
      const startMs = hasTs ? ms(msg.start_s) : ctx.lastEndMs;
      return { finals: [{ startMs, endMs: hasTs ? ms(msg.end_s) : Math.max(startMs, Math.round(ctx.sentMs)), text, language: normLang(msg.language) ?? lang }] };
    }
    case 'error': {
      if (!msg.is_fatal) return {}; // chunk_too_large / invalid_config: the session continues
      const status = Number(msg.status_code) || 0;
      const permanent = ['invalid_request', 'invalid_model', 'invalid_subscription_key'].includes(msg.code) || (status >= 400 && status < 500 && status !== 408 && status !== 429);
      return { error: new SttError(msg.code === 'invalid_subscription_key' ? 'auth' : String(msg.code ?? 'error'), String(msg.message ?? 'Sarvam error'), !permanent) };
    }
    default:
      return {}; // session.begin, vad.*, pong, config.updated, session.end
  }
}

/** One batch output file (e.g. 0.json) -> segments. Prefers diarized entries. */
export function parseSarvamBatch(json: any): SttSegment[] {
  const language = normLang(json?.language_code);
  const entries: any[] | undefined = json?.diarized_transcript?.entries;
  if (entries?.length) {
    return entries
      .map((e) => ({ startMs: ms(e.start_time_seconds), endMs: ms(e.end_time_seconds), text: String(e.transcript ?? '').trim(), speaker: normSpeaker(e.speaker_id), language }))
      .filter((s) => s.text);
  }
  const ts = json?.timestamps;
  if (ts?.chunks?.length) {
    return ts.chunks
      .map((t: string, i: number) => ({ startMs: ms(ts.start_time_seconds[i]), endMs: ms(ts.end_time_seconds[i]), text: String(t).trim(), language }))
      .filter((s: SttSegment) => s.text);
  }
  const text = String(json?.transcript ?? '').trim();
  return text ? [{ startMs: 0, endMs: 0, text, language }] : [];
}

export function createSarvam(opts: AdapterOptions = {}): SpeechProvider {
  const key = () => requireKey(opts.apiKey ?? process.env.SARVAM_API_KEY, 'SARVAM_API_KEY');
  const socket = opts.socket ?? wsSocket;
  const f = opts.fetch ?? fetch;
  const json = async (url: string, body?: unknown) =>
    (await call(f, url, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'api-subscription-key': key(), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    })).json() as Promise<any>;

  return {
    id: 'sarvam',
    capabilities: () => ({
      live: true,
      batch: true,
      languages: ['en', 'hi', 'hinglish'],
      diarization: false, // live has none; batch files are diarized
      maxLiveMinutes: 60, // not documented; the gateway reconnects before this
    }),

    async openLiveSession({ language, keywords }) {
      const { code, mode } = LANG[language];
      const q = new URLSearchParams({ language_code: code, model: MODEL, mode, encoding: 'linear16', sample_rate: '16000', return_timestamps: 'true' });
      if (keywords?.length) q.set('keyterms', JSON.stringify(keywords.slice(0, 50).map((k) => k.slice(0, 64))));
      const sock = await openSocket(socket, `wss://api.sarvam.ai/speech-to-text-realtime/ws?${q}`, { 'api-subscription-key': key() });
      const lang = language === 'hinglish' ? undefined : normLang(code);
      return liveSession(sock, {
        encode: (pcm) => JSON.stringify({ event: 'audio_input', audio: Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).toString('base64') }),
        parse: (m, ctx) => parseSarvamLive(m, ctx, lang),
        endMessage: JSON.stringify({ event: 'end' }),
        keepAlive: { message: JSON.stringify({ event: 'ping' }), everyMs: 20_000 }, // closes after 60 s without audio
      });
    },

    // Batch job API: create -> presigned upload -> start; poll status -> download output JSON.
    // ponytail: files over 2 h (the per-file limit) are rejected by Sarvam; split with ffmpeg if meetings get that long.
    async transcribeFile({ filePath, language, diarize }) {
      const { code, mode } = LANG[language];
      const job = await json(API, {
        job_parameters: { model: MODEL, mode, language_code: code, timestamp_granularity: 'segment', with_diarization: diarize },
      });
      const name = basename(filePath);
      const up = await json(`${API}/upload-files`, { job_id: job.job_id, files: [name] });
      const target = up.upload_urls?.[name]?.file_url;
      if (!target) throw new SttError('bad_response', 'No upload URL returned', true);
      await call(f, target, {
        method: 'PUT',
        headers: String(up.storage_container_type ?? '').startsWith('Azure') ? { 'x-ms-blob-type': 'BlockBlob' } : {},
        body: await openAsBlob(filePath),
      });
      await json(`${API}/${job.job_id}/start`, {});
      return { jobId: job.job_id };
    },

    getFileResult: (jobId) =>
      fileResult(jobId).catch((e): FileResult => ({ state: 'failed', error: e instanceof SttError ? e : new SttError('bad_response', String(e?.message), true) })),
  };

  async function fileResult(jobId: string): Promise<FileResult> {
    const s = await json(`${API}/${encodeURIComponent(jobId)}/status`);
    if (s.job_state === 'Failed') return { state: 'failed', error: new SttError('job_failed', String(s.error_message || 'Sarvam job failed'), false) };
    if (s.job_state !== 'Completed' && s.job_state !== 'PartiallyCompleted') return { state: 'pending' };
    const d = s.job_details?.[0];
    if (d && d.state !== 'Success') return { state: 'failed', error: new SttError('job_failed', String(d.error_message || d.exception_name || 'File failed'), false) };
    const file = d?.outputs?.[0]?.file_name ?? '0.json';
    const dl = await json(`${API}/download-files`, { job_id: jobId, files: [file] });
    const url = dl.download_urls?.[file]?.file_url;
    if (!url) throw new SttError('bad_response', 'No download URL returned', true);
    return { state: 'done', segments: parseSarvamBatch(await (await call(f, url, { method: 'GET' })).json()) };
  }
}
