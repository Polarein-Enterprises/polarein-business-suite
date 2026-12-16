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
export async function diarize(wav: string, durationMs: number, numSpeakers = -1): Promise<Turn[]> {
  const script = process.env.PBS_DIARIZE_CLI ?? path.join(process.cwd(), 'server/stt/diarize-cli.cjs');
  const { stdout } = await exec(process.execPath, [script, wav, process.env.SHERPA_SEGMENTATION_MODEL!, process.env.SHERPA_EMBEDDING_MODEL!, String(numSpeakers), process.env.SHERPA_CLUSTER_THRESHOLD ?? '0.5'], {
    timeout: 120_000 + durationMs * 2,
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
