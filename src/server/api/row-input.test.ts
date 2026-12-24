import assert from "node:assert/strict";
import { test } from "node:test";
import type { Prop } from "@/lib/props/types";
import type { Condition } from "@/lib/views/spec";
import { InputError, querySpec } from "./row-input";

const prop = (id: string, name: string, type: Prop["type"], options: Prop["options"] = []): Prop => ({ id, name, type, options, config: {}, description: null });
const options = [{ id: "o1", name: "New", color: "gray" as const }, { id: "o2", name: "Done", color: "green" as const }];
const props = [prop("s", "Status", "select", options), prop("t", "Tags", "multi_select", options), prop("p", "Owner", "person"), prop("d", "Due", "date"), prop("r", "Client", "relation"), prop("n", "Amount", "number")];
const sent = (propId: string, op: string, value?: unknown) => (querySpec(props, JSON.stringify({ op: "and", children: [{ propId, op, value }] }), null).filter.children[0] as Condition).value;

test("a list of option names or ids, or of people, is taken for the list operators", () => {
  assert.deepEqual(sent("Status", "any_of", ["New", "o2"]), ["o1", "o2"]);
  assert.deepEqual(sent("s", "none_of", ["Done"]), ["o2"]);
  assert.deepEqual(sent("Tags", "all_of", ["o1", "Done"]), ["o1", "o2"]);
  assert.deepEqual(sent("Owner", "any_of", ["u1", { token: "me" }]), ["u1", { token: "me" }]);
  assert.deepEqual(sent("Due", "relative", { relative: "days_ago", n: 3 }), { relative: "days_ago", n: 3 });
  assert.equal(sent("Status", "is", "Done"), "o2");
});

test("anything else is refused with a sentence, not run as no filter", () => {
  const refused = (propId: string, op: string, value: unknown, text: RegExp) => assert.throws(() => sent(propId, op, value), (e: unknown) => e instanceof InputError && e.field === "filter" && text.test(e.message), `${propId} ${op} ${JSON.stringify(value)}`);
  for (const v of ["New", [], {}, 5, [5], [["New"]], [null], [""], [{ token: "me" }], Array(101).fill("New")]) refused("Status", "any_of", v, /needs a list of 1 to 100 option names or ids/);
  refused("Status", "any_of", ["New", "Nope"], /has no option "Nope"/);
  refused("Status", "any_of", null, /needs a value/);
  for (const v of ["u1", [], [{ token: "you" }], [{ token: "me", more: 1 }], [5]]) refused("Owner", "any_of", v, /needs a list of 1 to 100 person ids/);
  refused("Status", "all_of", ["New"], /doesn't apply/);
  refused("Owner", "none_of", ["u1"], /doesn't apply/);
  refused("Client", "any_of", ["x"], /doesn't apply/);
  refused("Amount", "any_of", [5], /doesn't apply/);
  refused("Status", "is", ["New"], /has no option/);
});

test("a relative day needs a whole number of days", () => {
  assert.throws(() => sent("Due", "relative", { relative: "days_from_now", n: 0 }), /1 to 365/);
});
