import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import {
  alertRuleInputSchema, CHANNELS, channelsSchema, graphProblems, NODE_CONFIG_SCHEMAS, NODE_TYPES, READY_MADE, READY_MADE_KEYS, recipientsSchema,
  renderTemplate, slackTargetSchema, templateFields, triggerConfigSchema, workflowGraphSchema, workflowTriggerSchema, type DraftGraph, type NodeType } from "./types";

const u = randomUUID;
const ok = (s: { safeParse: (v: unknown) => { success: boolean } }, v: unknown) => assert.ok(s.safeParse(v).success, JSON.stringify(v));
const no = (s: { safeParse: (v: unknown) => { success: boolean } }, v: unknown) => assert.ok(!s.safeParse(v).success, JSON.stringify(v));

test("trigger configs", () => {
  ok(triggerConfigSchema("enters_view"), { viewId: u() });
  no(triggerConfigSchema("enters_view"), { viewId: "x" });
  no(triggerConfigSchema("enters_view"), { viewId: u(), extra: 1 });
  assert.equal(triggerConfigSchema("date_reached").parse({ propId: u(), offsetDays: -1 }).at, "09:00");
  for (const bad of [{ offsetDays: 366 }, { offsetDays: -366 }, { offsetDays: 1.5 }, { offsetDays: 0, at: "24:00" }, { offsetDays: 0, at: "9:00" }, {}])
    no(triggerConfigSchema("date_reached"), { propId: u(), ...bad });
  for (const value of ["opt", 3, true]) ok(triggerConfigSchema("field_changed_to"), { propId: u(), value });
  no(triggerConfigSchema("field_changed_to"), { propId: u() });
  ok(triggerConfigSchema("number_crosses"), { propId: u(), op: ">=", value: 0.8, ofPropId: u() });
  no(triggerConfigSchema("number_crosses"), { propId: u(), op: ">", value: 1 });
});

test("recipients, channels, Slack target", () => {
  no(recipientsSchema, {});
  no(recipientsSchema, { roles: [], userIds: [], personProps: [], rowClient: false });
  for (const r of [{ personProps: [u()] }, { roles: ["owner"] }, { userIds: [u()] }, { rowClient: true }]) ok(recipientsSchema, r);
  no(recipientsSchema, { roles: ["guest"] });
  assert.deepEqual(recipientsSchema.parse({ rowClient: true }), { personProps: [], roles: [], userIds: [], rowClient: true });
  assert.deepEqual(CHANNELS, ["inbox", "push", "email", "slack"]);
  no(channelsSchema, []);
  no(channelsSchema, ["inbox", "inbox"]);
  no(channelsSchema, ["sms"]);
  ok(slackTargetSchema, { kind: "dm" });
  ok(slackTargetSchema, { kind: "channel", channelId: "C012AB3CD" });
  no(slackTargetSchema, { kind: "channel" });
});

test("alert rule input", () => {
  const rule = { tableId: u(), name: " Due ", scope: "table", triggerKind: "date_reached", triggerConfig: { propId: u(), offsetDays: -1 }, recipients: { userIds: [u()] }, channels: ["inbox"] };
  const got = alertRuleInputSchema.parse(rule);
  assert.equal(got.name, "Due");
  assert.deepEqual([got.filter, got.slackTarget, got.messageTemplate, got.templateKey], [null, null, null, null]);
  no(alertRuleInputSchema, { ...rule, triggerKind: "enters_view" }); // the config belongs to another kind
  no(alertRuleInputSchema, { ...rule, name: "" });
  no(alertRuleInputSchema, { ...rule, name: "n".repeat(121) });
  no(alertRuleInputSchema, { ...rule, messageTemplate: "m".repeat(501) });
  no(alertRuleInputSchema, { ...rule, channels: ["slack"] });
  ok(alertRuleInputSchema, { ...rule, channels: ["slack"], slackTarget: { kind: "dm" } });
  ok(alertRuleInputSchema, { ...rule, filter: { op: "and", children: [{ propId: u(), op: "is", value: "a" }] } });
  no(alertRuleInputSchema, { ...rule, filter: { op: "xor", children: [] } });
});

test("ready-made rules are valid once the person has picked the rest", () => {
  for (const key of READY_MADE_KEYS) {
    const r = READY_MADE[key];
    const picked = r.triggerKind === "enters_view" ? { viewId: u() } : { propId: u() };
    ok(triggerConfigSchema(r.triggerKind), { ...r.trigger, ...picked });
  }
});

