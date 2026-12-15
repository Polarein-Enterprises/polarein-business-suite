import assert from "node:assert/strict";
import { test } from "node:test";
import { tableSeed } from "./simple-table";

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
