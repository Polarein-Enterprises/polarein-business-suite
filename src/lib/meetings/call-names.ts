/*
 * 7.3 MT-23: who spoke, from the names the call itself shows. The notetaker reports "this name spoke from here to here"
 * on the wall clock; the transcript is timed on the recording. Pure functions, no audio and no database.
 */
export type NamedTurn = { startMs: number; endMs: number; name: string };
/** How a line that was written in the call's chat starts in the transcript (the notes prompt knows it, prompt.ts rule 13). */
export const CHAT_MARK = "In the chat: ";

/** One entry per stretch of one name (pauses up to a second belong to it), in order. */
export function mergeTurns(turns: NamedTurn[]): NamedTurn[] {
  const out: NamedTurn[] = [];
  const last = new Map<string, NamedTurn>();
  for (const t of [...turns].sort((a, b) => a.startMs - b.startMs)) {
    const prev = last.get(t.name);
    if (prev && t.startMs - prev.endMs <= 1000) prev.endMs = Math.max(prev.endMs, t.endMs);
    else {
      const next = { ...t };
      out.push(next);
      last.set(t.name, next);
    }
  }
  return out;
}

/**
 * Where the named turns sit on the recording: the shift (ms, added to every turn) that puts them on its loud stretches.
 * `level`: loudness per `stepMs`. Searched within `within` ms of 0; 0 when there is nothing to go by.
 */
export function shiftOnto(turns: NamedTurn[], level: number[], stepMs = 100, within = 20_000): number {
  if (!turns.length || !level.length) return 0;
  const mean = level.reduce((a, b) => a + b, 0) / level.length;
  const sum = [0]; // running total of loudness above the mean: a turn's score is one subtraction
  for (const v of level) sum.push(sum.at(-1)! + v - mean);
  const at = (ms: number) => sum[Math.min(level.length, Math.max(0, Math.round(ms / stepMs)))];
  let best = 0;
  let top = -Infinity;
  for (let shift = -within; shift <= within; shift += stepMs) {
    const score = turns.reduce((n, t) => n + at(t.endMs + shift) - at(t.startMs + shift), 0);
    if (score > top || (score === top && Math.abs(shift) < Math.abs(best))) [top, best] = [score, shift];
  }
  return best;
}

/**
 * The name for each transcript line: whoever the call showed speaking longest during it. A line the call showed nobody
 * for takes the name its voice (the separated speaker) carries elsewhere, when that voice is clearly one person.
 */
export function nameLines(lines: { startMs: number; endMs: number; voice: string }[], turns: NamedTurn[]): (string | undefined)[] {
  const byVoice = new Map<string, Map<string, number>>();
  const names = lines.map((l) => {
    const time = new Map<string, number>();
    for (const t of turns) {
      const o = Math.min(l.endMs, t.endMs) - Math.max(l.startMs, t.startMs);
      if (o > 0) time.set(t.name, (time.get(t.name) ?? 0) + o);
    }
    const [best] = [...time].sort((a, b) => b[1] - a[1]);
    if (!best) return undefined;
    const v = byVoice.get(l.voice) ?? byVoice.set(l.voice, new Map()).get(l.voice)!;
    v.set(best[0], (v.get(best[0]) ?? 0) + best[1]);
    return best[0];
  });
  return lines.map((l, i) => {
    if (names[i]) return names[i];
    const v = [...(byVoice.get(l.voice) ?? [])].sort((a, b) => b[1] - a[1]);
    return v.length && v[0][1] >= 0.8 * v.reduce((n, x) => n + x[1], 0) ? v[0][0] : undefined;
  });
}
