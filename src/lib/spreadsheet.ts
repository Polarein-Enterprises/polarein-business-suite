/*
 * 7.2.12 & 7.2.20 Spreadsheet parsing (.csv, .xlsx, .xls), .xlsx export (exceljs MIT), type inference,
 * value coercion and duplicate detection (email, phone or chosen field with merge/skip/keep).
 * Parser uses SheetJS CE 0.18.5 (Apache-2.0) and exceljs 4.4.0 (MIT).
 */
import ExcelJS from "exceljs";
import * as XLSX from "xlsx";
import { cleanValue, nextColor } from "./db-props";
import { parseDuration, parseNumber } from "./number-format";
import type { Prop, PropOption, PropType, Row } from "./props/types";

export const MAX_IMPORT_BYTES = 10 * 1024 * 1024;
export const MAX_IMPORT_SHEETS = 20;
export const MAX_IMPORT_ROWS = 5000;

export type ParsedSheet = {
  name: string;
  headers: string[];
  rows: Record<string, string>[];
};

/** RFC-4180 CSV parser (handles BOM, quoted commas/newlines and escaped quotes). */
export function parseCsvText(rawText: string): string[][] {
  const text = rawText.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let i = 0;
  let inQuotes = false;

  while (i < text.length) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
        } else {
          inQuotes = false;
          i++;
        }
      } else {
        field += ch;
        i++;
      }
    } else if (ch === '"') {
      inQuotes = true;
      i++;
    } else if (ch === ",") {
      row.push(field);
      field = "";
      i++;
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      i++;
    } else {
      field += ch;
      i++;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((cell) => cell.trim() !== ""));
}

function matrixToSheet(name: string, matrix: string[][]): ParsedSheet | null {
  if (!matrix.length) return null;
  const rawHeaders = matrix[0].map((h, i) => String(h ?? "").trim() || `Column ${i + 1}`);
  // Deduplicate header names within the sheet
  const seen = new Map<string, number>();
  const headers = rawHeaders.map((h) => {
    const count = (seen.get(h) ?? 0) + 1;
    seen.set(h, count);
    return count === 1 ? h : `${h} (${count})`;
  });
  const rows = matrix.slice(1, MAX_IMPORT_ROWS + 1).map((r) => {
    const obj: Record<string, string> = {};
    headers.forEach((h, idx) => {
      obj[h] = String(r[idx] ?? "").trim();
    });
    return obj;
  });
  return { name: name.slice(0, 100) || "Sheet 1", headers, rows };
}

/** Parses `.csv`, `.xlsx`, or `.xls` bytes into normalized sheets. */
export function parseSpreadsheetBuffer(fileName: string, buffer: Uint8Array): ParsedSheet[] {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".csv") || lower.endsWith(".tsv")) {
    const raw = new TextDecoder("utf-8").decode(buffer);
    const matrix = lower.endsWith(".tsv")
      ? raw
          .replace(/^\uFEFF/, "")
          .split(/\r?\n/)
          .filter((l) => l.trim() !== "")
          .map((l) => l.split("\t"))
      : parseCsvText(raw);
    const sheet = matrixToSheet(fileName.replace(/\.[^.]+$/, ""), matrix);
    return sheet ? [sheet] : [];
  }

  const wb = XLSX.read(buffer, {
    type: "array",
    raw: false,
    dateNF: "yyyy-mm-dd",
    cellFormula: false,
    sheetRows: MAX_IMPORT_ROWS + 1,
  });

  const sheets: ParsedSheet[] = [];
  for (const sheetName of wb.SheetNames.slice(0, MAX_IMPORT_SHEETS)) {
    const ws = wb.Sheets[sheetName];
    if (!ws) continue;
    const matrix = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: "", raw: false }) as string[][];
    const parsed = matrixToSheet(sheetName, matrix.map((r) => r.map((c) => String(c ?? ""))));
    if (parsed) sheets.push(parsed);
  }
  return sheets;
}

/** Builds an `.xlsx` buffer using exceljs (MIT) with styled headers and safe scalar values. */
export async function buildXlsxBuffer(sheetName: string, headers: string[], rows: unknown[][]): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  const safeName = (sheetName.replace(/[\\/?*[\]:]/g, " ").trim() || "Export").slice(0, 31);
  const ws = wb.addWorksheet(safeName);
  const headRow = ws.addRow(headers);
  headRow.font = { bold: true };
  for (const r of rows) {
    ws.addRow(
      r.map((cell) => {
        if (typeof cell === "string" && /^[=+\-@\t\r]/.test(cell)) return `'${cell}`;
        return cell ?? "";
      }),
    );
  }
  ws.columns.forEach((col, i) => {
    const headerLen = (headers[i] ?? "").length;
    col.width = Math.min(48, Math.max(14, headerLen + 4));
  });
  const ab = await wb.xlsx.writeBuffer();
  return new Uint8Array(ab);
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^[+\d][\d\s().-]{5,24}$/;
const URL_RE = /^(https?:\/\/)?[a-z0-9.-]+\.[a-z]{2,}(\/.*)?$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}(?:[T\s]\d{2}:\d{2})?$/;
const DURATION_RE = /^\d{1,4}:[0-5]\d$/;
const BOOL_TRUE = new Set(["true", "yes", "y", "1", "checked"]);
const BOOL_FALSE = new Set(["false", "no", "n", "0", "unchecked"]);

