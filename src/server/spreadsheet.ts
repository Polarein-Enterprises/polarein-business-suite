/*
 * 7.2.12 & 7.2.20 Spreadsheet parsing (.csv, .tsv, .xlsx), .xlsx export, type inference, value coercion and
 * duplicate detection and merge planning. exceljs 4.4.0 (MIT) reads and writes .xlsx; old .xls isn't read.
 * Server side only: the wizard imports its constants from src/lib/import-types.ts, so exceljs stays out of the
 * browser bundle. No "server-only" import so the node:test can load it (as src/server/heic.ts).
 * package.json overrides exceljs>unzipper to 0.12.5 (zip-slip fix in 0.10.x). That breaks exceljs's streaming
 * WorkbookReader (checked); load() (JSZip) and writeBuffer() (archiver) don't use unzipper. Don't use the stream reader.
 */
import { refusalDigest } from "../lib/refusal";
import ExcelJS from "exceljs";
import { cleanValue, nextColor, textOf } from "@/lib/db-props";
import { cleanFormUrl } from "@/lib/forms";
import { parseDateText } from "@/lib/grid-clipboard";
import { MAX_IMPORT_BYTES, MAX_IMPORT_COLUMNS, MAX_IMPORT_ROWS, MAX_IMPORT_SHEETS, type DateOrder, type DuplicateMatch, type FieldChange, type MergeMode } from "@/lib/import-types";
import { parseDuration, parseNumber } from "@/lib/number-format";
import { ACTOR_TYPES, isMore } from "@/lib/props/more";
import { REGISTRY } from "@/lib/props/registry";
import type { Prop, PropOption, PropType, Row } from "@/lib/props/types";
import { makeZip, readZip } from "@/lib/zip";
import { PARSE_LIMITS, parseInWorker, ParseBusy, ParseStopped, type Who } from "./parse-worker";

/** A file the importer refuses or can't read; its message is shown to the person. */
const UNREADABLE_XLSX = "Couldn't read this .xlsx file. Save it again from Excel or export it as CSV.";

export class SpreadsheetError extends Error {
  readonly digest = refusalDigest(this.message); // see lib/refusal.ts
}
/** Not the file's fault: no place to read it in right now. */
export class SpreadsheetBusy extends SpreadsheetError {}

/** .xlsx unzip limits, checked on the zip's directory before exceljs unpacks anything. */
export const XLSX_LIMITS = { maxEntries: 1000, maxTotal: 50 * 1024 * 1024, maxRatio: 100 };

export type ParsedSheet = {
  name: string;
  headers: string[];
  rows: Record<string, string>[];
  /** The line of the file each row starts on, for the list of skipped rows. */
  lines?: number[];
};

function matrixToSheet(name: string, matrix: string[][], lines: number[], header: boolean): ParsedSheet | null {
  const kept = matrix.map((_, n) => n).filter((n) => matrix[n].some((c) => c !== ""));
  matrix = kept.map((n) => matrix[n]);
  lines = kept.map((n) => lines[n]);
  if (!matrix.length) return null;
  const width = matrix.reduce((n, r) => Math.max(n, r.length), 0);
  const rawHeaders = header ? matrix[0].map((h, i) => String(h ?? "").trim() || `Column ${i + 1}`) : Array.from({ length: width }, (_, i) => `Column ${i + 1}`);
  if (rawHeaders.length > MAX_IMPORT_COLUMNS) throw new SpreadsheetError(`"${name}" has more than ${MAX_IMPORT_COLUMNS} columns.`);
  const first = header ? 1 : 0;
  if (matrix.length - first > MAX_IMPORT_ROWS) throw new SpreadsheetError(`"${name}" has more than ${MAX_IMPORT_ROWS.toLocaleString("en-US")} rows. Split the file and import the parts.`);
  // Deduplicate header names within the sheet: cut to 100 first, then number until the name is free.
  const used = new Set<string>();
  const headers = rawHeaders.map((h) => {
    let name = h.slice(0, 100);
    for (let n = 2; used.has(name); n++) name = `${h.slice(0, 100 - ` (${n})`.length)} (${n})`;
    used.add(name);
    return name;
  });
  // fromEntries defines own keys, so a "__proto__" header stays a plain column instead of hitting the prototype.
  const rows = matrix.slice(first).map((r) => Object.fromEntries(headers.map((h, idx) => [h, String(r[idx] ?? "").trim()])));
  return { name: name.slice(0, 100) || "Sheet 1", headers, rows, lines: lines.slice(first) };
}

