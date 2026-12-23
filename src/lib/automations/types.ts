/*
 * 7.9 shared shapes (docs/spec/7.9-build-plan.md section 4): alert rules, workflow graphs, message templates. Pure: zod only,
 * imported by client and server. These check shape only; that an id exists, belongs to the organisation and is visible to the
 * person is the server's job.
 */
import { z } from "zod";
import { viewSpecSchema, type FilterGroup } from "../views/spec";

const id = z.uuid();
/** "HH:MM", 24-hour, in the workspace's time zone. */
export const timeOfDaySchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a time like 09:00.");
export const DEFAULT_AT = "09:00";
/** A cell value to compare with: an option or person id, text, number or tick. */
const cellValue = z.union([z.string().max(2000), z.number(), z.boolean()]);
export const filterGroupSchema = viewSpecSchema.shape.filter as z.ZodType<FilterGroup>;

/* --------------------------------------------------------------- templates */

const PLACEHOLDER = /\{(row\.title|field:([^{}]*))\}/g;

/** A column whose name holds a brace can't be named in a message: its placeholder would be sent as written. */
const readable = (text: string) => !text.replace(PLACEHOLDER, "").includes("{field:");
const UNREADABLE = "A column with { or } in its name can't be used in a message.";

/** Fills {row.title} and {field:Name} in one pass. A name that is not in `fields` (unknown, or hidden from this person) is left empty. */
export function renderTemplate(text: string, v: { rowTitle: string; fields: Record<string, string> }): string {
  return text.replace(PLACEHOLDER, (_, key: string, name: string | undefined) => {
    if (key === "row.title") return v.rowTitle;
    const field = name!.trim();
    return Object.hasOwn(v.fields, field) ? v.fields[field]! : "";
  });
}

/** The column names a template asks for, each once, in order. */
export function templateFields(text: string): string[] {
  return [...new Set([...text.matchAll(PLACEHOLDER)].flatMap((m) => (m[2] === undefined ? [] : [m[2].trim()])))];
}

/* ------------------------------------------------------------- alert rules */

export const TRIGGER_KINDS = ["enters_view", "date_reached", "field_changed_to", "number_crosses"] as const;
export type TriggerKind = (typeof TRIGGER_KINDS)[number];

const TRIGGERS = {
  enters_view: z.strictObject({ viewId: id }),
  date_reached: z.strictObject({ propId: id, offsetDays: z.number().int().min(-365).max(365), at: timeOfDaySchema.default(DEFAULT_AT) }),
  field_changed_to: z.strictObject({ propId: id, value: cellValue }),
  /** With `ofPropId`, `value` is a fraction of that column (0.8 = 80%). */
  number_crosses: z.strictObject({ propId: id, op: z.enum([">=", "<="]), value: z.number(), ofPropId: id.optional() }),
} satisfies Record<TriggerKind, z.ZodType>;

export const triggerConfigSchema = <K extends TriggerKind>(kind: K): (typeof TRIGGERS)[K] => TRIGGERS[kind];
export type TriggerConfig<K extends TriggerKind = TriggerKind> = z.infer<(typeof TRIGGERS)[K]>;

export const RECIPIENT_ROLES = ["owner", "admin", "member"] as const;
const recipientsShape = z.strictObject({
  personProps: z.array(id).max(20).default([]),
  roles: z.array(z.enum(RECIPIENT_ROLES)).max(3).default([]),
  userIds: z.array(id).max(100).default([]),
  /** The client of the row (7.6 company match). */
  rowClient: z.boolean().default(false),
});
export const recipientsSchema = recipientsShape.refine((r) => r.personProps.length || r.roles.length || r.userIds.length || r.rowClient, "Choose who to tell.");
export type Recipients = z.infer<typeof recipientsSchema>;

export const CHANNELS = ["inbox", "push", "email", "slack"] as const;
export type Channel = (typeof CHANNELS)[number];
export const channelsSchema = z.array(z.enum(CHANNELS)).min(1, "Choose how to tell them.").max(CHANNELS.length).refine((c) => new Set(c).size === c.length, "A channel is listed twice.");

export const slackTargetSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("dm") }),
  z.strictObject({ kind: z.literal("channel"), channelId: z.string().regex(/^[A-Z0-9]{2,32}$/, "Choose a Slack channel.") }),
]);
export type SlackTarget = z.infer<typeof slackTargetSchema>;

