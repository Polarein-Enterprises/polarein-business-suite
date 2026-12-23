// Which model and which decode settings each meeting language gets. All of it is configuration: the values below are the
// defaults, and the environment overrides them per installation without a code change:
//   WHISPER_MODEL_EN / _HI / _HINGLISH   a model folder name beside WHISPER_MODEL (faster-whisper only)
//   WHISPER_DECODE_EN / _HI / _HINGLISH  JSON merged over the decode settings, e.g. {"beam_size":8}
//   STT_AUDIO_FILTER                     an ffmpeg -af chain applied while the recording is turned into 16 kHz mono
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { Language } from './types';

export type Decode = {
  /** Sent to the engine: "en", "hi" or "auto". */
  language: string;
  /** Temperature fallback: a failed decode is tried again, warmer. */
  temperature: number[];
  beam_size: number;
  vad_filter: boolean;
  condition_on_previous_text: boolean;
  no_speech_threshold: number;
  /** Detect the language again for every speech segment (mixed Hindi and English). */
  multilingual?: boolean;
  log_prob_threshold?: number;
  compression_ratio_threshold?: number;
  hallucination_silence_threshold?: number;
  vad_parameters?: Record<string, number>;
  /** Which field carries the vocabulary; "none" sends none. */
  hint: 'hotwords' | 'initial_prompt' | 'none';
};

const BASE: Omit<Decode, 'language'> = { temperature: [0, 0.2, 0.4, 0.6, 0.8, 1], beam_size: 5, vad_filter: true, condition_on_previous_text: false, no_speech_threshold: 0.6, hint: 'hotwords' };

export const DEFAULT_DECODE: Record<Language, Decode> = {
  en: { ...BASE, language: 'en' },
  hi: { ...BASE, language: 'hi' },
  // As Hindi. Benchmark (22 Dec): detecting the language per stretch (`multilingual`) lost 11 s of 90 s of speech, and
  // "auto" wrote some Hindi in Urdu script. English words come out in Latin or Devanagari; the clean-up writes Roman.
  hinglish: { ...BASE, language: 'hi' },
};

/** What the install step wrote about a model folder beside WHISPER_MODEL, if the model is there (faster-whisper only). */
export function modelInfo(folder: string, env = process.env): { name: string; language: string } | null {
  if (env.WHISPER_ENGINE !== 'faster-whisper' || !env.WHISPER_MODEL || env.WHISPER_SERVER_URL) return null;
  const dir = path.join(path.dirname(env.WHISPER_MODEL), folder);
  try {
    const info = JSON.parse(readFileSync(path.join(dir, 'pbs-model.json'), 'utf8')) as { name: string; language: string };
    return existsSync(path.join(dir, 'model.bin')) && info.language ? info : null;
  } catch {
    return null;
  }
}

export function sttSettings(language: Language, env = process.env): { model?: string; decode: Decode; audioFilter?: string } {
  const key = language.toUpperCase();
  let over: Partial<Decode> = {};
  try {
    over = JSON.parse(env[`WHISPER_DECODE_${key}`] || '{}') as Partial<Decode>;
  } catch {
    console.warn(`[whisper] WHISPER_DECODE_${key} is not valid JSON and is ignored.`);
  }
  // Hinglish gets the installed Hinglish model; without its files it is decoded by the main model.
  const model = env[`WHISPER_MODEL_${key}`] || (language === 'hinglish' && modelInfo('hinglish', env) ? 'hinglish' : undefined);
  const info = model ? modelInfo(model, env) : null;
  // A model says in its own pbs-model.json which language code it is run with (the Roman-Hinglish ones take "en").
  const own = info ? { language: info.language } : /apex|prime/i.test(model ?? '') ? { language: 'en' } : {};
  return { model, decode: { ...DEFAULT_DECODE[language], ...own, ...over }, audioFilter: env.STT_AUDIO_FILTER || undefined };
}
