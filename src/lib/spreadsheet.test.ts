import assert from "node:assert/strict";
import { test } from "node:test";
import type { Prop, Row } from "@/lib/props/types";
import {
  buildXlsxBuffer,
  coerceImportedCell,
  detectImportDuplicates,
  inferColumnType,
  normalizeMatchKey,
  parseCsvText,
  parseSpreadsheetBuffer,
} from "./spreadsheet";

const mk = (part: Pick<Prop, "id" | "name" | "type"> & Partial<Prop>): Prop => ({ options: [], config: {}, description: null, ...part });

test("PBS-7.2.12 CSV parsing handles BOM, quotes, commas and newlines", () => {
  const rows = parseCsvText('\uFEFFName,Email,Notes\n"Jane, Doe",jane@example.com,"Line 1\nLine 2"\nBob,bob@example.com,Plain');
  assert.equal(rows.length, 3);
  assert.deepEqual(rows[1], ["Jane, Doe", "jane@example.com", "Line 1\nLine 2"]);
});

test("PBS-7.2.12 XLSX round-trip (buildXlsxBuffer -> parseSpreadsheetBuffer) preserves sheets, columns and values", async () => {
  const buf = await buildXlsxBuffer("Clients", ["Name", "Email", "Hours"], [
    ["Acme Corp", "hello@acme.test", 12],
    ["=SUM(A1)", "formula@safe.test", 5],
  ]);
  const sheets = parseSpreadsheetBuffer("clients.xlsx", buf);
  assert.equal(sheets.length, 1);
  assert.equal(sheets[0].name, "Clients");
  assert.deepEqual(sheets[0].headers, ["Name", "Email", "Hours"]);
  assert.equal(sheets[0].rows.length, 2);
  assert.equal(sheets[0].rows[0].Email, "hello@acme.test");
  // Formula-injection guard prefixes leading "=" cleanly
  assert.equal(sheets[0].rows[1].Name, "'=SUM(A1)");
});

test("PBS-7.2.12 inferColumnType & coerceImportedCell handle email, duration, checkbox, number and select", () => {
  assert.equal(inferColumnType(["a@b.co", "c@d.co"], "Contact", false), "email");
  assert.equal(inferColumnType(["01:30", "02:45"], "Time", false), "duration");
  assert.equal(inferColumnType(["true", "no"], "Active", false), "checkbox");
  assert.equal(inferColumnType(["1,200", "45.5"], "Budget", false), "number");

  const sel = mk({ id: "s1", name: "Stage", type: "select" });
  const id1 = coerceImportedCell(sel, "Lead");
  const id2 = coerceImportedCell(sel, "lead");
  assert.equal(id1, id2);
  assert.equal(sel.options.length, 1);
});

test("PBS-7.2.20 duplicate detection matches normalized emails and phones", () => {
  assert.equal(normalizeMatchKey("phone", "+91 98450-12345"), "9845012345");
  assert.equal(normalizeMatchKey("email", "  Alice@Acme.COM "), "alice@acme.com");

  const props = [
    mk({ id: "t", name: "Name", type: "title" }),
    mk({ id: "e", name: "Email", type: "email" }),
    mk({ id: "ph", name: "Phone", type: "phone" }),
  ];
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
