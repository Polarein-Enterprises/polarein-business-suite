import assert from "node:assert/strict";
import { test } from "node:test";
import { parseConfig } from "./registry";
import { uniquePropName } from "./names";

test("a new property's default name is unique: Checkbox, Checkbox 2, Checkbox 3", () => {
  assert.equal(uniquePropName("Checkbox", ["Name", "Status"]), "Checkbox");
  assert.equal(uniquePropName("Checkbox", ["Name", "Checkbox"]), "Checkbox 2");
  assert.equal(uniquePropName("Checkbox", ["checkbox", "Checkbox 2"]), "Checkbox 3");
  assert.equal(uniquePropName("Checkbox", ["Reviewed", "Client seen"]), "Checkbox"); // renamed ones free the name
});

test("a property's icon survives config parsing for every type; bad values are dropped", () => {
  assert.equal(parseConfig("checkbox", { icon: "✅" }).icon, "✅");
  assert.equal(parseConfig("date", { icon: "icon:rocket", date: { format: "full", time: "none", range: false } }).icon, "icon:rocket");
  assert.equal(parseConfig("checkbox", { icon: "<script>" }).icon, undefined);
  assert.equal(parseConfig("checkbox", { icon: "icon:nope" }).icon, undefined);
});
