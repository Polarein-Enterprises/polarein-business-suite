/*
 * 7.3 MT-4: a very long meeting is summarized in parts and merged. Pure: the split at speaker-turn boundaries, the
 * deterministic merge and the per-part retry, so the worker and the tests share one version.
 */
import type { PromptSegment, parseNotes } from "./prompt";

export const PART_MS = 45 * 60_000; // spec: parts of 45 minutes
export const SINGLE_CALL_TOKENS = 150_000; // spec: shorter transcripts go in one call
export const SINGLE_CALL_MS = 90 * 60_000; // spec edge case: a two-hour meeting is "part 2 of 3", so anything over 90 min is split too
export const PART_RETRY_DELAYS = [5_000, 20_000];
export type Notes = ReturnType<typeof parseNotes>;

/** Splits when the transcript is too big for one call (about 4 characters a token) or runs past 90 minutes; one part otherwise. */
export function splitParts<T extends PromptSegment & { endMs?: number }>(segs: T[], opts: { partMs?: number; maxTokens?: number; maxMs?: number } = {}): T[][] {
  const { partMs = PART_MS, maxTokens = SINGLE_CALL_TOKENS, maxMs = SINGLE_CALL_MS } = opts;
  if (!segs.length) return [];
  const tokens = segs.reduce((n, s) => n + (s.text.length + s.speaker.length + 20) / 4, 0);
  const last = segs[segs.length - 1];
  if (tokens <= maxTokens && (last.endMs ?? last.startMs) - segs[0].startMs <= maxMs) return [segs];
  const parts: T[][] = [[]];
  let from = segs[0].startMs;
  segs.forEach((s, i) => {
    const prev = segs[i - 1];
    const over = s.startMs - from;
    // Cut at the first change of speaker once the part is long enough; a monologue is cut at 20% over.
    if (prev && parts[parts.length - 1].length && (over >= partMs * 1.2 || (over >= partMs && prev.speaker !== s.speaker))) {
      parts.push([]);
      from = s.startMs;
    }
    parts[parts.length - 1].push(s);
  });
  return parts;
}

const norm = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
function dedupe<T extends { text: string }>(items: T[]) {
  const seen = new Set<string>();
  return items.filter((i) => !seen.has(norm(i.text)) && !!seen.add(norm(i.text)));
}

/**
 * The parts' notes as one set: summaries, headlines, decisions, questions and discussion in order, repeated lines and topics joined, ids renumbered.
 * ponytail: no final model call (the spec's merge call); the title comes from part 1. Add the call if the headline list reads too long.
 */
export function mergeNotes(parts: Notes[]): Notes {
  if (parts.length === 1) return parts[0];
  const topics = parts.flatMap((p) => p.topics).map((t, i) => ({ ...t, id: `tp${i + 1}`, points: t.points.map((p, j) => ({ ...p, id: `tp${i + 1}.${j + 1}` })) }));
  let n = 0;
  const keyPoints = topics.flatMap((t) => t.points).map((p) => ({ ...p, id: `k${++n}` }));
  const bySubject = new Map<string, Notes["sections"][number]>();
  for (const x of parts.flatMap((p) => p.sections)) bySubject.set(norm(x.title), { ...x, items: [...(bySubject.get(norm(x.title))?.items ?? []), ...x.items] });
  const sections = [...bySubject.values()].map((x, i) => ({ ...x, id: `s${i + 1}`, items: dedupe(x.items).map((p, j) => ({ ...p, id: `s${i + 1}.${j + 1}` })) }));
  const actionItems = dedupe(parts.flatMap((p) => p.actionItems));
  return {
    ...parts[0],
    title: parts.find((p) => p.title)?.title ?? null,
    overview: parts.map((p) => p.overview).join(" ").slice(0, 1200),
    topics,
    keyPoints,
    decisions: dedupe(parts.flatMap((p) => p.decisions)).map((d, i) => ({ ...d, id: `d${i + 1}` })),
    openQuestions: dedupe(parts.flatMap((p) => p.openQuestions)).map((q, i) => ({ ...q, id: `q${i + 1}` })),
    sections,
    actionItems,
  };
}

/** Runs `fn`, trying again on a retryable failure after each delay; any other failure, or the last one, is thrown. */
export async function withRetries<T>(fn: () => Promise<T>, delays = PART_RETRY_DELAYS, sleep: (ms: number) => Promise<unknown> = (ms) => new Promise((r) => setTimeout(r, ms))): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= delays.length || (e as { retryable?: boolean }).retryable === false) throw e;
      await sleep(delays[i]);
    }
  }
}
