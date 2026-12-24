// Free local speaker diarization (sherpa-onnx, Apache-2.0; pyannote segmentation-3.0, MIT; 3D-Speaker embeddings, Apache-2.0).
// Config (env only): SHERPA_SEGMENTATION_MODEL (model.onnx), SHERPA_EMBEDDING_MODEL (.onnx). Optional SHERPA_CLUSTER_THRESHOLD (higher = fewer speakers).
import { execFile } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { cosine } from './cluster';
import { BYTES_PER_MS, wavBytes, type SttSegment } from './types';

const exec = promisify(execFile);
export type Turn = { start: number; end: number; speaker: number }; // seconds

const readable = (p?: string) => {
  try {
    accessSync(p!, constants.R_OK);
    return true;
  } catch {
    return false;
  }
};
export const diarizationAvailable = (env = process.env) => readable(env.SHERPA_SEGMENTATION_MODEL) && readable(env.SHERPA_EMBEDDING_MODEL);

/**
 * The model that tells voices apart: WeSpeaker ResNet34 (SHERPA_DIARIZE_MODEL) when its file is there, else the voice
 * profiles' own (SHERPA_EMBEDDING_MODEL, whose stored profiles it must keep matching). Each has its own threshold:
 * 0.8, tuned on public 2 to 4 person recordings, and 0.85 (0.5 heard one person near one microphone as many).
 */
export function separation(env = process.env) {
  const own = readable(env.SHERPA_DIARIZE_MODEL);
  return { model: own ? env.SHERPA_DIARIZE_MODEL! : env.SHERPA_EMBEDDING_MODEL!, threshold: env.SHERPA_CLUSTER_THRESHOLD ?? (own ? '0.8' : '0.85') };
}

/** Speaker turns for a 16 kHz mono WAV. `numSpeakers` -1 (default): the clustering threshold decides. */
export async function diarize(wav: string, durationMs: number, numSpeakers = -1, threshold = separation().threshold, signal?: AbortSignal): Promise<Turn[]> {
  return cli([wav, process.env.SHERPA_SEGMENTATION_MODEL!, separation().model, String(numSpeakers), String(threshold)], durationMs, signal);
}

async function cli(args: string[], durationMs: number, signal?: AbortSignal) {
  const script = process.env.PBS_DIARIZE_CLI ?? path.join(process.cwd(), 'server/stt/diarize-cli.cjs');
  const { stdout } = await exec(process.execPath, [script, ...args], {
    timeout: 120_000 + durationMs * 3, // under the 4 x the caller's clock allows
    killSignal: 'SIGKILL',
    signal,
    maxBuffer: 16 * 1024 * 1024,
  });
  return JSON.parse(stdout);
}

/** The voices of one part of a recording: its turns (seconds from the recording's start) and a vector per voice. */
export type VoicedPart = { turns: Turn[]; voices: { speaker: number; seconds: number; vec: number[] | null }[] };

