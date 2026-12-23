/*
 * What has to be read to know a column's value: for the reads that fetch only some of a row's values (a view's first pass
 * in server/views.ts, the linked rows of a rollup in server/table-engine.ts), and for hidden columns (server/hidden-props.ts).
 */
import { progressConfig } from "./more";
import type { Prop, PropType } from "./types";

/** Ids of the cells' related-table columns a formula reads through a relation: [relationId, columnId] pairs. */
export function crossReads(ast: unknown): [string, string][] {
  const out: [string, string][] = [];
  const walk = (n: unknown) => {
    if (!n || typeof n !== "object") return;
    if (Array.isArray(n)) return n.forEach(walk);
    const o = n as { k?: string; rel?: string; id?: string };
    if (o.k === "prop" && o.rel && o.id) out.push([o.rel, o.id]);
    for (const v of Object.values(n)) if (v && typeof v === "object") walk(v);
  };
  walk(ast);
  return out;
}

export function filterPropIds(g: unknown): string[] {
  const kids = (g as { children?: unknown[] } | undefined)?.children;
  return kids ? kids.flatMap((c) => ((c as { children?: unknown }).children ? filterPropIds(c) : [(c as { propId: string }).propId])) : [];
}

type Config = Record<string, unknown>;
const ids = (...x: unknown[]) => x.filter((v): v is string => typeof v === "string" && v !== "");

/**
 * THE RULE (7.6 AC-25): which columns each type's value is worked out from, one entry per type, so a new type can't be
 * forgotten (the type checker asks for it here, and sources.test.ts goes through the registry). null: its value is its own.
 * A row's title made from columns is not here: that is the table's title setting, not a type (lib/title.ts titleParts).
 */
const READS: Record<PropType, ((config: Config) => string[]) | null> = {
  formula: (c) => {
    const f = (c.formula ?? {}) as { deps?: string[]; ast?: unknown };
    return [...(f.deps ?? []), ...crossReads(f.ast).flat()];
  },
  rollup: (c) => {
    const r = (c.rollup ?? {}) as { relationPropId?: string; targetPropId?: string; filter?: unknown };
    return ids(r.relationPropId, r.targetPropId, ...filterPropIds(r.filter));
  },
  progress: (c) => ids((c.progress as { source?: string } | undefined)?.source),
  // "created" is the row's own creation time, not a column.
  sla: (c) => ids((c.sla as { from?: string } | undefined)?.from).filter((x) => x !== "created"),
  status_history: (c) => ids((c.statusHistory as { statusPropId?: string } | undefined)?.statusPropId),
  title: null, text: null, number: null, select: null, multi_select: null, status: null, date: null, person: null, files: null,
  checkbox: null, url: null, email: null, phone: null, duration: null, relation: null, created_time: null, created_by: null,
  edited_time: null, edited_by: null, unique_id: null, button: null, subtable: null, rating: null, currency: null, time: null,
  place: null, verification: null, approval: null, color: null, icon: null, barcode: null, signature: null, vote: null,
};

export const READING_TYPES = (Object.keys(READS) as PropType[]).filter((t) => READS[t]);

/** The column ids a column of this type and settings reads. Throws for a type nobody classified: never "nothing" by default. */
export function readsOf(type: string, config: object | null | undefined): string[] {
  const reads = READS[type as PropType];
  if (reads === undefined) throw new Error(`readsOf: unclassified column type ${type}`);
  return reads ? reads((config ?? {}) as Config) : [];
}

/**
 * Types whose value is in the row already: its own cell, what the server keeps for it, or the row's own title, dates,
 * editor and number. An allow list: a type that isn't here is worked out from something else, and whoever reads it
 * reads every row in full. (Formulas and rollups worked out on reading are told apart by onReadIds.)
 */
const STORED = new Set<PropType>([
  "title", "text", "number", "select", "multi_select", "status", "date", "person", "files", "checkbox", "url", "email", "phone",
  "duration", "formula", "relation", "rollup", "created_time", "edited_time", "edited_by", "unique_id",
  "rating", "progress", "currency", "time", "place", "verification", "approval", "color", "icon", "barcode", "signature", "vote",
]);

/**
 * `ids` and every column their values are read from, all the way down; null when one of them isn't simply stored.
 * `props` are their table's columns: an id that isn't among them (deleted, or hidden from the viewer) has nothing to read.
 * `alsoStored` is a type this caller's read can get on its own.
 */
export function withSources(ids: Iterable<string>, props: Pick<Prop, "id" | "type" | "config">[], alsoStored?: PropType): Set<string> | null {
  const byId = new Map(props.map((p) => [p.id, p]));
  const out = new Set(ids);
  // A set is walked in insertion order, so what is added here is visited too.
  for (const id of out) {
    const p = byId.get(id);
    if (!p) continue;
    if (!STORED.has(p.type) && p.type !== alsoStored) return null;
    // A progress column that reads another has no value of its own.
    const source = p.type === "progress" ? progressConfig(p.config).source : undefined;
    if (source) out.add(source);
  }
  return out;
}
