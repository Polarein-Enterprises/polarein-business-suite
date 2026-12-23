/*
 * 7.6 AC-25: fields hidden from guests and clients, or from the Member role. Owners and admins always see everything.
 * One function says which properties a person can't see; every reader of row data takes them out before anything
 * leaves the server. A formula or rollup that reads a hidden property is hidden too (hiddenClosure), so a value
 * can't come back through a calculation. No server-only import: the collab process (calendar push) loads this too. A table with nothing hidden costs one indexed existence check.
 */
import { sql } from "drizzle-orm";
import { canManageOrg, type OrgRole } from "../lib/org";
import { MAX_CONDITIONS, MAX_DEPTH } from "../lib/views/spec";
import { db } from "./db";
import { crossReads, filterPropIds } from "./table-engine";
import { unsettledColumns } from "./table-work";

export type { Audience } from "../lib/hidden-audience";
import type { Audience } from "../lib/hidden-audience";
export const AUDIENCES = ["guest", "member"] as const satisfies readonly Audience[];

/** Which audience a role belongs to: null for owners and admins (never hidden), guests (and clients) for guests, everyone else members. */
export const audienceOf = (role: OrgRole | null | undefined): Audience | null => (canManageOrg(role) ? null : role === "guest" ? "guest" : "member");

type Cand = { id: string; databaseId: string; type: string; config: Record<string, unknown> | null; hidden: boolean };
type FormulaCfg = { deps?: string[]; ast?: unknown; error?: unknown };
type RollupCfg = { relationPropId?: string; targetPropId?: string; filter?: unknown };

/** Property ids a formula or rollup column reads: its same-table deps, the columns it reads through a relation, a rollup's relation, target and filter. */
export function readsOf(type: string, config: Record<string, unknown> | null | undefined): string[] {
  if (type === "formula") {
    const f = (config?.formula ?? {}) as FormulaCfg;
    return [...(f.deps ?? []), ...crossReads(f.ast).flatMap(([rel, id]) => [rel, id])];
  }
  if (type === "rollup") {
    const r = (config?.rollup ?? {}) as RollupCfg;
    return [r.relationPropId, r.targetPropId, ...filterPropIds(r.filter)].filter((x): x is string => typeof x === "string");
  }
  return [];
}

/** The directly hidden ids plus every formula and rollup that reads one (any table, repeated until nothing new is caught). */
export function hiddenClosure(props: Cand[]): Set<string> {
  const hidden = new Set(props.filter((p) => p.hidden).map((p) => p.id));
  const reads = new Map<string, string[]>();
  for (const p of props) if (p.type === "formula" || p.type === "rollup") reads.set(p.id, readsOf(p.type, p.config));
  for (let grew = true; grew; ) {
    grew = false;
    for (const [id, deps] of reads) if (!hidden.has(id) && deps.some((d) => hidden.has(d))) (hidden.add(id), (grew = true));
  }
  return hidden;
}

const none = new Set<string>();

/** Property ids hidden from an audience in a workspace, directly or through a formula or rollup. */
export async function hiddenForAudience(audience: Audience | null, workspaceId: string, databaseId?: string): Promise<Set<string>> {
  if (!audience) return none;
  // Guests and clients also see nothing of a column whose values aren't final (table-work.ts): half of them may be wrong.
  const unsettled: string[] = [];
  if (audience === "guest") {
    const tables = await db.execute<{ id: string }>(sql`
      select id from pages where workspace_id = ${workspaceId} and kind = 'database' and page_options ? 'pending'`);
    for (const t of tables) unsettled.push(...(await unsettledColumns(t.id)));
  }
  const [any] = await db.execute<{ one: number }>(sql`
    select 1 as one from database_props p join pages d on d.id = p.database_page_id
    where d.workspace_id = ${workspaceId} and ${audience} = any(p.hidden_from) limit 1`);
  if (!any && !unsettled.length) return none;
  const also = unsettled.length ? sql`or p.id in (${sql.join(unsettled.map((id) => sql`${id}::uuid`), sql`, `)})` : sql``;
  const rows = await db.execute<{ id: string; database_page_id: string; type: string; config: Record<string, unknown> | null; hidden: boolean }>(sql`
    select p.id, p.database_page_id, p.type, p.config, (${audience} = any(p.hidden_from)) as hidden
    from database_props p join pages d on d.id = p.database_page_id
    where d.workspace_id = ${workspaceId} and (${audience} = any(p.hidden_from) or p.type in ('formula', 'rollup') ${also})`);
  const list = [...rows].map((r) => ({ id: r.id, databaseId: r.database_page_id, type: r.type, config: r.config, hidden: r.hidden || unsettled.includes(r.id) }));
  const all = hiddenClosure(list);
  return databaseId ? new Set(list.filter((p) => p.databaseId === databaseId && all.has(p.id)).map((p) => p.id)) : all;
}

