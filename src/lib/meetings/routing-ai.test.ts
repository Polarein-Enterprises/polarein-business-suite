import assert from "node:assert/strict";
import { test } from "node:test";
import { parseTieBreak, tieBreakRequest } from "./routing";

const teams = [{ id: "a", name: "Alpha" }, { id: "b", name: "Beta" }];

test("tie-break request carries only the item text, project words and team names", () => {
  const r = tieBreakRequest("m", { text: "Send the invoice", projectHint: "billing" }, teams);
  const body = JSON.stringify(r.messages);
  assert.match(body, /Send the invoice/);
  assert.match(body, /1\. Alpha/);
  assert.match(body, /2\. Beta/);
  assert.ok(!body.includes('"a"') && !body.includes("id"), "ids stay out of the prompt");
  assert.equal(r.tool_choice.name, "choose_teamspace");
});

test("tie-break answer: a listed team, else nothing", () => {
  assert.deepEqual(parseTieBreak({ teamspace: 2, reason: "Billing is Beta's" }, teams), { teamspaceId: "b", reason: "Suggested by AI: Billing is Beta's" });
  assert.equal(parseTieBreak({ teamspace: 1 }, teams)?.reason, "Suggested by AI: the item fits Alpha");
  for (const bad of [{ teamspace: 0 }, { teamspace: 3 }, { teamspace: "1" }, { teamspace: 1.5 }, null, "x", {}]) assert.equal(parseTieBreak(bad, teams), null);
});
