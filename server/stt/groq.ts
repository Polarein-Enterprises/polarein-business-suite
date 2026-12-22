// Optional: the full whisper-large-v3 on Groq's free tier, for transcribing a recording after Stop. Off unless
// GROQ_API_KEY is in the server's environment, because the audio then leaves this server. Any limit or failure sends
// the chunk to PBS's own engine instead. The cool-down after a rate limit follows Notype's LLMCooldownManager
// (Nishant Tiwari and Zach Latta, MIT; see THIRD_PARTY_NOTICES.md).
import { pinnedRequest, type PinnedDeps } from '../../src/server/net/pinned-request';
import type { Language, SttSegment } from './types';
import { parseServerJson } from './whisper-server';

const URL_ = 'https://api.groq.com/openai/v1/audio/transcriptions';
const MAX_UPLOAD = 25_000_000; // the free tier's file limit; a 10-minute chunk is about 19.4 MB
const DAY_S = 24 * 3600;

let until = 0;
export const groqEnabled = (env = process.env) => Boolean(env.GROQ_API_KEY?.trim());
export const resetGroq = () => void (until = 0);

/** "7", "7.66s", "2m59.5s", "1h2m3s" -> seconds; anything else -> null. */
export function durationSeconds(v: string | undefined): number | null {
  const s = v?.trim();
  if (!s) return null;
  if (/^\d+(\.\d+)?$/.test(s)) return Math.min(DAY_S, Number(s));
  if (!/^(\d+(\.\d+)?(ms|h|m|s))+$/.test(s)) return null;
  const unit = { ms: 0.001, s: 1, m: 60, h: 3600 } as const;
  return Math.min(DAY_S, [...s.matchAll(/(\d+(?:\.\d+)?)(ms|h|m|s)/g)].reduce((n, m) => n + Number(m[1]) * unit[m[2] as keyof typeof unit], 0));
}

/** null: use our own engine (off, cooling down, too large, refused or failed). Never throws. */
export async function groqTranscribe(wav: Buffer, language: Language, vocabulary: string[], offsetMs: number, env = process.env, deps: PinnedDeps = {}, signal?: AbortSignal): Promise<SttSegment[] | null> {
  if (!groqEnabled(env) || Date.now() < until || wav.length > MAX_UPLOAD) return null;
  const form = new FormData();
  form.set('file', new Blob([new Uint8Array(wav)], { type: 'audio/wav' }), 'a.wav');
  form.set('model', 'whisper-large-v3');
  form.set('response_format', 'verbose_json');
  form.set('temperature', '0');
  form.append('timestamp_granularities[]', 'segment');
  form.append('timestamp_granularities[]', 'word');
  if (language !== 'hinglish') form.set('language', language);
  // Groq reads at most 224 tokens of prompt: whole terms, the most important first.
  let hint = '';
  for (const term of vocabulary) {
    const next = hint ? `${hint}, ${term}` : term;
    if (next.length > 500) break;
    hint = next;
  }
  if (hint) form.set('prompt', hint);
  try {
    const body = new Response(form);
    const res = await pinnedRequest(URL_, { method: 'POST', headers: { authorization: `Bearer ${env.GROQ_API_KEY!.trim()}`, 'content-type': body.headers.get('content-type')! }, body: Buffer.from(await body.arrayBuffer()), timeoutMs: 180_000, maxBytes: 20_000_000, signal }, deps);
    if (res.status !== 200) {
      const header = (k: string) => String(res.headers[k] ?? '') || undefined;
      const daily = header('x-ratelimit-remaining-requests') === '0' ? durationSeconds(header('x-ratelimit-reset-requests')) : null;
      until = Date.now() + 1000 * (res.status === 401 || res.status === 403 ? 3600 : (daily ?? durationSeconds(header('retry-after')) ?? 60));
      console.warn(`[groq] answered ${res.status}; using our own engine for now`);
      return null;
    }
    const json = JSON.parse(res.body.toString('utf8')) as { segments?: { start?: number; end?: number; words?: unknown }[]; words?: { start: number; end: number; word: string }[] };
    if (!Array.isArray(json.segments)) return null;
    // Groq lists the words beside the segments: give each segment its own, with the leading space Whisper uses.
    for (const s of json.segments) s.words = (json.words ?? []).filter((w) => (w.start + w.end) / 2 >= (s.start ?? 0) && (w.start + w.end) / 2 < (s.end ?? 0)).map((w) => ({ ...w, word: ` ${w.word.trim()}` }));
    return parseServerJson(json, offsetMs);
  } catch (e) {
    if (signal?.aborted) return null; // stopped by us: Groq did nothing wrong
    until = Date.now() + 60_000;
    console.warn('[groq] failed, using our own engine:', (e as Error).message.slice(0, 120));
    return null;
  }
}