/** The property ids `user` can't see (in one table when `databaseId` is given, else the whole workspace). Empty for owners and admins. */
export const hiddenPropIds = (user: { workspaceId: string; role: OrgRole }, databaseId?: string) => hiddenForAudience(audienceOf(user.role), user.workspaceId, databaseId);

/** Columns without the hidden ones (the same array when nothing is hidden). */
export const withoutHidden = <P extends { id: string }>(props: P[], hidden: Set<string>): P[] => (hidden.size ? props.filter((p) => !hidden.has(p.id)) : props);

/** Rows without the hidden columns' values (stored and computed). The same array when nothing is hidden. */
export function stripHidden<R extends { props: Record<string, unknown>; computed?: Record<string, unknown> }>(rows: R[], hidden: Set<string>): R[] {
  if (!hidden.size) return rows;
  const drop = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([k]) => !hidden.has(k)));
  return rows.map((r) => ({ ...r, props: drop(r.props ?? {}), ...(r.computed ? { computed: drop(r.computed) } : {}) }));
}

/** One row's values object without the hidden columns. */
export const stripValues = (values: Record<string, unknown>, hidden: Set<string>): Record<string, unknown> =>
  hidden.size ? Object.fromEntries(Object.entries(values).filter(([k]) => !hidden.has(k))) : values;


/* ---- Saving a view must not delete rules the saver can't see (AC-25). ---- */
type Group = { op: "and" | "or"; children: (Record<string, unknown> | Group)[] };
const isGroup = (c: unknown): c is Group => !!c && typeof c === "object" && "children" in c;
const touches = (c: Record<string, unknown> | Group, hidden: Set<string>): boolean => (isGroup(c) ? c.children.some((x) => touches(x, hidden)) : hidden.has(String(c.propId)));
/** The group as readViewSpec shows it to someone who can't see `hidden`. */
export const pruneHidden = (g: Group, hidden: Set<string>): Group => ({ op: g.op, children: g.children.filter((c) => isGroup(c) || !hidden.has(String(c.propId))).map((c) => (isGroup(c) ? pruneHidden(c, hidden) : c)) });

/** A group without its empty groups; null when nothing is left. Screens may keep or drop those. */
const bare = (g: Group): Group | null => {
  const children = g.children.flatMap((c) => (isGroup(c) ? (bare(c) ?? []) : [c]));
  return children.length ? { op: g.op, children } : null;
};
/** As a screen sends it: the column type stamped on a stored condition (stampFilter), and the order of keys, don't count. */
const shape = (g: Group | null): unknown => g && [g.op, g.children.map((c) => (isGroup(c) ? shape(c) : [c.propId, c.op, c.value ?? null]))];
const same = (a: Group, b: Group) => JSON.stringify(shape(bare(a))) === JSON.stringify(shape(bare(b)));

/** What of a stored group must still hold: of an "all of" group its hidden conditions, an "any of" group only whole. */
function hiddenPart(g: Group, hidden: Set<string>): Group | null {
  if (!touches(g, hidden)) return null;
  if (g.op === "or") return g;
  return { op: "and", children: g.children.flatMap((c) => (isGroup(c) ? (hiddenPart(c, hidden) ?? []) : hidden.has(String(c.propId)) ? [c] : [])) };
}

/**
 * The filter to store when someone who can't see `hidden` saves `next` over `stored`. What they saw, unchanged: the stored
 * filter, whole. Changed: all of what they sent AND the stored part that holds hidden conditions, so nothing they do takes
 * a row in that the hidden conditions kept out (R36 S-2: clients see the rows).
 */
