/*
 * TB-3 logic 11 and 12, pure. Filter, sort, group, visible fields and layout wait in a draft until "Save"
 * (or are dropped by "Reset"); everything else about a view (widths, row height, totals, collapsed groups)
 * still saves at once. Conditions on a deleted field are counted, so the view bar can say so.
 */
import type { Level } from "@/lib/access";
import { isGroup, type FilterGroup, type GroupBy, type ViewSpec } from "./spec";

/** Key order doesn't matter: the database (jsonb) reorders it. */
const stable = (v: unknown): string =>
  Array.isArray(v)
    ? `[${v.map(stable).join(",")}]`
    : v && typeof v === "object"
      ? `{${Object.entries(v).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => `${JSON.stringify(k)}:${stable(x)}`).join(",")}}`
      : JSON.stringify(v ?? null);

/** The stamped column types are the server's bookkeeping, not a change anyone made. */
const untyped = (g: FilterGroup): unknown => ({ op: g.op, children: g.children.map((c) => (isGroup(c) ? untyped(c) : { propId: c.propId, op: c.op, value: c.value })) });

/** A board groups itself when it has no group (`auto`): that is nobody's change. */
const groupKey = (g: GroupBy | null, other: GroupBy | null) =>
  !g || (g.auto && !other) ? null : { propId: g.propId, bucket: g.bucket, hideEmpty: g.hideEmpty, order: g.order, manual: g.manual };

/** `ignore`: columns left out of the field comparison (ones the stored view has never listed). */
/**
 * The level on a table needed to Save filter, sort, group, fields or layout on its shared tabs. PRD TB-3 logic 11 says
 * "full"; ordinary members only have edit, so it stays "edit" (docs/DECISIONS-LOG.md, "Who can add columns and views")
 * until the owner says otherwise. Change this one line to switch.
 */
export const SAVE_VIEW_LEVEL: Level = "edit";

export function sharedChanged(a: ViewSpec, b: ViewSpec, ignore: Set<string> = new Set()): boolean {
  const key = (s: ViewSpec, o: ViewSpec) =>
    stable({
      type: s.type,
      filter: untyped(s.filter),
      sorts: s.sorts,
      group: groupKey(s.group, o.group),
      subGroup: groupKey(s.subGroup, o.subGroup),
      props: s.props.filter((p) => !ignore.has(p.id)).map((p) => [p.id, p.visible]),
    });
  return key(a, b) !== key(b, a);
}

const DRAFTED = new Set(["type", "filter", "sorts", "group", "subGroup", "props"]);

/**
 * One change to the view on screen: `next` is what the screen shows now, `save` is what to store at once
 * (null: it waits for Save). `save` never carries the unsaved draft.
 */
export function splitViewPatch(saved: ViewSpec, current: ViewSpec, patch: Partial<ViewSpec>): { next: ViewSpec; save: ViewSpec | null } {
  const next = { ...current, ...patch };
  // "Insert column left/right" places a column that was just made: a change to the table, not to this person's view.
  const added = (patch.props ?? []).filter((p) => !current.props.some((c) => c.id === p.id));
  if (!added.length && sharedChanged(current, next)) return { next, save: null };
  if (!sharedChanged(saved, current)) return { next, save: next };
  const save: ViewSpec = { ...saved };
  for (const k of Object.keys(patch) as (keyof ViewSpec)[]) if (!DRAFTED.has(k)) (save as Record<string, unknown>)[k] = next[k];
  if (patch.props) {
    const now = new Map(next.props.map((p) => [p.id, p]));
    save.props = [...saved.props.map((p) => ({ ...p, width: now.get(p.id)?.width, wrap: now.get(p.id)?.wrap })), ...added.filter((p) => !saved.props.some((s) => s.id === p.id))];
  }
  for (const k of ["group", "subGroup"] as const) {
    const g = next[k];
    if (k in patch && g && saved[k]?.propId === g.propId) save[k] = { ...saved[k]!, collapsed: g.collapsed, opened: g.opened };
    else if (k in patch && g?.auto && !saved[k]) save[k] = g;
  }
  return { next, save };
}

/** The ids of filter conditions on fields that no longer exist, one per condition. `known`: every live field. */
export function brokenConditions(spec: unknown, known: Set<string>): string[] {
  const walk = (g: unknown): string[] => {
    const x = g as { children?: unknown[]; propId?: unknown } | null;
    if (Array.isArray(x?.children)) return x.children.flatMap(walk);
    return typeof x?.propId === "string" && !known.has(x.propId) ? [x.propId] : [];
  };
  return walk((spec as { filter?: unknown } | null)?.filter);
}

/** The filter without its broken conditions (and without groups that leaves empty). */
export function withoutBroken(g: FilterGroup, known: Set<string>): FilterGroup {
  return {
    op: g.op,
    children: g.children.flatMap((c): FilterGroup["children"] => {
      if (!isGroup(c)) return known.has(c.propId) ? [c] : [];
      const inner = withoutBroken(c, known);
      return inner.children.length ? [inner] : [];
    }),
  };
}

type Obj = Record<string, unknown>;

/** `current` with only the keys that differ between `seen` and `next` taken from `next`. */
function changedOnto<T extends object>(current: T, seen: T, next: T): T {
  const out = { ...current } as Obj;
  for (const k of new Set([...Object.keys(seen), ...Object.keys(next)])) {
    if (stable((seen as Obj)[k]) === stable((next as Obj)[k])) continue;
    if ((next as Obj)[k] === undefined) delete out[k];
    else out[k] = (next as Obj)[k];
  }
  return out as T;
}

/**
 * One person's save applied over what is stored now: `seen` is the saved view their screen started from, `next` what
 * they send. Only what they changed lands (column by column for the fields), so a stale tab takes nothing away.
 */
export function mergeChanged(current: ViewSpec, seen: ViewSpec, next: ViewSpec): ViewSpec {
  const out = changedOnto(current, seen, next);
  if (stable(seen.props) !== stable(next.props)) {
    const was = new Map(seen.props.map((p) => [p.id, p]));
    const is = new Map(next.props.map((p) => [p.id, p]));
    const have = new Map(current.props.map((p) => [p.id, p]));
    const entry = (id: string) => {
      const c = have.get(id), s = was.get(id), n = is.get(id);
      return c && s && n ? changedOnto(c, s, n) : (n ?? c)!;
    };
    const order = (list: ViewSpec["props"]) => list.filter((p) => was.has(p.id) && is.has(p.id)).map((p) => p.id).join();
    // Moved columns take this person's order; otherwise the stored order stays.
    const base = order(seen.props) !== order(next.props) ? next.props : current.props;
    const ids = [...new Set([...base.map((p) => p.id), ...next.props.filter((p) => !was.has(p.id)).map((p) => p.id), ...current.props.map((p) => p.id)])];
    out.props = ids.map(entry);
  }
  for (const k of ["group", "subGroup"] as const) {
    const c = current[k], s = seen[k], n = next[k];
    if (c && s && n && c.propId === s.propId && s.propId === n.propId) out[k] = changedOnto(c, s, n);
  }
  return out;
}
