import assert from "node:assert/strict";
import { test } from "node:test";
import { hideProp } from "./spec";

test("hideProp hides a stored property or stores it hidden", () => {
  const props = [{ id: "a", visible: true, width: 100 }, { id: "b", visible: true }];
  assert.deepEqual(hideProp(props, "a"), [{ id: "a", visible: false, width: 100 }, { id: "b", visible: true }]);
  assert.deepEqual(hideProp(props, "c"), [...props, { id: "c", visible: false }]);
});
