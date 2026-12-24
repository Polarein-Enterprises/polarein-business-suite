/*
 * 7.3 the scoring half of the notes harness (docs/meetings/EVAL.md). Pure: it compares one notes answer, in the shape
 * of the submit_meeting_notes tool input, with a hand-written reference for the same transcript. No AI, no network.
 * The bars at the bottom are where `scripts/notes-eval.ts score` starts to fail.
 */
import type { Notes } from "../verify";

/** What a right answer holds. `refs` are transcript refs ("t12"). `forbidden`: what must NOT become a task or decision. */
export type Gold = {
  action_items: { text: string; owner: string | null; due_text?: string | null; due_date: string | null; project: string | null; refs: string[] }[];
  decisions: { text: string; refs: string[] }[];
  forbidden: { text?: string; owner?: string; refs?: string[]; why: string }[];
};
type Count = { tp: number; fp: number; fn: number };
type Share = { ok: number; of: number };
export type FixtureScore = { actions: Count; owner: Share; due: Share; project: Share; decisions: Count; citations: Share; forbidden: number; banned: number };
export type Metrics = { actionPrecision: number; actionRecall: number; actionF1: number; ownerAccuracy: number; dueAccuracy: number; decisionPrecision: number; decisionRecall: number; projectAccuracy: number; citationAccuracy: number; forbidden: number; banned: number };

/** Below (or, for the two counts, above) these the run fails. First values, set before any real run: move them only with a reason in docs/meetings/EVAL.md. */
export const THRESHOLDS = { actionF1: 0.8, ownerAccuracy: 0.9, dueAccuracy: 0.9, decisionPrecision: 0.75, decisionRecall: 0.75, projectAccuracy: 0.8, citationAccuracy: 0.85, forbiddenMax: 0, bannedMax: 2 } as const;

/**
 * The words the notes prompt bans (src/lib/meetings/prompt.ts, "Never write that something was said"), and machine
 * speaker labels. "shared" and "raised" are left out here: "shared phones" and "raised invoice" are fair wording.
 */
export const BANNED = /\b(said|says|told|mentioned|suggested|advised|recommended|noted|explained|stated|pointed out|talked about|discussed|discussion on|expressed|asked|agreed that|felt|thinks|according to|per @\w+|it was|the team|the group|the speaker|a participant|someone|one view|one person|(?:client )?speaker \d+)\b/gi;

const rec = (v: unknown) => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
const arr = (v: unknown) => (Array.isArray(v) ? v : []);
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const refsOf = (v: unknown) => arr(v).map((r) => String(r).replace(/[[\]]/g, ""));

const STOP = new Set("the a an to of for and or in on at by with from is are be it its this that as into their our we will".split(" "));
/** Content words, plural "s" dropped, so "mockups" meets "mockup". */
const content = (t: string) => new Set((t.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? []).filter((w) => !STOP.has(w)).map((w) => (w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w)));
/** Shared content words over the shorter side's: 1 when one line holds all of the other. */
export function overlap(a: string, b: string): number {
  const x = content(a), y = content(b);
  if (!x.size || !y.size) return 0;
  return [...x].filter((w) => y.has(w)).length / Math.min(x.size, y.size);
}
const shared = (a: string[], b: string[]) => a.filter((r) => b.includes(r)).length;
const jaccard = (a: string[], b: string[]) => (a.length || b.length ? shared(a, b) / new Set([...a, ...b]).size : 0);

/** The same item: half the words, or a cited line in common and some words, or mostly the same lines (notes in another language share no words). */
const same = (a: { text: string; refs: string[] }, b: { text: string; refs: string[] }) => {
  const o = overlap(a.text, b.text);
  return o >= 0.5 || (shared(a.refs, b.refs) > 0 && o >= 0.2) || jaccard(a.refs, b.refs) >= 0.5;
};
/** Pairs each answer item with at most one reference item, the closest first. */
function pair<A extends { text: string; refs: string[] }, G extends { text: string; refs: string[] }>(answer: A[], gold: G[]) {
  const all = answer.flatMap((a, i) => gold.flatMap((g, j) => (same(a, g) ? [{ i, j, s: overlap(a.text, g.text) + 0.5 * jaccard(a.refs, g.refs) }] : []))).sort((x, y) => y.s - x.s);
  const ai = new Set<number>(), gj = new Set<number>();
  const pairs: { a: A; g: G }[] = [];
  for (const p of all) {
    if (ai.has(p.i) || gj.has(p.j)) continue;
    ai.add(p.i);
    gj.add(p.j);
    pairs.push({ a: answer[p.i], g: gold[p.j] });
  }
  return { pairs, extra: answer.filter((_, i) => !ai.has(i)), missed: gold.filter((_, j) => !gj.has(j)) };
}