export const RULE_SCOPES = ["table", "personal"] as const;
export type RuleScope = (typeof RULE_SCOPES)[number];
export const RULE_STATUSES = ["active", "paused", "broken"] as const;
export type RuleStatus = (typeof RULE_STATUSES)[number];
export const TEMPLATE_MAX = 500;

export const READY_MADE_KEYS = ["due_tomorrow", "enters_view", "number_crosses", "client_approved"] as const;
export type ReadyMadeKey = (typeof READY_MADE_KEYS)[number];

const ruleBase = {
  /** Set when editing. */
  id: id.optional(),
  /** What the editor opened: a save over someone else's later change is refused. */
  revision: z.string().max(64).optional(),
  tableId: id,
  name: z.string().trim().min(1, "Name the alert.").max(120),
  scope: z.enum(RULE_SCOPES),
  filter: filterGroupSchema.nullable().default(null),
  /** For a personal rule the server replaces this with the creator. */
  recipients: recipientsSchema,
  channels: channelsSchema,
  slackTarget: slackTargetSchema.nullable().default(null),
  messageTemplate: z.string().max(TEMPLATE_MAX).refine(readable, UNREADABLE).nullable().default(null),
  templateKey: z.enum(READY_MADE_KEYS).nullable().default(null),
};
const variant = <K extends TriggerKind>(kind: K) => z.strictObject({ ...ruleBase, triggerKind: z.literal(kind), triggerConfig: TRIGGERS[kind] });

export const alertRuleInputSchema = z
  .discriminatedUnion("triggerKind", [variant("enters_view"), variant("date_reached"), variant("field_changed_to"), variant("number_crosses")])
  .refine((r) => !r.channels.includes("slack") || r.slackTarget !== null, { message: "Choose where in Slack.", path: ["slackTarget"] });
export type AlertRuleInput = z.input<typeof alertRuleInputSchema>;
export type AlertRuleParsed = z.output<typeof alertRuleInputSchema>;

/**
 * AU-1's ready-made rules: what the form starts with. The person picks the view or the columns (and for client_approved, who the
 * Team lead is). Their names are screen text: t(`readyMade.${key}`).
 */
export const READY_MADE: Record<ReadyMadeKey, { triggerKind: TriggerKind; trigger: Record<string, string | number>; recipients: Partial<Recipients> }> = {
  due_tomorrow: { triggerKind: "date_reached", trigger: { offsetDays: -1, at: DEFAULT_AT }, recipients: {} },
  enters_view: { triggerKind: "enters_view", trigger: {}, recipients: {} },
  number_crosses: { triggerKind: "number_crosses", trigger: { op: ">=", value: 0.8 }, recipients: { roles: ["owner"] } },
  client_approved: { triggerKind: "field_changed_to", trigger: { value: "approved" }, recipients: {} },
};

/* --------------------------------------------------------------- workflows */

export const NODE_TYPES = ["trigger", "condition", "wait", "approval", "update_row", "create_row", "notify", "connector"] as const;
export type NodeType = (typeof NODE_TYPES)[number];
export const WORKFLOW_TRIGGER_KINDS = [...TRIGGER_KINDS, "form_submitted", "webhook", "schedule"] as const;
export type WorkflowTriggerKind = (typeof WORKFLOW_TRIGGER_KINDS)[number];
export const WORKFLOW_STATUSES = ["draft", "active", "paused"] as const;
export const MAX_NODES = 50;

/** Trigger node config. workflows.trigger_kind = kind, trigger_table_id = tableId, trigger_config = the whole object. */
export const workflowTriggerSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("enters_view"), tableId: id, ...TRIGGERS.enters_view.shape }),
  z.strictObject({ kind: z.literal("date_reached"), tableId: id, ...TRIGGERS.date_reached.shape }),
  z.strictObject({ kind: z.literal("field_changed_to"), tableId: id, ...TRIGGERS.field_changed_to.shape }),
  z.strictObject({ kind: z.literal("number_crosses"), tableId: id, ...TRIGGERS.number_crosses.shape }),
  z.strictObject({ kind: z.literal("form_submitted"), tableId: id, formId: id }),
  /** An incoming webhook endpoint; tableId is the table it writes. */
  z.strictObject({ kind: z.literal("webhook"), tableId: id, endpointId: id }),
  /** weekday 0 = Sunday (every "week"); monthDay (every "month", clamped to the month's length). No row. */
  z.strictObject({ kind: z.literal("schedule"), every: z.enum(["day", "week", "month"]), at: timeOfDaySchema.default(DEFAULT_AT), weekday: z.number().int().min(0).max(6).optional(), monthDay: z.number().int().min(1).max(31).optional() })
    .refine((t) => t.every !== "week" || t.weekday !== undefined, { message: "Choose the day of the week.", path: ["weekday"] })
    .refine((t) => t.every !== "month" || t.monthDay !== undefined, { message: "Choose the day of the month.", path: ["monthDay"] }),
]);
export type WorkflowTrigger = z.infer<typeof workflowTriggerSchema>;

