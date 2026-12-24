import assert from "node:assert/strict";
import { test } from "node:test";
import { pieces, stepsOver, wrapCall } from "./formula-pieces";

test("pieces cover the text in order and cut at error edges", () => {
  const text = "{Qty} * unit";
  const out = pieces(text.length, [{ start: 0, end: 5, kind: "column" }, { start: 5, end: 12, kind: "plain" }], [{ start: 8, end: 12 }]);
  assert.equal(out.map((p) => text.slice(p.start, p.end)).join(""), text);
  assert.deepEqual(out.map((p) => [p.kind, p.error]), [["column", false], ["plain", false], ["plain", true]]);
});

test("an error at the end marks the last letter, and nothing in an empty text", () => {
  assert.deepEqual(pieces(3, [{ start: 0, end: 3, kind: "number" }], [{ start: 3, end: 3 }]).map((p) => p.error), [false, true]);
  assert.deepEqual(pieces(0, [], [{ start: 0, end: 0 }]), []);
});

test(") steps over a closing bracket only when brackets are balanced", () => {
  assert.equal(stepsOver("round()", 6), true);
  assert.equal(stepsOver("round(abs()", 10), false);
  assert.equal(stepsOver("round(1", 7), false);
});

test("a picked function wraps the selection", () => {
  assert.deepEqual(wrapCall({ insert: "round()", caret: 6 }, "{Qty}"), { insert: "round({Qty})", caret: 11 });
  assert.deepEqual(wrapCall({ insert: "today()", caret: 7 }, "{Qty}"), { insert: "today()", caret: 7 });
  assert.deepEqual(wrapCall({ insert: "round()", caret: 6 }, ""), { insert: "round()", caret: 6 });
});