export function mergeFilter(stored: Group, next: Group, hidden: Set<string>): Group {
  if (!touches(stored, hidden)) return next;
  // Switching "all of" to "any of" around one group is that group: kept wrapped, every switch would add a level.
  while (next.op === "or" && next.children.length === 1 && isGroup(next.children[0])) next = next.children[0];
  if (same(pruneHidden(stored, hidden), next)) return stored;
  let children: Group["children"] = next.op === "and" ? [...next.children] : bare(next) ? [next] : [];
  if (stored.op === "or") children.push(stored);
  else {
    for (const s of stored.children) {
      if (!touches(s, hidden)) continue;
      // A group they left as their screen showed it goes back whole; one of theirs beside it would only narrow it.
      const at = isGroup(s) && next.op === "and" ? children.findIndex((c) => isGroup(c) && bare(pruneHidden(s, hidden)) !== null && same(pruneHidden(s, hidden), c)) : -1;
      if (at >= 0) children[at] = s;
      else if (!isGroup(s)) children.push(s);
      else {
        const part = hiddenPart(s, hidden)!;
        children = children.concat(part.op === "and" ? part.children : [part]);
      }
    }
  }
  return { op: "and", children: unique(children) };
}

/** A AND A is A: an old condition isn't kept once more with every edit. */
function unique(children: Group["children"]): Group["children"] {
  const seen = new Set<string>();
  return children.filter((c) => {
    const key = JSON.stringify(shape(isGroup(c) ? bare(c) : { op: "and", children: [c] }));
    return !seen.has(key) && Boolean(seen.add(key));
  });
}

/** Whether a stored filter has parts this person can't see (their screen says so, without naming them). */
export const hasHiddenPart = (filter: unknown, hidden: Set<string>): boolean => hidden.size > 0 && isGroup(filter) && touches(filter, hidden);

/** Whether a filter is small enough to be read back whole (readViewSpec cuts what is deeper or longer, which would widen it). */
export function filterFits(g: unknown, depth = 1, count = { n: 0 }): boolean {
  return depth <= MAX_DEPTH && (g as Group).children.every((c) => (isGroup(c) ? filterFits(c, depth + 1, count) : ++count.n <= MAX_CONDITIONS));
}

/**
 * True when what someone sends holds a rule on a column they can't see. Their screen never had such a column, so the rule
 * is new and theirs; the stored ones are put back by mergeHiddenRules.
 */
export function addsHiddenRule(spec: Parameters<typeof mergeHiddenRules>[0], hidden: Set<string>): boolean {
  return (
    hidden.size > 0 &&
    (touches(spec.filter as Group, hidden) ||
      spec.sorts.some((s) => hidden.has(s.propId)) ||
      [spec.group, spec.subGroup, spec.columnTotal].some((g) => g && hidden.has(g.propId)) ||
      Object.keys(spec.calcs).some((id) => hidden.has(id)) ||
      spec.colorRules.some((c) => hidden.has(c.target) || touches(c.filter as Group, hidden)))
  );
}

/** `next` (validated, from a client that never saw the hidden columns) with every rule `stored` holds on a hidden column put back. Same object when nothing is hidden. */
export function mergeHiddenRules<S extends { filter: unknown; sorts: { propId: string }[]; group: { propId: string } | null; subGroup: { propId: string } | null; calcs: Record<string, unknown>; columnTotal?: { propId: string }; colorRules: { filter: unknown; target: string }[]; props: { id: string }[] }>(stored: S, next: S, hidden: Set<string>): S {
  if (!hidden.size) return next;
  const colorRules = [...next.colorRules];
  for (const c of stored.colorRules) {
    if (hidden.has(c.target)) colorRules.push(c);
    else if (touches(c.filter as Group, hidden)) {
      const seen = JSON.stringify(pruneHidden(c.filter as Group, hidden));
      const at = colorRules.findIndex((n) => n.target === c.target && JSON.stringify(n.filter) === seen);
      if (at >= 0) colorRules[at] = c;
    }
  }
  const order = new Set(next.props.map((p) => p.id));
  return {
    ...next,
    filter: mergeFilter(stored.filter as Group, next.filter as Group, hidden),
    sorts: [...next.sorts, ...stored.sorts.filter((s) => hidden.has(s.propId))],
    group: next.group ?? (stored.group && hidden.has(stored.group.propId) ? stored.group : null),
    subGroup: next.subGroup ?? (stored.subGroup && hidden.has(stored.subGroup.propId) ? stored.subGroup : null),
    columnTotal: next.columnTotal ?? (stored.columnTotal && hidden.has(stored.columnTotal.propId) ? stored.columnTotal : undefined),
    calcs: { ...next.calcs, ...Object.fromEntries(Object.entries(stored.calcs).filter(([id]) => hidden.has(id))) },
    colorRules,
    props: [...next.props, ...stored.props.filter((p) => hidden.has(p.id) && !order.has(p.id))],
  };
}