/** Column id to cell value. A string value may use {row.title} and {field:Name}. */
const valuesSchema = z.record(id, z.unknown());
const message = z.string().trim().min(1).max(TEMPLATE_MAX).refine(readable, UNREADABLE);

export const NODE_CONFIG_SCHEMAS = {
  trigger: workflowTriggerSchema,
  /** On the run's row. Branches "yes" and "no". */
  condition: z.strictObject({ filter: filterGroupSchema }),
  /** For a time, or until a date column of the run's row. */
  wait: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("duration"), amount: z.number().int().min(1).max(1000), unit: z.enum(["minutes", "hours", "days"]) }),
    z.strictObject({ kind: z.literal("until"), propId: id, offsetDays: z.number().int().min(-365).max(365).default(0), at: timeOfDaySchema.default(DEFAULT_AT) }),
  ]),
  /** Makes a task row in taskTableId for the person and waits. Branches "approved" and "rejected". */
  approval: z.strictObject({
    assignee: z.discriminatedUnion("kind", [z.strictObject({ kind: z.literal("user"), userId: id }), z.strictObject({ kind: z.literal("field"), propId: id })]),
    title: z.string().trim().min(1).max(200),
    taskTableId: id,
  }),
  /** Writes the run's row. */
  update_row: z.strictObject({ title: z.string().max(TEMPLATE_MAX).refine(readable, UNREADABLE).optional(), values: valuesSchema.default({}) }).refine((c) => c.title || Object.keys(c.values).length, "Choose what to change."),
  create_row: z.strictObject({ tableId: id, title: z.string().max(TEMPLATE_MAX).refine(readable, UNREADABLE).default(""), values: valuesSchema.default({}) }),
  notify: z
    .strictObject({ recipients: recipientsSchema, channels: channelsSchema, slackTarget: slackTargetSchema.nullable().default(null), message })
    .refine((c) => !c.channels.includes("slack") || c.slackTarget !== null, { message: "Choose where in Slack.", path: ["slackTarget"] }),
  connector: z.discriminatedUnion("connector", [
    z.strictObject({ connector: z.literal("slack"), channelId: z.string().regex(/^[A-Z0-9]{2,32}$/), message }),
    z.strictObject({ connector: z.literal("webhook"), endpointId: id }),
  ]),
} satisfies Record<NodeType, z.ZodType>;
export type NodeConfig<T extends NodeType = NodeType> = z.infer<(typeof NODE_CONFIG_SCHEMAS)[T]>;

export const BRANCHES = ["yes", "no", "approved", "rejected"] as const;
export type Branch = (typeof BRANCHES)[number];
/** The branches an edge leaving this node type must carry; none: the edge carries no branch. */
export const NODE_BRANCHES: Partial<Record<NodeType, readonly Branch[]>> = { condition: ["yes", "no"], approval: ["approved", "rejected"] };

const nodeBase = { id: z.string().regex(/^[\w-]{1,64}$/), position: z.strictObject({ x: z.number(), y: z.number() }) };
const node = <T extends NodeType>(type: T) => z.strictObject({ ...nodeBase, type: z.literal(type), config: NODE_CONFIG_SCHEMAS[type] });
const edgeSchema = z.strictObject({ from: nodeBase.id, to: nodeBase.id, branch: z.enum(BRANCHES).optional() });
export type WorkflowEdge = z.infer<typeof edgeSchema>;

/** A graph as it is saved while being edited: a node's config may be unfinished. */
export const draftGraphSchema = z.strictObject({
  nodes: z.array(z.strictObject({ ...nodeBase, type: z.enum(NODE_TYPES), config: z.record(z.string(), z.unknown()).default({}) })).max(MAX_NODES),
  edges: z.array(edgeSchema).max(MAX_NODES * 2),
});
export type DraftGraph = z.infer<typeof draftGraphSchema>;

