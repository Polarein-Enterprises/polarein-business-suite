/*
 * Table grid clipboard (workspace-plan §4.7, package 3D): TSV in and out, the way Excel, Numbers and Google
 * Sheets put cells on the clipboard, and coercion of pasted text through the property registry (csvIn, then
 * the trust-boundary clean). Pure: the table view and the test share it; the server cleans again on write.
 */
import { REGISTRY, cleanValue, type AnyProp } from "./props/registry";

/** TSV text to rows of cells. Quoted cells may hold tabs, line breaks and "" for a quote; CRLF, CR and LF all end a row. */
export function parseTSV(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let i = 0;
  const s = text.replace(/\r\n?/g, "\n");
  // A cell is quoted only when it starts with a quote (Excel's rule); a stray quote mid-cell is kept as is.
  let quoted = false;
  let atStart = true;
  while (i < s.length) {
    const c = s[i];
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') (cell += '"'), (i += 2);
      else if (c === '"') (quoted = false), i++;
      else (cell += c), i++;
      continue;
    }
    if (c === '"' && atStart) {
      quoted = true;
      atStart = false;
      i++;
    } else if (c === "\t") {
      row.push(cell);
      cell = "";
      atStart = true;
      i++;
    } else if (c === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      atStart = true;
      i++;
    } else {
      cell += c;
      atStart = false;
      i++;
    }
  }
  if (cell !== "" || row.length || !atStart) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

