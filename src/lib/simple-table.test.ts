import assert from "node:assert/strict";
import { test } from "node:test";
import { inferSeedType, seedTypes, tableSeed } from "./simple-table";

test("first row names the columns; cells read as plain text, links included", () => {
  const seed = tableSeed({
    type: "tableContent",
    rows: [
      { cells: [[{ type: "text", text: "Name" }], { type: "tableCell", content: [{ type: "text", text: " Owner " }] }] },
      { cells: [[{ type: "text", text: "Ship " }, { type: "link", content: [{ type: "text", text: "v2" }] }], { type: "tableCell", content: [] }] },
    ],
  });
  assert.deepEqual(seed, { columns: ["Name", "Owner"], rows: [["Ship v2", ""]] });
  assert.deepEqual(tableSeed({ rows: [] }), { columns: [""], rows: [] });
});

test("column types are read from the cells", () => {
  assert.equal(inferSeedType(["12", "1,200", "-3.5", ""]), "number");
  assert.equal(inferSeedType(["007", "12"]), "text");
  assert.equal(inferSeedType(["2026-01-05", "5/2/2026", "3 Mar 2026"]), "date");
  assert.equal(inferSeedType(["Yes", "no", "TRUE"]), "checkbox");
  assert.equal(inferSeedType(["a@b.co", "c@d.org"]), "email");
  assert.equal(inferSeedType(["https://a.com", "http://b.org/x"]), "url");
  assert.equal(inferSeedType(["Open", "Done", "Open", "Done", "Open"]), "select");
  assert.equal(inferSeedType(["Open", "Done", "Late"]), "text");
  assert.equal(inferSeedType(["", ""]), "text");
  assert.deepEqual(seedTypes({ columns: ["Task", "Qty", "Due"], rows: [["a", "1", "2026-01-01"], ["b", "2", "2026-02-01"]] }), ["text", "number", "date"]);
});