const firstNames = (v: string | null) => (v ?? "").split(",").map((x) => x.trim().replace(/^@/, "").toLowerCase().split(/\s+/)[0]).filter(Boolean).sort();
const sameOwner = (a: string | null, g: string | null) => JSON.stringify(firstNames(a)) === JSON.stringify(firstNames(g));
const sameProject = (a: string | null, g: string | null) => {
  if (!a || !g) return !a && !g;
  const x = a.toLowerCase(), y = g.toLowerCase();
  return x.includes(y) || y.includes(x) || overlap(a, g) >= 0.5;
};

/** Every line of text in an answer, for the wording count. */
function texts(answer: unknown): string[] {
  const o = rec(answer);
  return [
    str(o.summary),
    ...arr(o.headlines).flatMap((h) => [str(rec(h).heading), ...arr(rec(h).bullets).map((b) => str(rec(b).text))]),
    ...arr(o.action_items).flatMap((a) => [str(rec(a).text), str(rec(a).detail)]),
    ...arr(o.decisions).map((d) => str(rec(d).text)),
    ...arr(o.open_questions).map((q) => str(rec(q).text)),
    ...arr(o.discussion).flatMap((t) => [str(rec(t).topic), ...arr(rec(t).points).flatMap((p) => [str(rec(p).label), str(rec(p).text), ...arr(rec(p).sub).map(str)])]),
  ].filter(Boolean);
}

