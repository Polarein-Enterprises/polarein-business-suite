/*
 * CSV for table export (workspace-plan §2.4): RFC 4180 quoting, CRLF line ends, UTF-8 BOM so Excel reads
 * Indian text (₹, Devanagari) correctly. Cells that start like a formula (= + - @, tab, CR) get a leading
 * apostrophe so a spreadsheet shows them as text instead of running them (CSV injection).
 */
export const BOM = "\uFEFF";

export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? "" : typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : JSON.stringify(v);
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const toCsv = (rows: unknown[][]) => BOM + rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