/** Rows of cells to TSV; cells with a tab, line break or quote are quoted. */
export function toTSV(rows: string[][]): string {
  return rows.map((r) => r.map((c) => (/[\t\n\r"]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join("\t")).join("\n");
}

const pad = (n: number) => String(n).padStart(2, "0");
/**
 * A typed date: "2026-12-14", "14/12/2026", "14-12-2026", "14.12.2026" or "14 Dec 2026" (day first, en-IN;
 * `order` "mdy" reads 12/14/2026). A calendar date, no time zone. Null if it isn't one.
 */
export function parseDateText(s: string, order: "dmy" | "mdy" = "dmy"): string | null {
  const t = s.trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t);
  let y: number, mo: number, d: number;
  if (m) [y, mo, d] = [+m[1], +m[2], +m[3]];
  else if ((m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(t))) [d, mo, y] = order === "mdy" ? [+m[2], +m[1], +m[3]] : [+m[1], +m[2], +m[3]];
  else {
    const p = Date.parse(`${t} UTC`);
    if (!/[a-z]/i.test(t) || Number.isNaN(p)) return null;
    return new Date(p).toISOString().slice(0, 10);
  }
  const out = `${y}-${pad(mo)}-${pad(d)}`;
  const dt = new Date(`${out}T00:00:00Z`); // month 13 is an Invalid Date, 30 Feb rolls into March
  return !Number.isNaN(dt.getTime()) && dt.toISOString().startsWith(out) ? out : null;
}

export type Coerced = { ok: true; value: unknown } | { ok: false; error: string };
export type ClipCtx = { people?: { id: string; name: string }[] };

/**
 * Pasted text to the value a cell stores: empty clears, otherwise the registry's csvIn reads it and clean
 * checks it. People match by name; dates also take day-first forms. Never throws.
 */
export function coerce(prop: AnyProp, text: string, ctx: ClipCtx = {}): Coerced {
  const t = text.trim();
  if (!t) return { ok: true, value: null };
  const def = REGISTRY[prop.type];
  if (!def?.editable || prop.type === "title") return { ok: false, error: `${prop.name} is filled in automatically.` };
  let v: unknown;
  if (prop.type === "person") {
    const ids = t.split(",").map((n) => ctx.people?.find((p) => p.name.toLowerCase() === n.trim().toLowerCase())?.id);
    v = ids.every(Boolean) ? ids : null;
  } else if (prop.type === "date") v = def.csvIn(prop, t) ?? parseDateText(t);
  else v = def.csvIn(prop, t);
  if (v === null || v === undefined) return { ok: false, error: `"${t.slice(0, 40)}" isn't a valid ${def.label.toLowerCase()} for ${prop.name}.` };
  try {
    return { ok: true, value: cleanValue(prop, v) };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

const KIND: Record<string, string> = { string: "text", number: "a number", boolean: "yes or no", array: "a list", object: "a set of fields", date: "a date" };
/** A server error in words a person can act on: zod's bare "Invalid input…" messages say what was expected instead. */
export function explainError(msg: string): string {
  const m = /^Invalid input: expected (\w+), received (\w+)/.exec(msg);
  if (m) return m[2] === "undefined" || m[2] === "null" ? "a value is missing." : `expected ${KIND[m[1]] ?? m[1]}, got ${KIND[m[2]] ?? m[2]}.`;
  if (msg === "Invalid UUID") return "that row or column no longer exists. Reload and try again.";
  if (/^Invalid input\.?$/.test(msg)) return "that value isn't allowed here.";
  return msg;
}

export type CellWrite = { rowId: string; propId: string; value: unknown };
export type TitleWrite = { rowId: string; title: string };
export type Rejected = { rowId: string; propId: string; text: string; error: string };
/** A relation cell's pasted row titles; the server matches them (pasteRelationLinks) against rows the user can view. */
export type LinkWrite = { rowId: string; propId: string; text: string };

const norm = (s: string) => s.trim().toLowerCase();
/** The titles a pasted relation cell may name: the whole text (a title with a comma), then each comma-separated part. */
export const titleKeys = (text: string) => [...new Set([norm(text), ...text.split(",").map(norm)].filter(Boolean))];

/**
 * Pasted relation text to row ids, the way the grid copies it ("Acme, Globex"): titles match trimmed and
 * case-insensitively, the whole text first, else each comma-separated part. Empty text unlinks. On a duplicate
 * title the first row wins. `missing` is the first title with no row.
 */
export function matchTitles(text: string, rows: { id: string; title: string }[]): { ids: string[] } | { missing: string } {
  const by = new Map<string, string>();
  for (const r of rows) if (!by.has(norm(r.title))) by.set(norm(r.title), r.id);
  if (!norm(text)) return { ids: [] };
  const whole = by.get(norm(text));
  if (whole) return { ids: [whole] };
  const parts = text.split(",").map((s) => s.trim()).filter(Boolean);
  const missing = parts.find((p) => !by.has(norm(p)));
  return missing !== undefined ? { missing } : { ids: [...new Set(parts.map((p) => by.get(norm(p))!))] };
}

/**
 * Lays a pasted block over the grid from the top-left of the selection. A single pasted cell fills the whole
 * selection (as in Excel). Cells past the last row or column are dropped; each cell is coerced on its own and
 * the ones that don't fit are reported, not written. Relation cells go to `links` as text (see matchTitles).
 */
export function planPaste(
  block: string[][],
  at: { row: number; col: number },
  rowIds: string[],
  cols: AnyProp[],
  ctx: ClipCtx = {},
  selection?: { rows: number; cols: number },
): { cells: CellWrite[]; titles: TitleWrite[]; links: LinkWrite[]; rejected: Rejected[] } {
  const out = { cells: [] as CellWrite[], titles: [] as TitleWrite[], links: [] as LinkWrite[], rejected: [] as Rejected[] };
  const one = block.length === 1 && block[0].length === 1;
  const h = one && selection ? selection.rows : block.length;
  const w = one && selection ? selection.cols : Math.max(0, ...block.map((r) => r.length));
  for (let r = 0; r < h; r++) {
    const rowId = rowIds[at.row + r];
    if (!rowId) break;
    for (let c = 0; c < w; c++) {
      const prop = cols[at.col + c];
      if (!prop) break;
      const text = one ? block[0][0] : (block[r]?.[c] ?? "");
      if (prop.type === "title") {
        out.titles.push({ rowId, title: text.trim().slice(0, 500) });
        continue;
      }
      if (prop.type === "relation") {
        out.links.push({ rowId, propId: prop.id, text: text.trim() });
        continue;
      }
      const v = coerce(prop, text, ctx);
      if (v.ok) out.cells.push({ rowId, propId: prop.id, value: v.value });
      else out.rejected.push({ rowId, propId: prop.id, text, error: v.error });
    }
  }
  return out;
}