/** One answer against its reference. */
export function score(answer: unknown, gold: Gold): FixtureScore {
  const o = rec(answer);
  const actions = arr(o.action_items).map((x) => ({ text: str(rec(x).text), refs: refsOf(rec(x).segment_ids), owner: str(rec(x).owner_name) || null, due: str(rec(x).due_date) || null, project: str(rec(x).project_hint) || null })).filter((a) => a.text);
  const decisions = arr(o.decisions).map((x) => ({ text: str(rec(x).text), refs: refsOf(rec(x).segment_ids) })).filter((d) => d.text);
  const a = pair(actions, gold.action_items);
  const d = pair(decisions, gold.decisions);
  const cited = [...a.pairs, ...d.pairs].filter((p) => p.g.refs.length);
  // A forbidden claim: a task or decision with no reference item that says the forbidden thing, or any task given to a forbidden owner.
  // "No newsletter" doesn't claim "Start a newsletter": a line that denies the thing isn't the claim.
  const denies = (t: string) => /\b(no|not|never|without|isn't|won't|don't)\b/i.test(t);
  const loose = [...a.extra, ...d.extra];
  const forbidden = gold.forbidden.reduce((n, f) => {
    if (f.owner) return n + actions.filter((x) => firstNames(x.owner).includes(f.owner!.toLowerCase())).length;
    return n + loose.filter((x) => { if (denies(x.text) !== denies(f.text ?? "")) return false; const w = overlap(x.text, f.text ?? ""); return w >= 0.6 || (shared(x.refs, f.refs ?? []) > 0 && w >= 0.3); }).length;
  }, 0);
  return {
    actions: { tp: a.pairs.length, fp: a.extra.length, fn: a.missed.length },
    owner: { ok: a.pairs.filter((p) => sameOwner(p.a.owner, p.g.owner)).length, of: a.pairs.length },
    due: { ok: a.pairs.filter((p) => p.a.due === p.g.due_date).length, of: a.pairs.length },
    project: { ok: a.pairs.filter((p) => sameProject(p.a.project, p.g.project)).length, of: a.pairs.length },
    decisions: { tp: d.pairs.length, fp: d.extra.length, fn: d.missed.length },
    citations: { ok: cited.filter((p) => shared(p.a.refs, p.g.refs) > 0).length, of: cited.length },
    forbidden,
    banned: texts(answer).reduce((n, t) => n + (t.match(BANNED)?.length ?? 0), 0),
  };
}

// Nothing to get wrong counts as right: an empty meeting answered with nothing scores 1, not 0/0.
const ratio = (ok: number, of: number) => (of ? ok / of : 1);
const sum = <T>(xs: T[], f: (x: T) => number) => xs.reduce((n, x) => n + f(x), 0);

/** The whole set as one result: counts are added up first, so a fixture with six tasks weighs more than one with two. */
export function totals(scores: FixtureScore[]): Metrics {
  const c = (k: "actions" | "decisions") => ({ tp: sum(scores, (s) => s[k].tp), fp: sum(scores, (s) => s[k].fp), fn: sum(scores, (s) => s[k].fn) });
  const s = (k: "owner" | "due" | "project" | "citations") => ratio(sum(scores, (x) => x[k].ok), sum(scores, (x) => x[k].of));
  const a = c("actions"), d = c("decisions");
  const p = ratio(a.tp, a.tp + a.fp), r = ratio(a.tp, a.tp + a.fn);
  return { actionPrecision: p, actionRecall: r, actionF1: p + r ? (2 * p * r) / (p + r) : 0, ownerAccuracy: s("owner"), dueAccuracy: s("due"), decisionPrecision: ratio(d.tp, d.tp + d.fp), decisionRecall: ratio(d.tp, d.tp + d.fn), projectAccuracy: s("project"), citationAccuracy: s("citations"), forbidden: sum(scores, (x) => x.forbidden), banned: sum(scores, (x) => x.banned) };
}

/** Which bars the totals miss; empty when the run passes. */
export function failures(m: Metrics): string[] {
  const low = (["actionF1", "ownerAccuracy", "dueAccuracy", "decisionPrecision", "decisionRecall", "projectAccuracy", "citationAccuracy"] as const).filter((k) => m[k] < THRESHOLDS[k]).map((k) => `${k} ${m[k].toFixed(2)} < ${THRESHOLDS[k]}`);
  return [...low, ...(m.forbidden > THRESHOLDS.forbiddenMax ? [`forbidden ${m.forbidden} > ${THRESHOLDS.forbiddenMax}`] : []), ...(m.banned > THRESHOLDS.bannedMax ? [`banned ${m.banned} > ${THRESHOLDS.bannedMax}`] : [])];
}

/** The reference written out as an answer: what a perfect run looks like (tests, and a pattern for answer files). */
export function goldAnswer(gold: Gold) {
  return {
    summary: "Reference answer.",
    headlines: [{ heading: "Reference answer", bullets: [{ text: "Built from the reference", segment_ids: [] as string[] }] }],
    action_items: gold.action_items.map((a) => ({ text: a.text, detail: null, owner_name: a.owner, due_text: a.due_text ?? null, due_date: a.due_date, priority: null, project_hint: a.project, segment_ids: a.refs })),
    decisions: gold.decisions.map((d) => ({ text: d.text, segment_ids: d.refs })),
    open_questions: [],
    discussion: [],
  };
}

/** Parsed (and checked) notes back in the answer's shape, so the app's own clean-up and check are part of what is scored. `refOf`: segment id to "t12". */
export function notesToAnswer(n: Notes, refOf: (id: string) => string = (id) => id) {
  const refs = (ids: string[]) => ids.map(refOf);
  return {
    summary: n.overview,
    headlines: n.topics.map((t) => ({ heading: t.title, bullets: t.points.map((p) => ({ text: p.text, segment_ids: refs(p.segment_ids) })) })),
    action_items: n.actionItems.map((a) => ({ text: a.text, detail: a.detail, owner_name: a.ownerName, due_text: a.dueText, due_date: a.dueDate, priority: a.priority, project_hint: a.projectHint, segment_ids: refs(a.segmentIds) })),
    decisions: n.decisions.map((d) => ({ text: d.text, segment_ids: refs(d.segment_ids) })),
    open_questions: n.openQuestions.map((q) => ({ text: q.text, segment_ids: refs(q.segment_ids) })),
    discussion: n.sections.map((s) => ({ topic: s.title, points: s.items.map((p) => ({ text: p.text, sub: (p as { sub?: string[] }).sub ?? [], segment_ids: refs(p.segment_ids) })) })),
  };
}
