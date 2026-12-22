import assert from "node:assert/strict";
import { test } from "node:test";
import ExcelJS from "exceljs";
import type { Prop, Row } from "@/lib/props/types";
import { makeZip, readZip } from "@/lib/zip";
import {
  buildXlsxBuffer,
  coerceImportedCell,
  detectImportDuplicates,
  inferColumnType,
  mergePreview,
  newOptionNames,
  normalizeMatchKey,
  parseImportDate,
  parseSpreadsheetBuffer,
  planMerge,
  xlsxDate,
  XLSX_LIMITS,
} from "./spreadsheet";

const mk = (part: Pick<Prop, "id" | "name" | "type"> & Partial<Prop>): Prop => ({ options: [], config: {}, description: null, ...part });

test("PBS-7.2.12 CSV parsing handles BOM, quotes, commas and newlines", async () => {
  const [sheet] = await parseSpreadsheetBuffer("a.csv", new TextEncoder().encode('\uFEFFName,Email,Notes\n"Jane, Doe",jane@example.com,"Line 1\nLine 2"\nBob,bob@example.com,Plain'));
  assert.equal(sheet.rows.length, 2);
  assert.deepEqual(Object.values(sheet.rows[0]), ["Jane, Doe", "jane@example.com", "Line 1\nLine 2"]);
});

test("PBS-7.2.12 .xlsx round-trip keeps numbers, dates and booleans typed; strings aren't apostrophe-prefixed", async () => {
  const buf = await buildXlsxBuffer("Clients", ["Name", "Hours", "Due", "Paid"], [
    ["Acme Corp", 12.5, xlsxDate("2026-01-05"), true],
    ["=SUM(A1)", 5, xlsxDate("2026-12-31T10:30"), false],
  ]);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(buf) as never);
  const ws = wb.worksheets[0];
  assert.equal(typeof ws.getCell("B2").value, "number");
  assert.ok(ws.getCell("C2").value instanceof Date);
  assert.equal(ws.getCell("D2").value, true);
  assert.equal(ws.getCell("A3").value, "=SUM(A1)"); // a text cell, not a formula
  assert.equal(ws.getCell("A3").type, ExcelJS.ValueType.String);

  const [sheet] = await parseSpreadsheetBuffer("clients.xlsx", buf);
  assert.equal(sheet.name, "Clients");
  assert.deepEqual(sheet.headers, ["Name", "Hours", "Due", "Paid"]);
  assert.deepEqual(sheet.rows[0], { Name: "Acme Corp", Hours: "12.5", Due: "2026-01-05", Paid: "true" });
  assert.equal(sheet.rows[1].Due, "2026-12-31T10:30");
  assert.equal(sheet.rows[1].Name, "=SUM(A1)");
});

test("H1 .xls is refused; zip bombs (size, entries, ratio, lying directory) are refused before exceljs", async () => {
  await assert.rejects(parseSpreadsheetBuffer("old.xls", new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0, 0])), /Save as .xlsx or CSV/);
  const zeros = new Uint8Array(2 * 1024 * 1024); // compresses ~1000:1
  await assert.rejects(parseSpreadsheetBuffer("bomb.xlsx", makeZip([{ name: "xl/a.xml", data: zeros }])), /unpacks to far more/);
  assert.throws(() => readZip(makeZip(Array.from({ length: 5 }, (_, i) => ({ name: `f${i}`, data: new Uint8Array([i]) }))), { maxEntries: 4 }), /too many files/);
  assert.throws(() => readZip(makeZip([{ name: "big", data: new Uint8Array(2000).fill(7) }]), { maxTotal: 1000 }), /too large/);
  // A directory that understates the size: inflating stops at the declared size.
  const z = Buffer.from(makeZip([{ name: "x", data: new Uint8Array(5000).fill(1) }]));
  const cd = z.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  z.writeUInt32LE(10, cd + 24);
  assert.throws(() => readZip(z));
  assert.equal(XLSX_LIMITS.maxRatio, 100);
});

test("type inference for Indian data: dd/mm dates, calendar dates, pincodes, 0/1, phones", () => {
  assert.equal(inferColumnType(["13/01/2026", "01/02/2026"], "Joined", false), "date");
  assert.equal(parseImportDate("01/02/2026"), "2026-02-01"); // dd/mm by default (en-IN)
  assert.equal(parseImportDate("01/02/2026", "mdy"), "2026-01-02");
  assert.equal(parseImportDate("13/01/2026", "mdy"), null);
  assert.equal(parseImportDate("5 Jan 2026"), "2026-01-05"); // no time zone shift
  assert.equal(parseImportDate("2026-02-30"), null);
  assert.equal(inferColumnType(["05/01/2026", "30/02/2026"], "Joined", false), "date"); // the bad day is reported per cell
  assert.equal(inferColumnType(["01/13/2026", "01/14/2026"], "Joined", false, "mdy"), "date");
  assert.equal(parseImportDate("Item 1"), null);
  assert.equal(inferColumnType(["560001", "110011"], "Pincode", false), "text");
  assert.notEqual(inferColumnType(["560001", "110011"], "Amount", false), "phone");
  assert.equal(inferColumnType(["98450 12345", "+91 98450 12345"], "Mobile", false), "phone");
  assert.equal(inferColumnType(["0", "1", "1"], "Count", false), "number");
  assert.equal(inferColumnType(["0", "1", "1"], "Paid?", false), "checkbox");
  assert.equal(inferColumnType(["yes", "no"], "Status", false), "checkbox");
  assert.equal(inferColumnType(["a@b.co", "c@d.co"], "Contact", false), "email");
  assert.equal(inferColumnType(["01:30", "02:45"], "Time", false), "duration");
  assert.equal(inferColumnType(["1,200", "45.5"], "Budget", false), "number");
  assert.equal(inferColumnType(["007", "012"], "Code", false), "text");
});

