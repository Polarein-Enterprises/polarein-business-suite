/*
 * What has to be read to know a column's value, for the reads that fetch only some of a row's values
 * (a view's first pass in server/views.ts, the linked rows of a rollup in server/table-engine.ts).
 */
import { progressConfig } from "./more";
import type { Prop, PropType } from "./types";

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
 */
export function withSources(ids: Iterable<string>, props: Pick<Prop, "id" | "type" | "config">[]): Set<string> | null {
  const byId = new Map(props.map((p) => [p.id, p]));
  const out = new Set(ids);
  // A set is walked in insertion order, so what is added here is visited too.
  for (const id of out) {
    const p = byId.get(id);
    if (!p) continue;
    if (!STORED.has(p.type)) return null;
    // A progress column that reads another has no value of its own.
    const source = p.type === "progress" ? progressConfig(p.config).source : undefined;
    if (source) out.add(source);
  }
  return out;
}
