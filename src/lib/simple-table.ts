/*
 * "Turn into database" on BlockNote's simple table: its cells as plain text, first row as column names.
 * The result is the `seed` of an inline table block (createInlineTable).
 */
type Inline = { type?: string; text?: string; content?: unknown };
type Cell = Inline[] | { type: "tableCell"; content?: Inline[] };
export type SimpleTableContent = { type?: string; rows?: { cells: Cell[] }[] };

const text = (items: unknown): string =>
  Array.isArray(items) ? items.map((i: Inline) => (typeof i.text === "string" ? i.text : text(i.content))).join("") : "";

export function tableSeed(content: SimpleTableContent): { columns: string[]; rows: string[][] } {
  const rows = (content.rows ?? []).map((r) => r.cells.map((c) => text(Array.isArray(c) ? c : c.content).trim()));
  const [columns = [""], ...rest] = rows;
  return { columns: columns.length ? columns : [""], rows: rest };
}

export type SeedType = "text" | "number" | "date" | "checkbox" | "email" | "url" | "select";

const NUM = /^[-+]?(\d{1,3}(,\d{3})+|\d+)(\.\d+)?$/;
const DATE = /^\d{4}-\d{1,2}-\d{1,2}$|^\d{1,2}[/.-]\d{1,2}[/.-]\d{4}$|^\d{1,2} (jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? \d{4}$/i;
const BOOL = /^(true|false|yes|no)$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const URL_ = /^https?:\/\/[^\s/$.?#][^\s]*$/i;

/**
 * A column's type from its cell values (blanks ignored): all numbers, dates, true/false/yes/no, emails or http(s) links
 * give Number, Date, Checkbox, Email or URL; a few values repeated across four or more cells give Select; else Text.
 * Numbers with a leading zero ("007", phone-like codes) stay Text.
 */
export function inferSeedType(values: string[]): SeedType {
  const v = values.map((x) => x.trim()).filter(Boolean);
  if (!v.length) return "text";
  const all = (re: RegExp) => v.every((x) => re.test(x));
  if (all(BOOL)) return "checkbox";
  if (all(NUM) && !v.some((x) => /^[-+]?0\d/.test(x))) return "number";
  if (all(DATE)) return "date";
  if (all(EMAIL)) return "email";
  if (all(URL_)) return "url";
  const distinct = new Set(v.map((x) => x.toLowerCase()));
  if (v.length >= 4 && distinct.size <= Math.min(10, Math.ceil(v.length / 2)) && v.every((x) => x.length <= 60)) return "select";
  return "text";
}

/** One type per column of a seed; the first column is the title, so it stays Text. */
export const seedTypes = (seed: { columns: string[]; rows: string[][] }): SeedType[] =>
  seed.columns.map((_, i) => (i === 0 ? "text" : inferSeedType(seed.rows.map((r) => r[i] ?? ""))));
