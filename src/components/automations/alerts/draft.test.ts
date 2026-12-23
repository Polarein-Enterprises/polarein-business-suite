import assert from "node:assert/strict";
import { test } from "node:test";
import { createTranslator } from "next-intl";
import messages from "../../../../messages/en/alerts.json";
import { READY_MADE_KEYS, alertRuleInputSchema } from "../../../lib/automations/types";
import type { Prop } from "../../../lib/props/types";
import { conditionWords } from "@/lib/automations/condition-words";
import { describeRule, type Words } from "./describe";
import { blank, missing, readyMade, toInput, type RuleDraft } from "./draft";

const t = createTranslator({ locale: "en", messages: { alerts: messages }, namespace: "alerts" }) as unknown as Words;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const prop = (n: number, type: string, name: string, options: { id: string; name: string }[] = []) => ({ id: id(n), type, name, options, config: {} }) as unknown as Prop;
const props = [prop(1, "date", "Due"), prop(2, "person", "Assignee"), prop(3, "number", "Used"), prop(4, "number", "Retainer"), prop(5, "approval", "Sign-off")];
const views = [{ id: id(9), name: "Waiting" }];
const me = id(100);
const o = { props, views, me, manage: true };

test("every ready-made rule becomes a saveable rule with a plain sentence", () => {
  const said = READY_MADE_KEYS.map((key) => {
    const d = readyMade(key, key, o) as RuleDraft;
    assert.equal(typeof d, "object", key);
    // AU-1: the person says who the Team lead is.
    assert.equal(missing(d), key === "client_approved" ? "needWho" : null, key);
    if (key === "client_approved") d.recipients = { ...d.recipients, userIds: [me] };
    alertRuleInputSchema.parse(toInput(d, id(50), me));
    return describeRule(t, { ...d, conditions: "" }, props, views, [{ id: me, name: "Me" }], [], "en");
  });
  assert.deepEqual(said, [
    "When it is 1 day before Due (09:00), tell whoever is in Assignee in the Inbox.",
    "When a row enters “Waiting”, tell you in the Inbox.",
    "When Used reaches 80% of Retainer, tell every Owner in the Inbox.",
    "When Sign-off changes to Approved, tell Me in the Inbox.",
  ]);
});

test("a ready-made rule says what the table lacks, and only a manager gets table rules", () => {
  assert.equal(readyMade("due_tomorrow", "x", { ...o, props: [] }), "needsDate");
  assert.equal(readyMade("enters_view", "x", { ...o, views: [] }), "needsView");
  assert.equal(readyMade("number_crosses", "x", { ...o, props: props.slice(0, 3) }), "needsNumbers");
  assert.equal(readyMade("client_approved", "x", { ...o, props: [] }), "needsStatus");
  assert.equal(readyMade("number_crosses", "x", { ...o, manage: false }), "needsFull");
  assert.equal((readyMade("enters_view", "x", { ...o, manage: false }) as RuleDraft).scope, "personal");
});

test("an unfinished form says what is missing; a personal rule tells only me", () => {
  const d = blank(true);
  assert.equal(missing(d), "needName");
  assert.equal(missing({ ...d, name: "n" }), "needTrigger");
  const done = { ...d, name: "n", trigger: { viewId: id(9) } };
  assert.equal(missing(done), "needWho");
  assert.equal(missing({ ...done, scope: "personal" }), null);
  assert.equal(missing({ ...done, scope: "personal", channels: [] }), "needHow");
  const sent = toInput({ ...done, scope: "personal", channels: ["slack"], slackTarget: { kind: "channel", channelId: "C1" } }, id(50), me);
  assert.deepEqual(sent.recipients.userIds, [me]);
  assert.deepEqual(sent.slackTarget, { kind: "dm" });
});

test("conditions are said as they are, two and then how many more, long values cut", () => {
  const rules: Words = (key) => ({ "op.is": "Is", "op.contains": "Contains", "filter.and": "And", "filter.deletedProperty": "A deleted column" })[key] ?? key;
  const columns = [{ id: "s", name: "Status", options: [{ id: "a", name: "Approved" }] }, { id: "t", name: "Note", options: [] }] as never;
  const filter = { op: "and", children: [{ propId: "s", op: "is", value: "a" }, { propId: "t", op: "contains", value: "x".repeat(60) }, { propId: "s", op: "is", value: "a" }] } as never;
  assert.equal(conditionWords(rules, filter, columns, [], (n) => `and ${n} more`), `Status is Approved and Note contains ${"x".repeat(39)}… and 1 more`);
});