export const IMPORTABLE_TYPES: PropType[] = [
  "title",
  "text",
  "number",
  "duration",
  "select",
  "multi_select",
  "status",
  "date",
  "checkbox",
  "url",
  "email",
  "phone",
];

/** Infers the best PBS property type from sample cell values and header name. */
export function inferColumnType(samples: string[], headerName: string, isFirstTitleCandidate: boolean): PropType {
  if (isFirstTitleCandidate && /^(name|title|task|item|project|client|person)$/i.test(headerName.trim())) {
    return "title";
  }
  const nonEmpty = samples.map((s) => s.trim()).filter(Boolean).slice(0, 100);
  if (!nonEmpty.length) return isFirstTitleCandidate ? "title" : "text";

  if (nonEmpty.every((s) => EMAIL_RE.test(s))) return "email";
  if (nonEmpty.every((s) => DURATION_RE.test(s))) return "duration";
  if (nonEmpty.every((s) => BOOL_TRUE.has(s.toLowerCase()) || BOOL_FALSE.has(s.toLowerCase()))) return "checkbox";
  if (nonEmpty.every((s) => DATE_RE.test(s) || (!Number.isNaN(Date.parse(s)) && /[/-]/.test(s)))) return "date";
  if (nonEmpty.every((s) => parseNumber(s) !== null && !PHONE_RE.test(s))) return "number";
  if (nonEmpty.every((s) => PHONE_RE.test(s))) return "phone";
  if (nonEmpty.every((s) => URL_RE.test(s) && !s.includes(" "))) return "url";
  if (isFirstTitleCandidate) return "title";

  const unique = new Set(nonEmpty);
  if (nonEmpty.length >= 4 && unique.size <= Math.min(12, Math.ceil(nonEmpty.length / 2))) {
    return "select";
  }
  return "text";
}

function normalizeDateString(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const ts = Date.parse(s);
  if (Number.isNaN(ts)) return null;
  return new Date(ts).toISOString().slice(0, 10);
}

/** Converts a raw CSV/Excel string into a clean cell value matching `prop.type`, mutating `prop.options` when new choices appear. */
export function coerceImportedCell(prop: Prop, raw: string): unknown {
  const s = raw.trim();
  if (!s) return null;
  switch (prop.type) {
    case "title":
      return s;
    case "checkbox": {
      const low = s.toLowerCase();
      if (BOOL_TRUE.has(low)) return true;
      if (BOOL_FALSE.has(low)) return false;
      return null;
    }
    case "number": {
      const n = parseNumber(s);
      return n === null ? null : n;
    }
    case "duration": {
      return parseDuration(s);
    }
    case "date": {
      const iso = normalizeDateString(s);
      if (!iso) return null;
      return cleanValue(prop as never, iso);
    }
    case "select":
    case "status": {
      let opt = prop.options.find((o) => o.name.toLowerCase() === s.toLowerCase() || o.id === s);
      if (!opt) {
        const created: PropOption = {
          id: crypto.randomUUID().slice(0, 8),
          name: s.slice(0, 100),
          color: nextColor(prop.options),
          ...(prop.type === "status" ? { group: "todo" as const } : {}),
        };
        prop.options.push(created);
        opt = created;
      }
      return opt.id;
    }
    case "multi_select": {
      const parts = s.split(",").map((x) => x.trim()).filter(Boolean);
      const ids: string[] = [];
      for (const part of parts) {
        let opt = prop.options.find((o) => o.name.toLowerCase() === part.toLowerCase() || o.id === part);
        if (!opt) {
          const created: PropOption = {
            id: crypto.randomUUID().slice(0, 8),
            name: part.slice(0, 100),
            color: nextColor(prop.options),
          };
          prop.options.push(created);
          opt = created;
        }
        if (!ids.includes(opt.id)) ids.push(opt.id);
      }
      return ids.length ? ids : null;
    }
    default: {
      try {
        return cleanValue(prop as never, s);
      } catch {
        return null;
      }
    }
  }
}

export type DuplicateResolution = "skip" | "merge" | "keep";

export type DuplicateMatch = {
  incomingIndex: number;
  existingRowId: string;
  existingTitle: string;
  matchedValue: string;
  matchedPropId: string;
};

/** Normalizes values for duplicate detection (lowercase emails, canonical phone digits, trimmed text). */
export function normalizeMatchKey(type: PropType | undefined, raw: unknown): string {
  if (raw === null || raw === undefined) return "";
  const s = String(raw).trim();
  if (!s) return "";
  if (type === "email") return s.toLowerCase();
  if (type === "phone") {
    const digits = s.replace(/\D/g, "");
    // Compare last 10 digits when long enough to catch country-code variations like +91 vs local.
    return digits.length >= 10 ? digits.slice(-10) : digits;
  }
  return s.toLowerCase();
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
      ? props.find((p) => p.type === "email") ?? props.find((p) => p.type === "phone") ?? props.find((p) => p.type === "title")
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
