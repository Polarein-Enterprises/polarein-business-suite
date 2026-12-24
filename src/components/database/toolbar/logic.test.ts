import assert from "node:assert/strict";
import { test } from "node:test";
import { countFinished, keepValue, orderWords, unfinished } from "./logic";

test("an operator change keeps the value where it still fits", () => {
  assert.equal(keepValue("is", "is_not", "o1"), "o1");
  assert.equal(keepValue("gt", "gte", 5), 5);
  assert.deepEqual(keepValue("is", "any_of", "o1"), ["o1"]);
  assert.deepEqual(keepValue("contains", "any_of", { token: "me" }), [{ token: "me" }]);
  assert.equal(keepValue("any_of", "is", ["o1"]), "o1");
  assert.equal(keepValue("any_of", "is", ["o1", "o2"]), undefined);
  assert.deepEqual(keepValue("any_of", "none_of", ["o1", "o2"]), ["o1", "o2"]);
  assert.equal(keepValue("is", "group_is", "o1"), undefined);
  assert.equal(keepValue("is", "empty", "o1"), undefined);
  assert.equal(keepValue("is", "before", "2026-01-02", true), "2026-01-02");
  assert.equal(keepValue("is", "relative", "2026-01-02", true), undefined);
  assert.deepEqual(keepValue("is", "relative", { relative: "today" }, true), { relative: "today" });
  assert.deepEqual(keepValue("after", "between", "2026-01-02", true), ["2026-01-02", undefined]);
  assert.equal(keepValue("between", "after", ["2026-01-02", "2026-02-01"], true), "2026-01-02");
  assert.equal(keepValue("is", "contains", "", false), undefined);
});

test("a condition without a value is unfinished and not counted", () => {
  assert.equal(unfinished({ op: "is" }), true);
  assert.equal(unfinished({ op: "any_of", value: [] }), true);
  assert.equal(unfinished({ op: "any_of", value: ["o1"] }), false);
  assert.equal(unfinished({ op: "between", value: ["2026-01-02", undefined] }), true);
  assert.equal(unfinished({ op: "empty" }), false);
  assert.equal(unfinished({ op: "eq", value: 0 }), false);
  assert.equal(countFinished({ op: "and", children: [{ propId: "a", op: "is" }, { op: "or", children: [{ propId: "a", op: "checked" }, { propId: "b", op: "eq", value: 1 }] }] }), 2);
});

test("order words follow the column type", () => {
  const p = (type: string) => ({ type, config: null }) as never;
  assert.equal(orderWords(p("title")), "text");
  assert.equal(orderWords(p("number")), "number");
  assert.equal(orderWords(p("created_time")), "date");
  assert.equal(orderWords(p("status")), "option");
  assert.equal(orderWords(p("multi_select")), "text");
  assert.equal(orderWords(p("multi_select"), true), "option");
  assert.equal(orderWords(p("checkbox")), "checkbox");
  assert.equal(orderWords(p("checkbox"), true), "checkedFirst");
  assert.equal(orderWords(null), "other");
});
