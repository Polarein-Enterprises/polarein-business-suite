import assert from "node:assert/strict";
import { test } from "node:test";
import messages from "../../../messages/en/databaseViews.json";
import { conditionWords } from "./condition-words";

/** The real texts, as the screens read them. */
const rules = (key: string) => {
  const v = key.split(".").reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], messages);
  assert.equal(typeof v, "string", `messages/en/databaseViews.json has no "${key}"`);
  return v as string;
};
const UID = "7d3f1f0a-1111-4222-8333-444455556666";
const columns = [
  { id: "s", name: "Status", type: "status", options: [{ id: "a1b2c3d4", name: "Done" }, { id: "e5f6a7b8", name: "Doing" }] },
  { id: "t", name: "Tags", type: "multi_select", options: [{ id: "11112222", name: "Urgent" }, { id: "33334444", name: "Bug" }] },
  { id: "p", name: "Owner", type: "person", options: [] },
  { id: "d", name: "Due", type: "date", options: [] },
  { id: "r", name: "Client", type: "relation", options: [] },
  { id: "n", name: "Note", type: "text", options: [] },
] as never;
const say = (...children: unknown[]) => conditionWords(rules, { op: "and", children } as never, columns, [{ id: UID, name: "Ravi" }], (n) => `and ${n} more`);

test("a list reads as names joined by or, me included, never ids", () => {
  assert.equal(say({ propId: "s", op: "any_of", value: ["a1b2c3d4", "e5f6a7b8"] }), "Status is any of Done or Doing");
  assert.equal(say({ propId: "s", op: "none_of", value: ["a1b2c3d4"] }), "Status is none of Done");
  assert.equal(say({ propId: "t", op: "any_of", value: ["11112222", "33334444"] }), "Tags contains any of Urgent or Bug");
  assert.equal(say({ propId: "t", op: "all_of", value: ["11112222", "33334444"] }), "Tags contains all of Urgent and Bug");
  assert.equal(say({ propId: "p", op: "any_of", value: [{ token: "me" }, UID] }), "Owner is any of Me or Ravi");
  // A deleted option and someone who left have no name: their id is not said.
  const gone = say({ propId: "s", op: "any_of", value: ["a1b2c3d4", "99990000"] }, { propId: "p", op: "contains", value: "0e0e0e0e-1111-4222-8333-444455556666" });
  assert.equal(gone, "Status is any of Done or … and Owner contains …");
});

test("a relation's row is never said by its id", () => {
  const out = say({ propId: "r", op: "contains", value: UID }, { propId: "r", op: "contains", value: { token: "my_company" } });
  assert.equal(out, "Client contains a row and Client contains My company");
});

test("relative days read naturally; the older sentences stay", () => {
  assert.equal(say({ propId: "d", op: "relative", value: { relative: "days_ago", n: 3 } }), "Due is exactly 3 days ago");
  assert.equal(say({ propId: "d", op: "is", value: { relative: "days_from_now", n: 10 } }), "Due is exactly 10 days from now");
  assert.equal(say({ propId: "d", op: "before", value: { relative: "days_ago", n: 3 } }), "Due is before exactly 3 days ago");
  assert.equal(say({ propId: "d", op: "relative", value: { relative: "past_days", n: 7 } }), "Due is within Past 7 days");
  assert.equal(say({ propId: "d", op: "between", value: ["2026-01-01", { relative: "today" }] }), "Due is between 2026-01-01 and Today");
  assert.equal(say({ propId: "n", op: "contains", value: "abc" }, { propId: "s", op: "is", value: "a1b2c3d4" }, { propId: "s", op: "empty" }), "Note contains abc and Status is Done and 1 more");
});