test("renderTemplate and templateFields", () => {
  const text = "{row.title}: due {field:Due date} ({field: Owner }) {field:Secret}{field:toString} {row.id} {field:Due date}";
  assert.deepEqual(templateFields(text), ["Due date", "Owner", "Secret", "toString"]);
  assert.equal(renderTemplate(text, { rowTitle: "ZZ {field:Owner}", fields: { "Due date": "9 Dec", Owner: "ZZ A" } }), "ZZ {field:Owner}: due 9 Dec (ZZ A)  {row.id} 9 Dec");
  assert.equal(renderTemplate("$& {field:A}", { rowTitle: "", fields: { A: "$1" } }), "$& $1");
});

const at = { x: 0, y: 0 };
const table = u();
const CONFIGS: Record<NodeType, Record<string, unknown>> = {
  trigger: { kind: "enters_view", tableId: table, viewId: u() },
  condition: { filter: { op: "and", children: [{ propId: u(), op: "empty" }] } },
  wait: { kind: "duration", amount: 2, unit: "hours" },
  approval: { assignee: { kind: "user", userId: u() }, title: "Approve", taskTableId: u() },
  update_row: { values: { [u()]: "x" } },
  create_row: { tableId: table, title: "{row.title}" },
  notify: { recipients: { rowClient: true }, channels: ["inbox"], message: "Hi" },
  connector: { connector: "webhook", endpointId: u() },
};
const node = (id: string, type: NodeType, config = CONFIGS[type]) => ({ id, type, config, position: at });
const graph: DraftGraph = {
  nodes: [node("t", "trigger"), node("c", "condition"), node("a", "approval"), node("w", "wait"), node("u", "update_row"), node("r", "create_row"), node("n", "notify"), node("k", "connector")],
  edges: [
    { from: "t", to: "c" }, { from: "c", to: "a", branch: "yes" }, { from: "c", to: "w", branch: "no" },
    { from: "a", to: "u", branch: "approved" }, { from: "a", to: "r", branch: "rejected" }, { from: "w", to: "n" }, { from: "u", to: "k" }, { from: "r", to: "k" },
  ],
};

test("each node type has a config schema", () => {
  for (const type of NODE_TYPES) {
    ok(NODE_CONFIG_SCHEMAS[type], CONFIGS[type]);
    no(NODE_CONFIG_SCHEMAS[type], {});
    no(NODE_CONFIG_SCHEMAS[type], { ...CONFIGS[type], code: "alert(1)" });
  }
  for (const t of [
    { kind: "date_reached", tableId: table, propId: u(), offsetDays: 1 }, { kind: "field_changed_to", tableId: table, propId: u(), value: 1 },
    { kind: "number_crosses", tableId: table, propId: u(), op: "<=", value: 1 }, { kind: "form_submitted", tableId: table, formId: u() },
    { kind: "webhook", tableId: table, endpointId: u() }, { kind: "schedule", every: "week", weekday: 1 },
  ]) ok(workflowTriggerSchema, t);
  ok(NODE_CONFIG_SCHEMAS.wait, { kind: "until", propId: u() });
  ok(NODE_CONFIG_SCHEMAS.connector, { connector: "slack", channelId: "C01", message: "Hi" });
});

