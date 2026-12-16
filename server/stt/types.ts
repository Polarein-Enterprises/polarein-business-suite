// Speech-to-text contract (spec 7.3, "Speech provider interface"). Nothing outside server/stt
// knows which provider is in use.

export type Channel = 'mic' | 'tab' | 'upload';
export type Language = 'en' | 'hi' | 'hinglish';
export type ProviderId = 'sarvam' | 'deepgram' | 'whisper' | 'dev-fake';

export interface SttSegment {
  startMs: number; // relative to the start of this audio stream
  endMs: number;
  text: string;
  speaker?: string; // 'speaker_1', 'speaker_2', ... when the provider separates voices
  language?: string; // 'en' | 'hi' as reported
  confidence?: number; // 0 to 1
}

export class SttError extends Error {
  constructor(public code: string, message: string, public retryable: boolean) {
    super(message);
    this.name = 'SttError';
  }
}

export interface LiveSession {
  sendAudio(pcm16le: Uint8Array): void; // 16 kHz mono 16-bit LE, ~100 ms frames
  onPartial(cb: (text: string, startMs: number) => void): void;
  onFinal(cb: (segments: SttSegment[]) => void): void;
  onError(cb: (e: SttError) => void): void;
  onClose(cb: (info: { clean: boolean }) => void): void;
  finish(): Promise<void>; // flush the last words, then close
  close(): void;
}

export interface Capabilities {
  live: boolean;
  batch: boolean;
  languages: Language[];
  diarization: boolean;
  maxLiveMinutes: number;
}

export type FileResult =
  | { state: 'pending' }
  | { state: 'failed'; error: SttError }
  | { state: 'done'; segments: SttSegment[] };

export interface SpeechProvider {
  readonly id: ProviderId;
  capabilities(): Capabilities;
  openLiveSession(o: { language: Language; channel: Channel; keywords?: string[] }): Promise<LiveSession>;
  transcribeFile(o: { filePath: string; language: Language; diarize: boolean }): Promise<{ jobId: string }>;
  getFileResult(jobId: string): Promise<FileResult>;
}

/** 16 kHz * 2 bytes per sample. */
export const BYTES_PER_MS = 32;

/** Provider speaker id (0, '0', 1, ...) -> 'speaker_1', 'speaker_2', ... */
export function normSpeaker(id: unknown): string | undefined {
  if (id === undefined || id === null || id === '') return undefined;
  const n = Number(id);
  return Number.isInteger(n) && n >= 0 ? `speaker_${n + 1}` : `speaker_${String(id)}`;
}

/** 'hi-IN' -> 'hi', 'en' -> 'en'. */
export function normLang(code: unknown): string | undefined {
  return typeof code === 'string' && code && code !== 'unknown' && code !== 'multi'
    ? code.split('-')[0].toLowerCase()
    : undefined;
}

export const isDevanagari = (s: string) => /[ऀ-ॿ]/.test(s);