/** Parses `.csv`, `.tsv` or `.xlsx` bytes into normalized sheets. Throws SpreadsheetError for files it won't read. */
export async function parseSpreadsheetBuffer(fileName: string, buffer: Uint8Array, { header = true, who }: { header?: boolean; who?: Who } = {}): Promise<ParsedSheet[]> {
  if (buffer.byteLength > MAX_IMPORT_BYTES) throw new SpreadsheetError(`Files up to ${MAX_IMPORT_BYTES / 1024 / 1024} MB can be imported.`);
  const lower = fileName.toLowerCase();
  const limits = { maxRows: MAX_IMPORT_ROWS, maxColumns: MAX_IMPORT_COLUMNS };
  if (lower.endsWith(".csv") || lower.endsWith(".tsv")) {
    // Read in the parsing process, which stops at the limits: a small file of millions of short lines takes gigabytes to split.
    const { matrix, lines } = await inWorker<{ matrix: string[][]; lines: number[] }>({ kind: "csv", bytes: buffer, tsv: lower.endsWith(".tsv"), ...limits }, "Couldn't read this file. Save it again as CSV and try again.", who);
    const sheet = matrixToSheet(fileName.replace(/\.[^.]+$/, ""), matrix, lines, header);
    return sheet ? [sheet] : [];
  }
  const ole = buffer[0] === 0xd0 && buffer[1] === 0xcf && buffer[2] === 0x11 && buffer[3] === 0xe0;
  if (lower.endsWith(".xls") || ole) throw new SpreadsheetError("Old .xls files can't be imported. Save as .xlsx or CSV and try again.");
  if (!lower.endsWith(".xlsx")) throw new SpreadsheetError("Import a .csv or .xlsx file.");

  let checked: Uint8Array;
  try {
    // exceljs gets an archive rebuilt from the measured entries only, never the upload itself.
    checked = makeZip(readZip(buffer, XLSX_LIMITS), { store: true }); // sizes, entry count and ratio, before anything else unpacks it
  } catch (e) {
    // A damaged file can also break the reader itself (a RangeError): that text is not for people.
    throw new SpreadsheetError(e instanceof Error && Object.getPrototypeOf(e) === Error.prototype && !("code" in e) ? e.message.replace(".zip", ".xlsx") : UNREADABLE_XLSX);
  }
  // exceljs expands ranges cell by cell, so a tiny file can ask for billions: it runs in a worker with memory and time limits.
  const book = await inWorker<{ name: string; matrix: string[][]; lines: number[] }[]>({ kind: "xlsx", bytes: checked, maxSheets: MAX_IMPORT_SHEETS, ...limits }, UNREADABLE_XLSX, who);
  return book.map((ws) => matrixToSheet(ws.name, ws.matrix, ws.lines, header)).filter((x): x is ParsedSheet => Boolean(x));
}

/** The parsing process's answer; its "busy" and "stopped" become sentences for the person. */
async function inWorker<T>(task: Parameters<typeof parseInWorker>[0], unreadable: string, who?: Who): Promise<T> {
  try {
    return await parseInWorker<T>(task, PARSE_LIMITS, who);
  } catch (e) {
    if (!(e instanceof ParseStopped)) throw e;
    throw e instanceof ParseBusy ? new SpreadsheetBusy(e.message) : new SpreadsheetError(unreadable);
  }
}

export type XlsxCell = string | number | boolean | Date | null | undefined;

/**
 * Builds an `.xlsx` with exceljs: numbers, booleans and dates as real cell types (dates are UTC calendar dates).
 * Strings are written as text cells, never formulas, so they need no apostrophe guard (CSV keeps its guard).
 */
export async function buildXlsxBuffer(sheetName: string, headers: string[], rows: XlsxCell[][]): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  const safeName = (sheetName.replace(/[\\/?*[\]:]/g, " ").trim() || "Export").slice(0, 31);
  const ws = wb.addWorksheet(safeName);
  const headRow = ws.addRow(headers);
  headRow.font = { bold: true };
  for (const r of rows) {
    const row = ws.addRow(r.map((cell) => cell ?? ""));
    row.eachCell((cell) => {
      if (cell.value instanceof Date) cell.numFmt = cell.value.getUTCHours() || cell.value.getUTCMinutes() ? "yyyy-mm-dd hh:mm" : "yyyy-mm-dd";
    });
  }
  ws.columns.forEach((col, i) => {
    const headerLen = (headers[i] ?? "").length;
    col.width = Math.min(48, Math.max(14, headerLen + 4));
  });
  const ab = await wb.xlsx.writeBuffer();
  return new Uint8Array(ab);
}

