/*
 * A PBS table as Reckon's SheetInput. Pure, and it decides nothing about what a column means: that is Reckon's work.
 * It gets the table after PBS took out what the viewer may not see (getDatabase), so nothing here checks access.
 */
import { groupOf } from "@/lib/props/registry";
import type { Prop, Row } from "@/lib/props/types";
import type { ColumnKind, MappingOverrides, SheetChange, SheetColumn, SheetInput, SheetPerson, SheetRow, SheetValue } from "./contract";

type Value = (row: Row, p: Prop) => SheetValue;
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === null || v === undefined || v === "" ? [] : [v]);
const ids = (v: unknown): string[] | null => {
  const out = list(v).flatMap((x) => (typeof x === "string" ? [x] : x && typeof x === "object" && typeof (x as { id?: unknown }).id === "string" && !(x as { restricted?: boolean }).restricted ? [(x as { id: string }).id] : []));
  return out.length ? out : null;
};
const text = (v: unknown) => (typeof v === "string" && v ? v : null);
const number = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
/** "start" or "start/end" in a cell; { start, end } out of a formula. */
const date = (v: unknown): SheetValue => {
  const [start, end] = typeof v === "string" ? v.split("/") : v && typeof v === "object" ? [(v as { start?: string }).start, (v as { end?: string }).end] : [];
  return start ? (end ? { start, end } : start) : null;
};

/** The types Reckon has a use for. Every other column goes along as "other", by name only, without its values. */
const KINDS: Partial<Record<Prop["type"], [ColumnKind, Value]>> = {
  title: ["title", (r) => text(r.title)],
  text: ["text", (r, p) => text(r.props[p.id])],
  number: ["number", (r, p) => number(r.props[p.id])],
  select: ["select", (r, p) => text(r.props[p.id])],
  multi_select: ["multi_select", (r, p) => ids(r.props[p.id])],
  status: ["status", (r, p) => text(r.props[p.id])],
  date: ["date", (r, p) => date(r.props[p.id])],
  person: ["person", (r, p) => ids(r.props[p.id])],
  checkbox: ["checkbox", (r, p) => r.props[p.id] === true],
  relation: ["relation", (r, p) => ids(r.props[p.id])],
  duration: ["duration", (r, p) => number(r.props[p.id])],
  created_time: ["created_time", (r) => r.meta.createdAt],
  edited_time: ["edited_time", (r) => r.meta.editedAt],
  unique_id: ["id", (r) => (r.meta.number === null ? null : String(r.meta.number))],
};
/** A formula or rollup counts as what it gives: a due date worked out by a formula is a date. */
const RESULTS: Partial<Record<ColumnKind, Value>> = {
  number: (r, p) => number(r.computed[p.id]),
  text: (r, p) => text(r.computed[p.id]),
  date: (r, p) => date(r.computed[p.id]),
  checkbox: (r, p) => r.computed[p.id] === true,
};
function resultKind(p: Prop): ColumnKind {
  if (p.type === "rollup") {
    const { fn, targetType } = p.config?.rollup ?? {};
    if (fn === "show_original" || fn === "show_unique") return "other";
    return fn === "earliest" || fn === "latest" || ((fn === "min" || fn === "max") && /^(date|created_time|edited_time)$/.test(targetType ?? "")) ? "date" : "number";
  }
  const t = p.config?.formula?.type;
  return t === "number" || t === "text" || t === "date" ? t : t === "boolean" ? "checkbox" : "other";
}

const relationRole = (p: Prop, tableId: string): SheetColumn["relation"] => {
  const r = p.config?.relation;
  return r?.databaseId === tableId ? (r.parentItem ? "parent" : r.blockedBy ? "blocked_by" : "other") : "other";
};

/** What the block stores, without what this viewer's table doesn't hold (a deleted or hidden column, a deleted option). */
export function knownOverrides(o: MappingOverrides, props: Pick<Prop, "id" | "options">[]): MappingOverrides {
  const columns = new Set([TITLE, ...props.map((p) => p.id)]);
  const options = new Set(["true", "false", ...props.flatMap((p) => p.options.map((x) => x.id))]);
  return {
    columns: Object.fromEntries(Object.entries(o.columns ?? {}).filter(([, id]) => id === null || columns.has(id))),
    statuses: Object.fromEntries(Object.entries(o.statuses ?? {}).filter(([id]) => options.has(id))),
  };
}

/** The names of linked rows (a milestone kept as a page): only the ones the person may open. */
function linkNames(rows: Row[], id: string): SheetColumn["options"] {
  const names = new Map<string, string>();
  for (const r of rows) for (const x of list(r.props[id])) {
    const l = x as { id?: unknown; title?: unknown; restricted?: boolean };
    if (typeof l.id === "string" && typeof l.title === "string" && !l.restricted) names.set(l.id, l.title);
  }
  return [...names].map(([key, name]) => ({ id: key, name }));
}

/** A table without a column of its own for the title still has row names. */
const TITLE = "title";

export function toSheet(t: {
  id: string;
  title: string;
  props: Prop[];
  rows: Row[];
  people: SheetPerson[];
  changes: SheetChange[];
  now: string;
  timeZone: string;
  overrides: MappingOverrides;
  viewer: SheetInput["viewer"];
}): SheetInput {
  const columns: SheetColumn[] = [];
  const read: [string, (r: Row) => SheetValue][] = [];
  for (const p of t.props) {
    const own = KINDS[p.type];
    const kind = own?.[0] ?? (p.type === "formula" || p.type === "rollup" ? resultKind(p) : "other");
    const value = own?.[1] ?? RESULTS[kind];
    columns.push({
      id: p.id,
      name: p.name,
      kind,
      ...(kind === "select" || kind === "multi_select" || kind === "status" ? { options: p.options.map((o) => ({ id: o.id, name: o.name, group: p.type === "status" ? groupOf(p, o) : null })) } : {}),
      ...(kind === "relation" ? { relation: relationRole(p, t.id), options: linkNames(t.rows, p.id) } : {}),
    });
    if (value) read.push([p.id, (r) => value(r, p)]);
  }
  if (!columns.some((c) => c.kind === "title")) {
    columns.unshift({ id: TITLE, name: TITLE, kind: "title" });
    read.push([TITLE, (r) => text(r.title)]);
  }
  const parent = columns.find((c) => c.relation === "parent")?.id;
  const rows = t.rows.map((r): SheetRow => {
    const values: Record<string, SheetValue> = {};
    for (const [id, get] of read) {
      const v = get(r);
      if (v !== null) values[id] = v;
    }
    const up = parent && values[parent];
    return { id: r.id, parentId: Array.isArray(up) ? up[0] : null, createdAt: r.meta.createdAt, values };
  });
  // Only the people this table names: not the firm's whole list.
  const named = new Set(columns.filter((c) => c.kind === "person").flatMap((c) => rows.flatMap((r) => (r.values[c.id] as string[] | undefined) ?? [])));
  const tracked = t.props.filter((p) => p.type === "status").map((p) => p.id);
  return {
    id: t.id,
    title: t.title,
    columns,
    rows,
    changes: t.changes.filter((c) => tracked.includes(c.columnId)),
    trackedColumns: tracked,
    people: t.people.filter((p) => named.has(p.id)).map(({ id, name }) => ({ id, name })),
    now: t.now,
    timeZone: t.timeZone,
    overrides: t.overrides,
    viewer: t.viewer,
  };
}