test("graphProblems", () => {
  ok(workflowGraphSchema, graph);
  assert.deepEqual(graphProblems(graph), []);
  const problems = (g: Partial<DraftGraph>) => graphProblems({ ...graph, ...g }).map((p) => `${p.nodeId}|${p.message}`);
  assert.deepEqual(problems({ nodes: [], edges: [] }), ["|Add a trigger."]);
  const small = [node("t", "trigger"), node("w", "wait")];
  assert.deepEqual(problems({ nodes: small, edges: [] }), ["w|Connect this step."]);
  assert.deepEqual(problems({ nodes: [small[0], node("w", "wait", {})], edges: [{ from: "t", to: "w" }] }), ["w|Finish setting up this step."]);
  assert.deepEqual(problems({ nodes: [...small, node("t2", "trigger")], edges: [{ from: "t", to: "w" }] }), ["t2|A workflow has one trigger."]);
  assert.deepEqual(problems({ nodes: [...small, node("n", "notify")], edges: [{ from: "t", to: "w" }, { from: "w", to: "n" }, { from: "n", to: "w" }] }), ["w|The steps go round in a circle."]);
  assert.ok(problems({ nodes: [...small, node("n", "notify")], edges: [{ from: "w", to: "n" }, { from: "n", to: "w" }] }).includes("w|The steps go round in a circle."));
  assert.deepEqual(problems({ nodes: small, edges: [{ from: "t", to: "w", branch: "yes" }] }), ["t|This line has the wrong branch."]);
  const cond = [node("t", "trigger"), node("c", "condition"), node("w", "wait")];
  assert.deepEqual(problems({ nodes: cond, edges: [{ from: "t", to: "c" }, { from: "c", to: "w" }] }), ["c|This line has the wrong branch."]);
  assert.deepEqual(problems({ nodes: cond, edges: [{ from: "t", to: "c" }, { from: "c", to: "w", branch: "approved" }] }), ["c|This line has the wrong branch."]);
  assert.deepEqual(problems({ nodes: [...small, node("n", "notify")], edges: [{ from: "t", to: "w" }, { from: "t", to: "n" }] }), ["t|Only one step can follow here."]);
  assert.deepEqual(problems({ nodes: small, edges: [{ from: "t", to: "w" }, { from: "w", to: "gone" }] }), ["w|A line points to a step that is gone."]);
  assert.deepEqual(problems({ nodes: small, edges: [{ from: "t", to: "w" }, { from: "w", to: "t" }] }), ["t|Nothing can lead into the trigger.", "t|The steps go round in a circle."]);
  const many = Array.from({ length: 51 }, (_, i) => node(`n${i}`, i ? "wait" : "trigger"));
  const chain = many.slice(1).map((n, i) => ({ from: `n${i}`, to: n.id }));
  assert.deepEqual(problems({ nodes: many, edges: chain }), ["|A workflow can have at most 50 steps."]);
  no(workflowGraphSchema, { nodes: many, edges: chain });
});

test("a schedule has no row: steps that need one are refused", () => {
  const start = node("t", "trigger", { kind: "schedule", every: "day" });
  const bad: [NodeType, Record<string, unknown>][] = [
    ["condition", CONFIGS.condition], ["update_row", CONFIGS.update_row], ["wait", { kind: "until", propId: u() }],
    ["approval", { assignee: { kind: "field", propId: u() }, title: "Approve", taskTableId: u() }],
    ["notify", { recipients: { rowClient: true }, channels: ["inbox"], message: "Hi" }],
    ["notify", { recipients: { personProps: [u()] }, channels: ["inbox"], message: "Hi" }],
  ];
  for (const [type, config] of bad)
    assert.ok(graphProblems({ nodes: [start, node("x", type, config)], edges: [{ from: "t", to: "x" }] }).some((p) => p.nodeId === "x" && p.message === "This step needs a row."), type);
  const fine: [NodeType, Record<string, unknown>][] = [["wait", CONFIGS.wait], ["approval", CONFIGS.approval], ["create_row", CONFIGS.create_row], ["connector", CONFIGS.connector], ["notify", { recipients: { roles: ["owner"] }, channels: ["inbox"], message: "Hi" }]];
  for (const [type, config] of fine)
    assert.ok(!graphProblems({ nodes: [start, node("x", type, config)], edges: [{ from: "t", to: "x" }] }).some((p) => p.message === "This step needs a row."), type);
});

test("a weekly schedule needs a weekday, a monthly one a day", () => {
  const s = { kind: "schedule" };
  no(workflowTriggerSchema, { ...s, every: "week" });
  no(workflowTriggerSchema, { ...s, every: "month", weekday: 1 });
  ok(workflowTriggerSchema, { ...s, every: "month", monthDay: 31 });
  ok(workflowTriggerSchema, { ...s, every: "day" });
});

test("a placeholder that could not be filled is refused", () => {
  no(NODE_CONFIG_SCHEMAS.notify, { recipients: { rowClient: true }, channels: ["inbox"], message: "{field:Cost {INR}}" });
  no(NODE_CONFIG_SCHEMAS.create_row, { tableId: table, title: "{field:Cost" });
  ok(NODE_CONFIG_SCHEMAS.create_row, { tableId: table, title: "{row.title} {field:Cost} {other}" });
});
