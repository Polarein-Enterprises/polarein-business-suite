// Speech-to-text contract (spec 7.3, "Speech provider interface"). Nothing outside server/stt
// knows which provider is in use.

export type Channel = 'mic' | 'tab' | 'upload';
export type Language = 'en' | 'hi' | 'hinglish';
export type ProviderId = 'whisper' | 'dev-fake';

export interface SttSegment {
  startMs: number; // relative to the start of this audio stream
  endMs: number;
  text: string;
  speaker?: string; // 'speaker_1', 'speaker_2', ... when the provider separates voices
  language?: string; // 'en' | 'hi' as reported
  confidence?: number; // 0 to 1
  /** What the engine said about this line (the filter for invented text reads these). */
  noSpeechProb?: number;
  compressionRatio?: number;
  words?: { startMs: number; endMs: number; text: string }[];
  /** Words the engine itself was unsure of (word probability under 0.5); only these may be corrected to a name. */
  unsure?: string[];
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
  /** A live speaker label matched an enrolled voice profile (needs `profiles` at open). */
  onSpeakerMatch?(cb: (label: string, profileId: string, similarity: number) => void): void;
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
  /** `queued`: not started yet (another recording has the engine); no time limit runs. */
  | { state: 'pending'; queued?: boolean; startedAt?: number; durationMs?: number; /** Chunks done of all, e.g. "2/6". */ progress?: string }
  | { state: 'failed'; error: SttError }
  | { state: 'done'; segments: SttSegment[] };

export interface SpeechProvider {
  readonly id: ProviderId;
  capabilities(): Capabilities;
  openLiveSession(o: { language: Language; channel: Channel; keywords?: string[]; /** Label voices live (speaker_1, speaker_2...). */ speakers?: boolean; /** Enrolled voices to name speakers with. */ profiles?: { id: string; vec: number[] }[] }): Promise<LiveSession>;
  /** `vocabulary`: names and terms likely to be said, the most important first. */
  transcribeFile(o: { filePath: string; language: Language; diarize: boolean; vocabulary?: string[]; /** People invited: a ceiling hint for speaker separation. */ expectedSpeakers?: number; /** The file with what was transcribed while this recording ran (ahead.ts). */ ahead?: string; /** Where the voices' turns over the whole file are left, for the caller to use again. */ turns?: string }): Promise<{ jobId: string }>;
  /** A finished result is handed out once. */
  getFileResult(jobId: string): Promise<FileResult>;
  /** Stops a job's work (it took too long). */
  cancel?(jobId: string): void;
}

/** 16 kHz * 2 bytes per sample. */
export const BYTES_PER_MS = 32;

/** Standard 44-byte-header WAV around 16 kHz mono PCM. */
export function wavBytes(pcm: Buffer): Buffer {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(16000, 24); h.writeUInt32LE(32000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

/** 'hi-IN' -> 'hi', 'en' -> 'en'. */
export function normLang(code: unknown): string | undefined {
  return typeof code === 'string' && code && code !== 'unknown' && code !== 'multi'
    ? code.split('-')[0].toLowerCase()
    : undefined;
}

export const isDevanagari = (s: string) => /[ऀ-ॿ]/.test(s);