/** A graph whose every node is complete. Publishing needs this and an empty graphProblems(). */
export const workflowGraphSchema = z.strictObject({
  nodes: z.array(z.discriminatedUnion("type", [node("trigger"), node("condition"), node("wait"), node("approval"), node("update_row"), node("create_row"), node("notify"), node("connector")])).max(MAX_NODES),
  edges: z.array(edgeSchema).max(MAX_NODES * 2),
});
export type WorkflowGraph = z.infer<typeof workflowGraphSchema>;
export type WorkflowNode = WorkflowGraph["nodes"][number];

export type GraphProblem = { /** "" for a problem of the whole graph. */ nodeId: string; message: string };

function needsRow({ type, config }: DraftGraph["nodes"][number]) {
  const c = config as { kind?: string; assignee?: { kind?: string }; recipients?: { rowClient?: boolean; personProps?: unknown[] } };
  if (type === "condition" || type === "update_row") return true;
  if (type === "wait") return c.kind === "until";
  if (type === "approval") return c.assignee?.kind === "field";
  return type === "notify" && (!!c.recipients?.rowClient || !!c.recipients?.personProps?.length);
}

/** A condition with no rule would let every row through. */
const hasRule = (f: unknown): boolean => {
  const children = (f as { children?: unknown[] }).children;
  return children ? children.some(hasRule) : true;
};

/** Everything that stops a graph from being published. Each node has at most one next step (a condition or approval: one per branch). */
export function graphProblems(graph: DraftGraph | WorkflowGraph): GraphProblem[] {
  const out: GraphProblem[] = [];
  const add = (nodeId: string, message: string) => out.push({ nodeId, message });
  const nodes = new Map<string, DraftGraph["nodes"][number]>();
  for (const n of graph.nodes as DraftGraph["nodes"]) {
    if (nodes.has(n.id)) add(n.id, "Two steps have the same id.");
    nodes.set(n.id, n);
    if (!NODE_CONFIG_SCHEMAS[n.type].safeParse(n.config).success) add(n.id, "Finish setting up this step.");
    else if (n.type === "condition" && !hasRule((n.config as { filter: unknown }).filter)) add(n.id, "Add a rule to this condition.");
  }
  if (graph.nodes.length > MAX_NODES) add("", `A workflow can have at most ${MAX_NODES} steps.`);
  const triggers = [...nodes.values()].filter((n) => n.type === "trigger");
  if (!triggers.length) add("", "Add a trigger.");
  for (const extra of triggers.slice(1)) add(extra.id, "A workflow has one trigger.");

  // A schedule starts a run with no row (a create_row step does not give it one).
  if (triggers[0]?.config.kind === "schedule") for (const n of nodes.values()) if (needsRow(n)) add(n.id, "This step needs a row.");

  const next = new Map<string, string[]>();
  const taken = new Set<string>();
  for (const e of graph.edges) {
    const from = nodes.get(e.from);
    const to = nodes.get(e.to);
    if (!from || !to) {
      add(from?.id ?? to?.id ?? "", "A line points to a step that is gone.");
      continue;
    }
    if (to.type === "trigger") add(to.id, "Nothing can lead into the trigger.");
    const allowed = NODE_BRANCHES[from.type];
    if (allowed ? !e.branch || !allowed.includes(e.branch) : e.branch) add(from.id, "This line has the wrong branch.");
    const slot = `${from.id}:${e.branch ?? ""}`;
    if (taken.has(slot)) add(from.id, "Only one step can follow here.");
    taken.add(slot);
    next.set(from.id, [...(next.get(from.id) ?? []), to.id]);
  }

  // Depth-first: a step met again while still on the path closes a loop.
  const state = new Map<string, "open" | "done">();
  const walk = (at: string) => {
    state.set(at, "open");
    for (const to of next.get(at) ?? []) {
      if (state.get(to) === "open") add(to, "The steps go round in a circle.");
      else if (!state.has(to)) walk(to);
    }
    state.set(at, "done");
  };
  if (triggers[0]) walk(triggers[0].id);
  const reached = new Set(state.keys());
  for (const n of nodes.values()) if (!state.has(n.id)) walk(n.id); // loops among unconnected steps
  if (triggers[0]) for (const n of nodes.values()) if (!reached.has(n.id) && n.type !== "trigger") add(n.id, "Connect this step.");
  return out;
}