/** Separates one part of a recording (16 kHz mono PCM that starts at `fromMs`). */
export async function separate(pcm: Buffer, fromMs: number, signal?: AbortSignal): Promise<VoicedPart> {
  const dir = await mkdtemp(path.join(tmpdir(), 'pbs-voices-'));
  try {
    const wav = path.join(dir, 'part.wav');
    await writeFile(wav, wavBytes(pcm));
    const { model, threshold } = separation();
    const got: VoicedPart = await cli([wav, process.env.SHERPA_SEGMENTATION_MODEL!, model, '-1', threshold, 'voices'], Math.round(pcm.length / BYTES_PER_MS), signal);
    return { ...got, turns: got.turns.map((t) => ({ ...t, start: t.start + fromMs / 1000, end: t.end + fromMs / 1000 })) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Two voices of different parts at least this alike are one person. */
const SAME_VOICE = () => Number(process.env.SHERPA_LINK_THRESHOLD) || 0.5;

/**
 * The turns of all parts with one number per person: the two most alike voices become one, again and again, while they are
 * alike enough or there are more than `expected` (the people invited). Then the tiny ones go, as for a whole recording
 * (pure; tested).
 */
export function linkVoices(parts: VoicedPart[], expected?: number, same = SAME_VOICE()): Turn[] {
  type Group = { sum: number[]; ids: string[] };
  const id = (part: number, speaker: number) => `${part}:${speaker}`;
  const groups: Group[] = parts.flatMap((p, i) => p.voices.filter((v) => v.vec).map((v) => ({ sum: scaled(v.vec!, v.seconds), ids: [id(i, v.speaker)] })));
  // How alike every two are, kept: after a join only the joined one is compared again (a long meeting has hundreds).
  const sims = groups.map((g) => groups.map((h) => cosine(g.sum, h.sum)));
  const join = (floor: number) => {
    let best = { sim: floor, a: -1, b: -1 };
    for (let a = 0; a < groups.length; a++) for (let b = a + 1; b < groups.length; b++) if (sims[a][b] >= best.sim) best = { sim: sims[a][b], a, b };
    const { a, b } = best;
    if (a < 0) return false;
    const [gone] = groups.splice(b, 1);
    for (const row of (sims.splice(b, 1), sims)) row.splice(b, 1);
    groups[a] = { sum: groups[a].sum.map((x, i) => x + gone.sum[i]), ids: [...groups[a].ids, ...gone.ids] };
    groups.forEach((g, i) => (sims[a][i] = sims[i][a] = cosine(groups[a].sum, g.sum)));
    return true;
  };
  while (join(same));
  const numbered = () => {
    const who = new Map(groups.flatMap((g, n) => g.ids.map((x) => [x, n] as const)));
    let next = groups.length; // a voice too short for a vector stays its own
    const at = (x: string) => who.get(x) ?? (who.set(x, next), next++);
    return mergeTinySpeakers(parts.flatMap((p, i) => p.turns.map((t) => ({ ...t, speaker: at(id(i, t.speaker)) }))));
  };
  let turns = numbered();
  while (expected && new Set(turns.map((t) => t.speaker)).size > expected && join(-1)) turns = numbered();
  return turns;
}
const scaled = (vec: number[], by: number) => {
  const size = Math.hypot(...vec) || 1;
  return vec.map((x) => (x / size) * by);
};

const PAUSE_MS = 700;
const LONG_MS = 12_000;
const MAX_MS = 30_000; // no line is longer, with or without punctuation

/**
 * Lines cut where a voice can change: at a pause, and in a long line also at sentence ends. Needs word times; a
 * fine-tuned model (Apex) returns one line for a whole chunk, which could only ever get one speaker.
 */
export function splitLines(segs: SttSegment[]): SttSegment[] {
  return segs.flatMap((s) => {
    const words = s.words;
    if (!words?.length) return [s];
    const long = s.endMs - s.startMs > LONG_MS;
    const parts = [[words[0]]];
    for (const w of words.slice(1)) {
      const last = parts.at(-1)!.at(-1)!;
      if (w.endMs - parts.at(-1)![0].startMs > MAX_MS || w.startMs - last.endMs >= PAUSE_MS || (long && /[.?!।]$/.test(last.text.trim()))) parts.push([]);
      parts.at(-1)!.push(w);
    }
    if (parts.length === 1) return [s];
    return parts.map((p) => ({ ...s, words: p, text: p.map((w) => w.text).join('').trim(), startMs: p[0].startMs, endMs: p.at(-1)!.endMs }));
  });
}

type Word = NonNullable<SttSegment['words']>[number];

function voiceAt(w: Word, turns: Turn[]): number {
  const a = w.startMs / 1000;
  const b = w.endMs / 1000;
  const overlap = (t: Turn) => Math.min(b, t.end) - Math.max(a, t.start);
  return turns.reduce((best, t) => (overlap(t) > overlap(best) ? t : best)).speaker; // no overlap: the nearest
}

/**
 * Lines cut between words where the voice changes. A lone short word given to someone else is not a change. Neither is
 * a short unfinished lead-in after a pause ("And | it's ..."): turns start a little late, and nobody hands over there.
 * But a lead that lies mostly inside a turn of its own, one that starts where the lead starts, is another person's
 * short opening ("main karunga") and keeps its line.
 */
export function splitAtTurns(segs: SttSegment[], turns: Turn[]): SttSegment[] {
  if (!turns.length) return segs;
  return segs.flatMap((s, i) => {
    if (!s.words?.length) return [s];
    const runs: { voice: number; words: Word[] }[] = [];
    for (const w of s.words) {
      const voice = voiceAt(w, turns);
      if (runs.at(-1)?.voice === voice) runs.at(-1)!.words.push(w);
      else runs.push({ voice, words: [w] });
    }
    const parts: typeof runs = [];
    for (const r of runs) {
      const weak = r.words.length < 2 && r.words[0].endMs - r.words[0].startMs < 600;
      const last = parts.at(-1);
      if (last && (weak || last.voice === r.voice)) last.words.push(...r.words);
      else parts.push({ voice: r.voice, words: [...r.words] });
    }
    const [lead, next] = parts;
    // The engine can stretch a word over the pause, so a new sentence after a finished one counts as one too.
    const paused = !i || s.words[0].startMs - segs[i - 1].endMs >= 300 || (/[.?!।…]$/.test(segs[i - 1].text.trim()) && /^\P{Ll}/u.test(s.words[0].text.trim()));
    const [a, b] = [lead.words[0].startMs / 1000, lead.words.at(-1)!.endMs / 1000];
    // In the lead-in case the lead sits in the tail of the voice before, whose turn began long before it.
    const own = turns.some((t) => t.speaker === lead.voice && t.start >= a - 0.25 && Math.min(b, t.end) - Math.max(a, t.start) > (b - a) / 2);
    if (next && paused && !own && lead.words.length <= 2 && lead.words.at(-1)!.endMs - lead.words[0].startMs < 800 && !/[.?!,।]$/.test(lead.words.at(-1)!.text.trim())) {
      next.words.unshift(...lead.words);
      parts.shift();
    }
    if (parts.length < 2) return [s];
    return parts.map(({ words }) => ({ ...s, words, text: words.map((w) => w.text).join('').trim(), startMs: words[0].startMs, endMs: words.at(-1)!.endMs }));
  });
}

/**
 * Who speaks when, for a whole recording. `expected` (how many people were invited) is a ceiling hint: when more voices
 * are heard than that, the separation is asked again with that number. Fewer is believed: not everyone talks.
 */
export async function speakerTurns(wav: string, durationMs: number, o: { expected?: number; signal?: AbortSignal } = {}, run = diarize): Promise<Turn[]> {
  const turns = mergeTinySpeakers(await run(wav, durationMs, -1, undefined, o.signal));
  if (!o.expected || new Set(turns.map((t) => t.speaker)).size <= o.expected) return turns;
  return run(wav, durationMs, o.expected, undefined, o.signal);
}

/** Gives each segment the speaker whose turns overlap it most ("speaker_1" ... by first appearance). No overlap: nearest turn. */
export function assignSpeakers(segs: SttSegment[], turns: Turn[]): SttSegment[] {
  if (!turns.length) return segs;
  const order = new Map<number, number>();
  for (const t of [...turns].sort((a, b) => a.start - b.start)) if (!order.has(t.speaker)) order.set(t.speaker, order.size + 1);
  return segs.map((s) => {
    const a = s.startMs / 1000;
    const b = Math.max(s.endMs, s.startMs + 1) / 1000;
    const score = new Map<number, number>();
    for (const t of turns) {
      const o = Math.min(b, t.end) - Math.max(a, t.start);
      if (o > 0) score.set(t.speaker, (score.get(t.speaker) ?? 0) + o);
    }
    let best: number | undefined;
    if (score.size) best = [...score].sort((x, y) => y[1] - x[1])[0][0];
    else best = [...turns].sort((x, y) => Math.min(Math.abs(x.start - a), Math.abs(x.end - a)) - Math.min(Math.abs(y.start - a), Math.abs(y.end - a)))[0].speaker;
    return { ...s, speaker: `speaker_${order.get(best)}` };
  });
}

/**
 * A voice with only a few seconds of speech (a cough, a clipped word, a different room tone) is not a person: its turns
 * go to the nearest bigger voice in time. Keeps the count near the number of real speakers on one noisy mic.
 */
export function mergeTinySpeakers(turns: Turn[], minSec = 3, minShare = 0): Turn[] {
  const dur = new Map<number, number>();
  for (const t of turns) dur.set(t.speaker, (dur.get(t.speaker) ?? 0) + t.end - t.start);
  const total = [...dur.values()].reduce((a, b) => a + b, 0);
  const small = new Set([...dur].filter(([, d]) => d < Math.max(minSec, minShare * total)).map(([k]) => k));
  const big = turns.filter((t) => !small.has(t.speaker));
  if (!small.size || !big.length) return turns;
  const gap = (a: Turn, b: Turn) => Math.max(0, Math.max(a.start, b.start) - Math.min(a.end, b.end));
  return turns.map((t) => (small.has(t.speaker) ? { ...t, speaker: big.reduce((best, b) => (gap(t, b) < gap(t, best) ? b : best)).speaker } : t));
}