/** A stored date value ("2026-01-05" or "2026-01-05T10:30", not a range) as a UTC Date for an .xlsx cell. */
export function xlsxDate(v: unknown): Date | null {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/.test(v)) return null;
  const d = new Date(v.length === 10 ? `${v}T00:00:00Z` : `${v}:00Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const URL_RE = /^(https?:\/\/)?[a-z0-9.-]+\.[a-z]{2,}(\/.*)?$/i;
const DURATION_RE = /^\d{1,4}:[0-5]\d$/;
/** Plain numbers: "1,200", "45.5", "₹1,23,456", "-12", "12%", "1e+21". Not codes with leading zeros ("007"). */
const NUMBER_RE = /^[-+]?[₹$€£]?\s?(\d[\d,]*)?\.?\d+(e[-+]?\d+)?\s?%?$/i;
/** Shaped like a date even if the day doesn't exist (2026-02-30): the column is still a date, the cell gets reported. */
const DATE_SHAPE = /^\d{4}-\d{1,2}-\d{1,2}([T\s]\d{2}:\d{2}.*)?$|^\d{1,2}[/.-]\d{1,2}[/.-]\d{4}$/;
const MONTH_RE = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\b/i;
const BOOL_TRUE = new Set(["true", "yes", "y", "1", "checked"]);
const BOOL_FALSE = new Set(["false", "no", "n", "0", "unchecked"]);
/** A header that makes a 0/1 column a checkbox ("Paid?", "Is active", "Done"). */
const YES_NO_HEADER = /\?$|^(is|has|can|did|was|should)\b|\b(active|done|paid|enabled|completed|verified|approved|checked|flag|y\/n|yes\/no)\b/i;
const PIN_HEADER = /\b(pin|pincode|pin code|zip|zipcode|zip code|postal|postcode)\b/i;

const isNumber = (s: string) => NUMBER_RE.test(s) && !/^[-+]?0\d/.test(s) && parseNumber(s) !== null;
/** A phone number: 10+ digits, or a leading + and 8+. So 6-digit pincodes and short numbers aren't phones. */
function isPhone(s: string): boolean {
  if (!/^\+?[\d\s().-]{7,24}$/.test(s)) return false;
  const digits = s.replace(/\D/g, "").length;
  return digits <= 15 && digits >= (s.startsWith("+") ? 8 : 10);
}

/** A calendar date ("yyyy-mm-dd", dd/mm/yyyy by default, "5 Jan 2026"), with "THH:MM" if it has a time. No time zone shifts. */
export function parseImportDate(raw: string, order: DateOrder = "dmy"): string | null {
  const s = raw.trim();
  const m = /^(\d{4}-\d{2}-\d{2})[T\s](\d{2}):(\d{2})(:\d{2}(\.\d+)?)?Z?$/.exec(s);
  if (m) {
    const d = parseDateText(m[1]);
    return d && +m[2] < 24 && +m[3] < 60 ? `${d}T${m[2]}:${m[3]}` : null;
  }
  if (/[a-z]/i.test(s) && !(MONTH_RE.test(s) && /\b\d{4}\b/.test(s))) return null; // "Item 1" isn't a date
  return parseDateText(s, order);
}

/** Infers the best PBS property type from sample cell values and header name. */
export function inferColumnType(samples: string[], headerName: string, isFirstTitleCandidate: boolean, order: DateOrder = "dmy"): PropType {
  if (isFirstTitleCandidate && /^(name|title|task|item|project|client|person)$/i.test(headerName.trim())) {
    return "title";
  }
  const nonEmpty = samples.map((s) => s.trim()).filter(Boolean).slice(0, 100);
  if (!nonEmpty.length) return isFirstTitleCandidate ? "title" : "text";

  const all = (fn: (s: string) => boolean) => nonEmpty.every(fn);
  if (all((s) => EMAIL_RE.test(s))) return "email";
  if (all((s) => DURATION_RE.test(s))) return "duration";
  if (all((s) => BOOL_TRUE.has(s.toLowerCase()) || BOOL_FALSE.has(s.toLowerCase()))) {
    // A column of 0 and 1 is numbers unless its header asks a yes/no question.
    if (!all((s) => s === "0" || s === "1") || YES_NO_HEADER.test(headerName)) return "checkbox";
  }
  if (all((s) => parseImportDate(s, order) !== null || DATE_SHAPE.test(s)) && nonEmpty.some((s) => parseImportDate(s, order) !== null)) return "date";
  if (PIN_HEADER.test(headerName) && all((s) => /^\d{5,6}$/.test(s))) return "text";
  if (all((s) => isNumber(s) && !isPhone(s))) return "number";
  if (all(isPhone)) return "phone";
  if (all((s) => URL_RE.test(s) && !s.includes(" "))) return "url";
  if (isFirstTitleCandidate) return "title";

  const unique = new Set(nonEmpty);
  if (nonEmpty.length >= 4 && unique.size <= Math.min(12, Math.ceil(nonEmpty.length / 2)) && all((s) => s.length <= 60)) {
    return "select";
  }
  return "text";
}

/** Values a select, multi-select or status column would have to add as new options. */
export function newOptionNames(prop: Pick<Prop, "type" | "options">, raws: string[]): Set<string> {
  const known = new Set(prop.options.map((o) => o.name.toLowerCase()));
  const out = new Set<string>();
  for (const raw of raws) {
    const parts = prop.type === "multi_select" ? raw.split(",") : [raw];
    for (const part of parts) {
      const k = part.trim().toLowerCase();
      if (k && !known.has(k)) out.add(k);
    }
  }
  return out;
}

function findOrAddOption(prop: Prop, name: string): string {
  let opt = prop.options.find((o) => o.name.toLowerCase() === name.toLowerCase() || o.id === name);
  if (!opt) {
    const created: PropOption = {
      id: crypto.randomUUID().slice(0, 8),
      name: name.slice(0, 100),
      color: nextColor(prop.options),
      ...(prop.type === "status" ? { group: "todo" as const } : {}),
    };
    prop.options.push(created);
    opt = created;
  }
  return opt.id;
}

/**
 * Converts a raw CSV/Excel string into the value to store for `prop`, through the registry's clean (so an
 * unchecked box is null). Adds new options to `prop.options`. Empty → null; a value it can't read throws.
 */
export function coerceImportedCell(prop: Prop, raw: string, order: DateOrder = "dmy"): unknown {
  const s = raw.trim();
  if (!s) return null;
  let v: unknown;
  switch (prop.type) {
    case "title":
      return s.slice(0, 500);
    case "checkbox": {
      const low = s.toLowerCase();
      if (BOOL_TRUE.has(low)) v = true;
      else if (BOOL_FALSE.has(low)) v = false;
      else throw new Error("Not yes or no.");
      break;
    }
    case "number":
      v = isNumber(s) ? parseNumber(s) : null;
      if (v === null) throw new Error("Not a number.");
      break;
    case "duration":
      v = parseDuration(s);
      if (v === null) throw new Error("Not a duration (hh:mm).");
      break;
    case "date":
      v = parseImportDate(s, order);
      if (v === null) throw new Error("Not a valid date.");
      break;
    case "url":
      v = cleanFormUrl(s);
      if (v === null) throw new Error("Only http, https and mailto links.");
      break;
    case "select":
    case "status":
      v = findOrAddOption(prop, s);
      break;
    case "multi_select": {
      const ids = [...new Set(s.split(",").map((x) => x.trim()).filter(Boolean).map((part) => findOrAddOption(prop, part)))];
      v = ids.length ? ids : null;
      break;
    }
    default:
      if (isMore(prop.type)) {
        // The "more" types read themselves; people-bound and computed ones (approval, vote, SLA…) can't come from a file.
        if (ACTOR_TYPES.has(prop.type) || prop.type === "sla" || prop.type === "status_history") return null;
        v = REGISTRY[prop.type].csvIn(prop as never, s);
        if (v === null) throw new Error(`Not a valid ${REGISTRY[prop.type].label.toLowerCase()}.`);
      } else v = s;
  }
  return cleanValue(prop as never, v);
}

/** Normalizes values for duplicate detection: lowercase emails, phones as E.164 with a +, else their last 10 digits. */
export function normalizeMatchKey(type: PropType | undefined, raw: unknown): string {
  if (raw === null || raw === undefined) return "";
  const s = String(raw).trim();
  if (!s) return "";
  if (type === "email") return s.toLowerCase();
  if (type === "phone") {
    const digits = s.replace(/\D/g, "");
    if (!digits) return "";
    // +91 98450 12345 and +1 98450 12345 differ; 098450 12345 and 98450 12345 (no country code) match.
    if (s.startsWith("+")) return `+${digits}`;
    return digits.length >= 10 ? digits.slice(-10) : digits;
  }
  return s.toLowerCase().replace(/\s+/g, " "); // "Acme  Ltd" and "acme ltd" are one name
}

/** Detects duplicates between incoming rows and existing database rows on `matchPropId` (or auto-picked email/phone). */
export function detectImportDuplicates(input: {
  incoming: { rowIndex: number; title: string; cells: Record<string, unknown> }[];
  existing: Pick<Row, "id" | "title" | "props">[];
  props: Pick<Prop, "id" | "type">[];
  matchPropId: string | "auto";
}): { matchedPropId: string | null; matches: DuplicateMatch[] } {
  const { incoming, existing, props, matchPropId } = input;
  const targetProp =
    matchPropId === "auto"
      ? // Email or phone only when the file fills it; otherwise the title.
        (["email", "phone"] as const).map((t) => props.find((p) => p.type === t)).find((p) => p && incoming.some((r) => r.cells[p.id])) ?? props.find((p) => p.type === "title")
      : props.find((p) => p.id === matchPropId);
  if (!targetProp) return { matchedPropId: null, matches: [] };

  const existingByKey = new Map<string, { id: string; title: string }>();
  for (const r of existing) {
    const raw = targetProp.type === "title" ? r.title : r.props[targetProp.id];
    const key = normalizeMatchKey(targetProp.type, raw);
    if (key && !existingByKey.has(key)) existingByKey.set(key, { id: r.id, title: r.title });
  }

  const matches: DuplicateMatch[] = [];
  for (const inc of incoming) {
    const raw = targetProp.type === "title" ? inc.title : inc.cells[targetProp.id];
    const key = normalizeMatchKey(targetProp.type, raw);
    if (!key) continue;
    const hit = existingByKey.get(key);
    if (hit) {
      matches.push({
        incomingIndex: inc.rowIndex,
        existingRowId: hit.id,
        existingTitle: hit.title || "Untitled",
        matchedValue: String(raw ?? ""),
        matchedPropId: targetProp.id,
      });
    }
  }
  return { matchedPropId: targetProp.id, matches };
}

const isEmptyValue = (v: unknown) => v === null || v === undefined || v === "" || v === false || (Array.isArray(v) && !v.length);

/**
 * What merging an imported row into an existing one writes. "fill" (default) sets only fields that are empty;
 * "overwrite" replaces any field the import has a value for. `before` holds the previous values it replaces.
 */
export function planMerge(
  cur: { title: string; props: Record<string, unknown> },
  inc: { title: string; cells: Record<string, unknown> },
  mode: MergeMode,
  /** The column the rows were matched on: its existing value stays (casing and spacing of the file never rewrite it). */
  key?: { title?: boolean; propId?: string | null },
): { title: string | undefined; props: Record<string, unknown>; before: Record<string, unknown>; changed: boolean } {
  const props = { ...cur.props };
  const before: Record<string, unknown> = {};
  const title = !key?.title && inc.title && inc.title !== cur.title && (mode === "overwrite" || !cur.title) ? inc.title : undefined;
  for (const [id, v] of Object.entries(inc.cells)) {
    if (isEmptyValue(v) || id === key?.propId) continue;
    const old = cur.props[id];
    if (JSON.stringify(old) === JSON.stringify(v)) continue;
    if (mode === "fill" && !isEmptyValue(old)) continue;
    before[id] = old ?? null;
    props[id] = v;
  }
  return { title, props, before, changed: title !== undefined || Object.keys(before).length > 0 };
}

/** Every field the import would change on this row, for the wizard's preview; "fill" changes the existingEmpty ones. */
export function mergePreview(
  cur: { title: string; props: Record<string, unknown> },
  inc: { title: string; cells: Record<string, unknown> },
  props: Prop[],
  key?: { title?: boolean; propId?: string | null },
): FieldChange[] {
  const plan = planMerge(cur, inc, "overwrite", key);
  const out: FieldChange[] = [];
  const titleProp = props.find((p) => p.type === "title");
  if (plan.title !== undefined) out.push({ name: titleProp?.name ?? "Name", before: cur.title, after: plan.title, existingEmpty: !cur.title });
  for (const p of props) {
    if (!(p.id in plan.before)) continue;
    out.push({ name: p.name, before: textOf(p, cur.props[p.id]), after: textOf(p, plan.props[p.id]), existingEmpty: isEmptyValue(cur.props[p.id]) });
  }
  return out;
}
