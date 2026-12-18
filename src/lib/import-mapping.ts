/*
 * 7.2.12 Spreadsheet import: column mapping and the Person / Relation cell matching (pure, shared by the wizard
 * and src/server/import-actions.ts). Like Notion's CSV import: a source column whose name matches a field fills
 * that field, and Person / Relation cells match people by name or email and rows by title, comma separated.
 */
import type { Prop, PropType } from "./props/types";

/** Existing columns an import can fill: the importable types plus Person (by name / email) and Relation (by row title). */
export const MAPPABLE_TYPES: PropType[] = ["title", "text", "number", "duration", "select", "multi_select", "status", "date", "checkbox", "url", "email", "phone", "person", "relation"];

const key = (s: string) => s.trim().toLowerCase();

/** Case, spaces, punctuation and a plural "s" ignored: "Client Name", "client_names" and "ClientName" read alike. */
export const normName = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "").replace(/s$/, "");

function distance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

/** The existing field a source column fills by default: the same name, else the nearest (up to 2 edits for names of 5+ letters). */
export function defaultTarget(header: string, props: Pick<Prop, "id" | "name" | "type">[]): string | null {
  const fields = props.filter((p) => MAPPABLE_TYPES.includes(p.type));
  const exact = fields.find((p) => key(p.name) === key(header));
  if (exact) return exact.id;
  const h = normName(header);
  if (!h) return null;
  const same = fields.find((p) => normName(p.name) === h);
  if (same) return same.id;
  if (h.length < 5) return null;
  let best: { id: string; d: number } | null = null;
  for (const p of fields) {
    const n = normName(p.name);
    if (n.length < 5) continue;
    const d = distance(h, n);
    if (d <= 2 && (!best || d < best.d)) best = { id: p.id, d };
  }
  return best?.id ?? null;
}

/**
 * Where a "+ New column" mapping goes: a field with that name already (any case) is filled instead, as Notion does;
 * when that field can't be filled (a formula, say) the new column gets a free name ("Total 2").
 */
export function resolveNewColumn(header: string, props: Pick<Prop, "id" | "name" | "type">[]): { existingId: string } | { name: string } {
  const hit = props.find((p) => MAPPABLE_TYPES.includes(p.type) && key(p.name) === key(header))?.id; // exact only: "+ New" was chosen on purpose
  if (hit) return { existingId: hit };
  const taken = new Set(props.map((p) => key(p.name)));
  const base = header.trim() || "Column";
  if (!taken.has(key(base))) return { name: base };
  let n = 2;
  while (taken.has(key(`${base} ${n}`))) n++;
  return { name: `${base} ${n}` };
}

/** Lowercased name → id; the first one wins when two share a name. */
export function nameIndex(items: { id: string; names: (string | null | undefined)[] }[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const it of items) for (const n of it.names) if (n && key(n) && !out.has(key(n))) out.set(key(n), it.id);
  return out;
}

/** Matches a comma-separated cell against `index`; `unmatched` counts the parts nothing matched. */
export function matchCell(raw: string, index: Map<string, string>): { ids: string[]; unmatched: number } {
  const ids: string[] = [];
  let unmatched = 0;
  for (const part of raw.split(",")) {
    if (!key(part)) continue;
    const id = index.get(key(part));
    if (id) {
      if (!ids.includes(id)) ids.push(id);
    } else unmatched++;
  }
  return { ids, unmatched };
}