test("coercion: invalid cells throw per cell, unchecked boxes are null, URLs only http/https/mailto, options capped", () => {
  const date = mk({ id: "d", name: "Due", type: "date" });
  assert.throws(() => coerceImportedCell(date, "2026-02-30"), /valid date/);
  assert.equal(coerceImportedCell(date, "13/01/2026"), "2026-01-13");
  const box = mk({ id: "c", name: "Done", type: "checkbox" });
  assert.equal(coerceImportedCell(box, "no"), null);
  assert.equal(coerceImportedCell(box, "yes"), true);
  const url = mk({ id: "u", name: "Site", type: "url" });
  assert.throws(() => coerceImportedCell(url, "javascript:alert(1)"));
  assert.equal(coerceImportedCell(url, "https://acme.test"), "https://acme.test");
  const num = mk({ id: "n", name: "N", type: "number" });
  assert.throws(() => coerceImportedCell(num, "A-12"), /number/);

  const sel = mk({ id: "s1", name: "Stage", type: "select" });
  assert.equal(coerceImportedCell(sel, "Lead"), coerceImportedCell(sel, "lead"));
  assert.equal(sel.options.length, 1);
  assert.equal(newOptionNames(sel, ["Lead", "Won", "won", ""]).size, 1);
  const multi = mk({ id: "m", name: "Tags", type: "multi_select" });
  assert.equal(newOptionNames(multi, ["a, b", "b, c"]).size, 3);
});

test("PBS-7.2.20 duplicate detection: emails, and phones by E.164 or last 10 digits", () => {
  assert.equal(normalizeMatchKey("phone", "+91 98450-12345"), "+919845012345");
  assert.equal(normalizeMatchKey("phone", "098450 12345"), normalizeMatchKey("phone", "98450 12345"));
  assert.notEqual(normalizeMatchKey("phone", "+1 98450 12345"), normalizeMatchKey("phone", "+91 98450 12345"));
  assert.equal(normalizeMatchKey("email", "  Alice@Acme.COM "), "alice@acme.com");

  const props = [mk({ id: "t", name: "Name", type: "title" }), mk({ id: "e", name: "Email", type: "email" }), mk({ id: "ph", name: "Phone", type: "phone" })];
  const existing: Row[] = [
    { id: "r-existing", title: "Alice", props: { e: "alice@acme.com", ph: "+91 98450 12345" }, computed: {}, meta: { createdAt: "2026-12-01T00:00:00Z", createdBy: "u1", editedAt: null, editedBy: null, number: 1 } },
  ];
  const incoming = [
    { rowIndex: 0, title: "Alice Updated", cells: { e: "ALICE@acme.com" } },
    { rowIndex: 1, title: "Bob New", cells: { e: "bob@new.com" } },
  ];
  const res = detectImportDuplicates({ incoming, existing, props, matchPropId: "auto" });
  assert.equal(res.matchedPropId, "e");
  assert.equal(res.matches.length, 1);
  assert.equal(res.matches[0].existingRowId, "r-existing");
});

test("M5 merge fills only empty fields by default, overwrites when asked, keeps previous values, and stacks", () => {
  const props = [mk({ id: "t", name: "Name", type: "title" }), mk({ id: "city", name: "City", type: "text" }), mk({ id: "ph", name: "Phone", type: "phone" })];
  const cur = { title: "Alice", props: { city: "Pune" } as Record<string, unknown> };
  const inc = { title: "Alice K", cells: { city: "Mumbai", ph: "98450 12345" } };

  const fill = planMerge(cur, inc, "fill");
  assert.deepEqual(fill.props, { city: "Pune", ph: "98450 12345" });
  assert.equal(fill.title, undefined);
  assert.deepEqual(fill.before, { ph: null });

  const over = planMerge(cur, inc, "overwrite");
  assert.deepEqual(over.props, { city: "Mumbai", ph: "98450 12345" });
  assert.equal(over.title, "Alice K");
  assert.deepEqual(over.before, { city: "Pune", ph: null });
  assert.equal(planMerge(cur, { title: " alice ", cells: {} }, "overwrite", { title: true }).title, undefined); // the match key keeps its value

  // Two imported rows matching one existing row: the second sees the first's result.
  const second = planMerge({ title: "Alice", props: fill.props }, { title: "", cells: { ph: "99999 00000", city: "" } }, "fill");
  assert.equal(second.changed, false);

  const preview = mergePreview(cur, inc, props);
  assert.deepEqual(preview.map((c) => [c.name, c.existingEmpty]), [["Name", false], ["City", false], ["Phone", true]]);
});

test("PBS-7.2.20 titles match ignoring case and extra whitespace; auto uses email only when the file fills it", () => {
  assert.equal(normalizeMatchKey("title", "  Acme   Ltd "), normalizeMatchKey("title", "acme ltd"));
  const props = [mk({ id: "t", name: "Name", type: "title" }), mk({ id: "e", name: "Email", type: "email" })];
  const existing: Row[] = [{ id: "r1", title: "Acme Ltd", props: {}, computed: {}, meta: { createdAt: "2026-12-01T00:00:00Z", createdBy: "u1", editedAt: null, editedBy: null, number: 1 } }];
  const res = detectImportDuplicates({ incoming: [{ rowIndex: 0, title: "ACME  ltd", cells: {} }], existing, props, matchPropId: "auto" });
  assert.equal(res.matchedPropId, "t");
  assert.equal(res.matches.length, 1);
});
