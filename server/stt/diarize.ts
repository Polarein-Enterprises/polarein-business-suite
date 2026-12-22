// Free local speaker diarization (sherpa-onnx, Apache-2.0; pyannote segmentation-3.0, MIT; 3D-Speaker embeddings, Apache-2.0).
// Config (env only): SHERPA_SEGMENTATION_MODEL (model.onnx), SHERPA_EMBEDDING_MODEL (.onnx). Optional SHERPA_CLUSTER_THRESHOLD (default 0.5; higher = fewer speakers).
import { execFile } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { SttSegment } from './types';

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

/** Speaker turns for a 16 kHz mono WAV. `numSpeakers` -1 (default): the clustering threshold decides. */
export async function diarize(wav: string, durationMs: number, numSpeakers = -1, threshold = process.env.SHERPA_CLUSTER_THRESHOLD ?? '0.5', signal?: AbortSignal): Promise<Turn[]> {
  const script = process.env.PBS_DIARIZE_CLI ?? path.join(process.cwd(), 'server/stt/diarize-cli.cjs');
  const { stdout } = await exec(process.execPath, [script, wav, process.env.SHERPA_SEGMENTATION_MODEL!, process.env.SHERPA_EMBEDDING_MODEL!, String(numSpeakers), String(threshold)], {
    timeout: 120_000 + durationMs * 2,
    killSignal: 'SIGKILL',
    signal,
    maxBuffer: 16 * 1024 * 1024,
  });
  return JSON.parse(stdout);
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
export function mergeTinySpeakers(turns: Turn[], minSec = 8, minShare = 0.05): Turn[] {
  const dur = new Map<number, number>();
  for (const t of turns) dur.set(t.speaker, (dur.get(t.speaker) ?? 0) + t.end - t.start);
  const total = [...dur.values()].reduce((a, b) => a + b, 0);
  const small = new Set([...dur].filter(([, d]) => d < Math.max(minSec, minShare * total)).map(([k]) => k));
  const big = turns.filter((t) => !small.has(t.speaker));
  if (!small.size || !big.length) return turns;
  const gap = (a: Turn, b: Turn) => Math.max(0, Math.max(a.start, b.start) - Math.min(a.end, b.end));
  return turns.map((t) => (small.has(t.speaker) ? { ...t, speaker: big.reduce((best, b) => (gap(t, b) < gap(t, best) ? b : best)).speaker } : t));
}
