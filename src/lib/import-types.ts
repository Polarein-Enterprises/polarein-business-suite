/*
 * 7.2.12 & 7.2.20 Spreadsheet import: the constants and shapes the wizard (client) and the import route share.
 * Kept apart from src/server/spreadsheet.ts so exceljs never reaches the browser bundle.
 */
import type { PropType } from "./props/types";

export const MAX_IMPORT_BYTES = 10 * 1024 * 1024;
export const MAX_IMPORT_SHEETS = 20;
export const MAX_IMPORT_ROWS = 50_000;
export const MAX_IMPORT_COLUMNS = 100;
/** New select / multi-select / status options one import may add to a column; past this a new column becomes text. */
export const MAX_NEW_OPTIONS = 200;

/** Column types an import creates or fills with plain values. Existing Person and Relation columns fill by matching (import-mapping.ts). */
export const IMPORTABLE_TYPES: PropType[] = ["title", "text", "number", "duration", "select", "multi_select", "status", "date", "checkbox", "url", "email", "phone"];

/** How 01/02/2026 reads: 1 Feb (dmy, en-IN, the default) or 2 Jan (mdy). */
export type DateOrder = "dmy" | "mdy";
export type DuplicateResolution = "skip" | "merge" | "keep";
/** fill: a merge only fills empty fields (default); overwrite: imported values replace existing ones. */
export type MergeMode = "fill" | "overwrite";

/** One field a merge would change; existingEmpty says whether "fill" changes it too. */
export type FieldChange = { name: string; before: string; after: string; existingEmpty: boolean };

export type DuplicateMatch = {
  incomingIndex: number;
  existingRowId: string;
  existingTitle: string;
  matchedValue: string;
  matchedPropId: string;
  changes?: FieldChange[];
};

/** A cell the import couldn't read; it's left empty. row is the spreadsheet row (header = row 1). */
export type CellError = { sheet: string; row: number; column: string; value: string; error: string };

/** Person / Relation values nothing matched, per source column; they're left out of the cell. */
export type UnmatchedCells = { column: string; count: number }[];

export type SheetPreview = {
  name: string;
  headers: string[];
  columns: { header: string; type: PropType; samples: string[] }[];
  rowCount: number;
};

/** A line of the file that didn't become (or change) a row, with why. `values` are the file's own, by header. */
export type SkippedRow = { sheet: string; line: number; reason: string; values: Record<string, string> };
