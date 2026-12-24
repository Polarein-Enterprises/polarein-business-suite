// The transcript made while a recording is still running, so that little is left to do when it stops. The sound so far is
// taken in pieces of a few minutes: each is transcribed and its voices are separated exactly as after Stop, and kept in one
// file in the recording's folder (deleted with the audio). After Stop the pieces are used only where the final sound is
// the same as the one they were made from; the rest is transcribed as before. Not a live transcript: nothing is shown.
import { readFile, rename, writeFile } from 'node:fs/promises';
import { diarizationAvailable, linkVoices, separate, type Turn, type VoicedPart } from './diarize';
import { BYTES_PER_MS, type Language, type SttSegment } from './types';
import { CHUNK_OVERLAP_MS, chunkPieces, stitch, transcribeLong, type Piece } from './whisper';
import { aheadOn, requestFields } from './whisper-server';
export { aheadOn };

/** How much sound one piece holds. Also about the most that is left to transcribe after Stop. */
export const AHEAD_MS = (env = process.env) => Number(env.PBS_AHEAD_MS) || 2 * 60_000;

export type AheadPiece = Piece & { level: number[]; segs: SttSegment[]; part?: VoicedPart };
type AheadFile = { settings: string; pieces: AheadPiece[] };

const settingsOf = (language: Language) => JSON.stringify([language, requestFields(language)]);
const STEP_MS = 100;

/** Loudness per 0.1 s: enough to tell whether two recordings are the same sound at the same time. */
export function levels(pcm: Buffer, p: Piece): number[] {
  const out: number[] = [];
  const end = Math.min(pcm.length, p.endMs * BYTES_PER_MS);
  for (let o = p.startMs * BYTES_PER_MS; o + STEP_MS * BYTES_PER_MS <= end; o += STEP_MS * BYTES_PER_MS) {
    let sum = 0;
    for (let i = o; i < o + STEP_MS * BYTES_PER_MS; i += 8) sum += Math.abs(pcm.readInt16LE(i));
    out.push(Math.round(100 * Math.log10(1 + sum / (STEP_MS * 4))) / 100);
  }
  return out;
}

/** The same sound at the same time (a tenth of a second either way): most steps are about as loud (pure; tested). */
export function sameSound(a: number[], b: number[]): boolean {
  if (Math.abs(a.length - b.length) > 2 || !a.length) return false;
  const alike = (shift: number) => a.filter((v, i) => Math.abs(v - (b[i + shift] ?? v)) < 0.3).length / a.length;
  return Math.max(alike(0), alike(-1), alike(1)) >= 0.95;
}

const load = async (file: string, settings: string): Promise<AheadPiece[]> => {
  const kept = (await readFile(file, 'utf8').then(JSON.parse).catch(() => null)) as AheadFile | null;
  return kept?.settings === settings ? kept.pieces : []; // another language or other engine settings: start over
};

/** Up to where the recording is transcribed already. */
export const aheadUntil = async (file: string, language: Language) => (await load(file, settingsOf(language))).at(-1)?.endMs ?? 0;
/** There is a whole piece more than `doneMs` (with the few seconds of overlap after it). */
export const pieceReady = (doneMs: number, soFarMs: number) => soFarMs >= doneMs + AHEAD_MS() + CHUNK_OVERLAP_MS;

type Run = { transcribe?: typeof transcribeLong; separate?: typeof separate };

const overlapped = (pcm: Buffer, p: Piece) => {
  const from = Math.max(0, p.startMs - CHUNK_OVERLAP_MS / 2);
  return { from, slice: Buffer.from(pcm.subarray(from * BYTES_PER_MS, (p.endMs + CHUNK_OVERLAP_MS / 2) * BYTES_PER_MS)) };
};
const shifted = (segs: SttSegment[], by: number): SttSegment[] => segs.map((s) => ({ ...s, startMs: s.startMs + by, endMs: s.endMs + by, ...(s.words ? { words: s.words.map((w) => ({ ...w, startMs: w.startMs + by, endMs: w.endMs + by })) } : {}) }));

async function onePiece(pcm: Buffer, p: Piece, language: Language, vocabulary: string[], run: Run): Promise<Omit<AheadPiece, 'level'>> {
  const { from, slice } = overlapped(pcm, p);
  const segs = shifted(await (run.transcribe ?? transcribeLong)(slice, language, vocabulary), from);
  // Without its voices a piece still saves the transcription; the whole recording's voices are then separated after Stop.
  const part = diarizationAvailable() || run.separate ? await (run.separate ?? separate)(pcm.subarray(p.startMs * BYTES_PER_MS, p.endMs * BYTES_PER_MS), p.startMs).catch(() => undefined) : undefined;
  return { ...p, segs, part };
}

/** Transcribes the next whole piece of the sound so far. False: there is none yet. */
export async function transcribeAhead(pcm: Buffer, language: Language, vocabulary: string[], file: string, run: Run = {}): Promise<boolean> {
  const settings = settingsOf(language);
  const pieces = await load(file, settings);
  const doneMs = pieces.at(-1)?.endMs ?? 0;
  if (!pieceReady(doneMs, Math.floor(pcm.length / BYTES_PER_MS))) return false;
  const [cut] = chunkPieces(pcm.subarray(doneMs * BYTES_PER_MS, (doneMs + AHEAD_MS() + CHUNK_OVERLAP_MS) * BYTES_PER_MS), AHEAD_MS());
  const p = { startMs: doneMs, endMs: doneMs + cut.endMs };
  pieces.push({ ...(await onePiece(pcm, p, language, vocabulary, run)), level: levels(pcm, p) });
  await writeFile(`${file}.new`, JSON.stringify({ settings, pieces } satisfies AheadFile));
  await rename(`${file}.new`, file); // whole or not at all: a stop in between keeps the pieces before it
  return true;
}

/**
 * The pieces made earlier that still fit the final sound, from its start on; null when there are none. `lines` transcribes
 * what is left and joins it all, `turns` does the same for the voices (null: a piece has none, so the whole is separated).
 */
export async function fromAhead(pcm: Buffer, language: Language, file: string | undefined, run: Run = {}) {
  const all = file && aheadOn() ? await load(file, settingsOf(language)) : [];
  const n = all.findIndex((p) => !sameSound(p.level, levels(pcm, p)));
  const pieces = n < 0 ? all : all.slice(0, n);
  if (!pieces.length) return null;
  const rest = { startMs: pieces.at(-1)!.endMs, endMs: Math.floor(pcm.length / BYTES_PER_MS) };
  const left = rest.endMs - rest.startMs >= 400;
  return {
    fromMs: rest.startMs,
    async lines(transcribe: (pcm: Buffer) => Promise<SttSegment[]>) {
      const { from, slice } = overlapped(pcm, rest);
      const parts = [...pieces.map((p) => ({ at: p.startMs, segs: p.segs })), ...(left ? [{ at: rest.startMs, segs: shifted(await transcribe(slice), from) }] : [])];
      return parts.slice(1).reduce((out, p) => stitch(out, p.segs, p.at), parts[0].segs);
    },
    async turns(expected?: number, signal?: AbortSignal): Promise<Turn[] | null> {
      if (pieces.some((p) => !p.part)) return null;
      const last = left ? await (run.separate ?? separate)(pcm.subarray(rest.startMs * BYTES_PER_MS), rest.startMs, signal) : null;
      return linkVoices([...pieces.map((p) => p.part!), ...(last ? [last] : [])], expected);
    },
  };
}
