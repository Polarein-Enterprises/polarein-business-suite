"use server";
/*
 * 7.9 AU-13: workflows. Owners and Admins build and publish; saving a version needs full access to every table it names, and
 * its runs act as the person who published it. Approvals are answered by the person asked (workflows/approvals.ts), whatever
 * their role. Every export opens with getCurrentUser, and everything is looked up inside the person's organisation.
 */
import { and, asc, desc, eq, inArray, isNull, max, ne, sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import { z } from "zod";
import { draftGraphSchema, graphProblems, templateFields, workflowGraphSchema, type DraftGraph, type GraphProblem, type NodeConfig, type WorkflowGraph, type WorkflowNode, type WorkflowTrigger } from "@/lib/automations/types";
import { isOwnIncoming } from "@/lib/automations/links";
import { ACTOR_TYPES } from "@/lib/props/more";
import { REGISTRY } from "@/lib/props/registry";
import type { Prop } from "@/lib/props/types";
import { stampFilter } from "@/lib/views/exact";
import { defaultSpec, validateViewSpec, type FilterGroup } from "@/lib/views/spec";
import { canManageOrg } from "@/lib/org";
import { atLeast } from "@/lib/access";
import { writeAudit } from "./audit-write";
import { loadTable, type Table } from "./automations/judge";
import type { Tx } from "./automations/rows";
import { currentRow } from "./automations/recipients";
import { activeConnection } from "./connectors/connections";
import { listSlackChannels } from "./connectors/slack";
import { db, schema } from "./db";
import { limitProblem } from "./limit-problem";
import { AppError, pageAccess, requirePage } from "./pages";
import { getCurrentUser, type CurrentUser } from "./session";
import { approvalsFor, decide, NoApproval, readApproval, RowChanged } from "./workflows/approvals";
import { nextOccurrence, wakeParked, wakeWaits, zoneOf } from "./workflows/engine";
import { actorFor, approver, canOpen, holdsCondition, Later, StepFail, type Ctx } from "./workflows/steps";

const { databaseForms, databaseViews, pages, users, webhookEndpoints, workflowRuns, workflows, workflowSteps, workflowVersions, auditLog } = schema;

/** An organisation with more workflows than this has a different problem. */
const MAX_WORKFLOWS = 100;

type Result<T = unknown> = { ok: true; data: T } | { ok: false; error: string; problems?: GraphProblem[] };

class Problems extends AppError {
  constructor(readonly problems: GraphProblem[]) {
    super("VALIDATION", problems[0].message);
  }
}

async function run<T>(fn: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (e) {
    if (e instanceof Problems) return { ok: false, error: e.message, problems: e.problems };
    if (e instanceof AppError || e instanceof NoApproval || e instanceof RowChanged || e instanceof StepFail) return { ok: false, error: e.message };
    if (e instanceof z.ZodError) return { ok: false, error: "Check the details and try again." };
    if (e instanceof Later) return { ok: false, error: "The table is still working out its values. Try again shortly." };
    throw e;
  }
}

const fail = (message: string, nodeId = ""): never => {
  throw new Problems([{ nodeId, message }]);
};
const GONE = () => new AppError("NOT_FOUND", "That workflow no longer exists.");
const RUN_GONE = () => new AppError("NOT_FOUND", "That run no longer exists.");
const id = (v: unknown) => {
  const got = z.uuid().safeParse(v);
  if (!got.success) throw GONE();
  return got.data;
};

async function requireManager(): Promise<CurrentUser> {
  const me = await getCurrentUser();
  if (!canManageOrg(me.role)) throw new AppError("FORBIDDEN", "Only owners and admins can manage workflows.");
  return me;
}
async function mine(me: CurrentUser, workflowId: unknown) {
  const [wf] = await db.select().from(workflows).where(and(eq(workflows.id, id(workflowId)), eq(workflows.workspaceId, me.workspaceId)));
  if (!wf) throw GONE();
  return wf;
}
type Workflow = Awaited<ReturnType<typeof mine>>;

const audit = (q: Parameters<typeof writeAudit>[0], me: CurrentUser, action: string, wf: Pick<Workflow, "id" | "name">, detail?: Record<string, unknown>) =>
  writeAudit(q, { workspaceId: me.workspaceId, actorId: me.id, actorLabel: me.name, action: `workflow.${action}`, targetType: "workflow", targetId: wf.id, targetLabel: wf.name, detail });

/* ---------------------------------------------------------------- reading */

/** Why a paused workflow was stopped by the system, if it was the last thing that happened to it. */
async function stoppedBecause(wf: Workflow): Promise<string | null> {
  if (wf.status !== "paused") return null;
  const [last] = await db
    .select({ action: auditLog.action, detail: auditLog.detail })
    .from(auditLog)
    // A rename or an edit since doesn't hide why it was stopped.
    .where(and(eq(auditLog.workspaceId, wf.workspaceId), eq(auditLog.targetId, wf.id), inArray(auditLog.action, ["workflow.stopped", "workflow.resumed", "workflow.published", "workflow.paused"])))
    .orderBy(desc(auditLog.createdAt))
    .limit(1);
  return last?.action === "workflow.stopped" ? String((last.detail as { reason?: unknown }).reason ?? "") : null;
}

const summary = async (wf: Workflow) => ({
  id: wf.id, name: wf.name, status: wf.status, published: Boolean(wf.publishedVersionId), triggerKind: wf.triggerKind, triggerTableId: wf.triggerTableId,
  nextRunAt: wf.triggerKind === "schedule" ? (wf.nextRunAt?.toISOString() ?? null) : null, stopped: await stoppedBecause(wf), updatedAt: wf.updatedAt.toISOString(),
});

export async function listWorkflows() {
  return run(async () => {
    const me = await requireManager();
    const list = await db.select().from(workflows).where(eq(workflows.workspaceId, me.workspaceId)).orderBy(desc(workflows.createdAt));
    return Promise.all(list.map(summary));
  });
}

/** What a graph does, without where its boxes are drawn: the same text for the same workflow. */
const meaning = (graph: unknown) => {
  const got = workflowGraphSchema.safeParse(graph);
  if (!got.success) return null;
  const sorted = (v: unknown): unknown => (Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, sorted(x)])) : v);
  const nodes = got.data.nodes.map((n) => ({ id: n.id, type: n.type, config: n.config })).sort((a, b) => a.id.localeCompare(b.id));
  const edges = got.data.edges.map((e) => `${e.from}>${e.branch ?? ""}>${e.to}`).sort();
  return JSON.stringify(sorted({ nodes, edges }));
};

/** Is there anything Publish would change: an edited draft, or a version whose publisher can no longer run it. */
async function hasNews(wf: Workflow) {
  const [version] = wf.publishedVersionId ? await db.select().from(workflowVersions).where(eq(workflowVersions.id, wf.publishedVersionId)) : [];
  if (!version || !(await actorFor(wf.workspaceId, version.publishedBy))) return true;
  const draft = meaning(wf.draft);
  return draft === null || draft !== meaning(version.graph);
}

/** What a builder loaded: another save since then changes it. Pausing and publishing don't. */
const revisionOf = (wf: { name: string; draft: unknown }) => createHash("sha256").update(JSON.stringify([wf.name, wf.draft])).digest("hex").slice(0, 32);

/** Locks the workflow and refuses when its draft is no longer the one the caller has. */
async function unchanged(tx: Tx, workflowId: string, revision: string | undefined) {
  const [now] = await tx.select().from(workflows).where(eq(workflows.id, workflowId)).for("update");
  if (!now) throw new AppError("NOT_FOUND", "That workflow doesn't exist or you don't have access to it.");
  if (revision !== undefined && revision !== revisionOf(now))
    throw new AppError("VALIDATION", "Someone else changed this workflow since you opened it. Your version is still on this screen: note what you need, then reload to see theirs.");
  return now;
}

export async function getWorkflow(workflowId: string) {
  return run(async () => {
    const wf = await mine(await requireManager(), workflowId);
    return { ...(await summary(wf)), draft: wf.draft as unknown as DraftGraph, changed: await hasNews(wf), revision: revisionOf(wf) };
  });
}

/** What the builder can choose from: only tables this person has full access to, and only this organisation's things. */
/** How many tables the builder lists, by title. */
const OFFERED = 200;

export async function workflowOptions() {
  return run(async () => {
    const me = await requireManager();
    const ids = await db.select({ id: pages.id }).from(pages).where(and(eq(pages.workspaceId, me.workspaceId), eq(pages.kind, "database"), isNull(pages.deletedAt))).orderBy(asc(pages.title)).limit(OFFERED + 1);
    const hooks = await db.select({ id: webhookEndpoints.id, name: webhookEndpoints.name, direction: webhookEndpoints.direction, target: webhookEndpoints.targetTableId, tableIds: webhookEndpoints.tableIds }).from(webhookEndpoints).where(eq(webhookEndpoints.workspaceId, me.workspaceId)).orderBy(asc(webhookEndpoints.name));
    const tables: { id: string; title: string; props: Prop[]; views: { id: string; name: string }[]; forms: { id: string; name: string }[]; incoming: { id: string; name: string }[] }[] = [];
    for (const t of ids.slice(0, OFFERED)) {
      if (!atLeast((await pageAccess(me, t.id))?.level ?? "view", "full")) continue;
      const table = await loadTable(me.workspaceId, t.id);
      if (!table) continue;
      const views = await db.select({ id: databaseViews.id, name: databaseViews.name }).from(databaseViews).where(and(eq(databaseViews.databasePageId, t.id), isNull(databaseViews.ownerId)));
      const forms = await db.select({ id: databaseForms.id, name: databaseForms.name }).from(databaseForms).where(eq(databaseForms.databasePageId, t.id));
      tables.push({ id: t.id, title: table.title, props: table.props, views, forms, incoming: hooks.filter((h) => h.direction === "in" && h.target === t.id).map((h) => ({ id: h.id, name: h.name })) });
    }
    const people = await db.select({ id: users.id, name: users.name }).from(users).where(and(eq(users.workspaceId, me.workspaceId), eq(users.active, true), ne(users.role, "guest"))).orderBy(asc(users.name));
    const slack = Boolean(await activeConnection(me.workspaceId, "slack"));
    // A Slack that can't be reached leaves the list empty; the rest of the builder still works.
    const channels = slack ? await listSlackChannels(me.workspaceId).catch(() => []) : [];
    return { tables, moreTables: ids.length > OFFERED ? OFFERED : 0, people, slack, channels: channels.map((c) => ({ id: c.id, name: c.name })), outgoing: hooks.filter((h) => h.direction === "out").map((h) => ({ id: h.id, name: h.name, tableIds: h.tableIds })) };
  });
}

/** Rows to try a workflow with: the latest of a table the person has full access to. */
export async function testRows(tableId: string) {
  return run(async () => {
    const me = await requireManager();
    const table = await ownTable(me, id(tableId));
    const list = await db.select({ id: pages.id, title: pages.title }).from(pages).where(and(eq(pages.parentId, table.id), eq(pages.workspaceId, me.workspaceId), isNull(pages.deletedAt))).orderBy(desc(pages.createdAt)).limit(100);
    const out: { id: string; title: string }[] = [];
    for (const r of list) if (await canOpen(me.id, r.id)) out.push(r);
    return out;
  });
}

/* ---------------------------------------------------------------- editing */

export async function createWorkflow(name: string) {
  return run(async () => {
    const me = await requireManager();
    const clean = z.string().trim().min(1).max(120).safeParse(name);
    if (!clean.success) throw new AppError("VALIDATION", "Name the workflow.");
    const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(workflows).where(eq(workflows.workspaceId, me.workspaceId));
    if (n >= MAX_WORKFLOWS) throw new AppError("LIMIT", `An organisation holds at most ${MAX_WORKFLOWS} workflows.`);
    return db.transaction(async (tx) => {
      const [wf] = await tx.insert(workflows).values({ workspaceId: me.workspaceId, name: clean.data, createdBy: me.id }).returning();
      await audit(tx, me, "created", wf);
      return { id: wf.id };
    });
  });
}

const conditions = (graph: DraftGraph) => graph.nodes.filter((n) => n.type === "condition");

/** A table of this organisation the person has full access to. */
async function ownTable(me: CurrentUser, tableId: string, nodeId = ""): Promise<Table> {
  const page = await requirePage(me, tableId, "full").catch(() => null);
  const table = page && page.workspaceId === me.workspaceId ? await loadTable(me.workspaceId, tableId) : null;
  return table ?? fail("You need full access to every table a workflow uses.", nodeId);
}

/** Saves what is being edited; it may be unfinished. Published runs are not touched. */
export async function saveWorkflow(workflowId: string, input: { name?: string; graph?: unknown; revision?: string }) {
  return run(async () => {
    const me = await requireManager();
    const wf = await mine(me, workflowId);
    const set: { name?: string; draft?: Record<string, unknown> } = {};
    if (input.name !== undefined) {
      const name = z.string().trim().min(1).max(120).safeParse(input.name);
      if (!name.success) throw new AppError("VALIDATION", "Name the workflow.");
      set.name = name.data;
    }
    if (input.graph !== undefined) {
      const graph = draftGraphSchema.parse(input.graph);
      // A condition remembers its columns' types, so a later retype can't quietly widen it.
      const tableId = (graph.nodes.find((n) => n.type === "trigger")?.config as { tableId?: string } | undefined)?.tableId;
      const table = tableId && z.uuid().safeParse(tableId).success ? await loadTable(me.workspaceId, tableId) : null;
      const stored = new Map(conditions(wf.draft as unknown as DraftGraph).map((n) => [n.id, n.config.filter]));
      for (const n of conditions(graph)) {
        const filter = n.config.filter as FilterGroup | undefined;
        if (table && filter && Array.isArray(filter.children)) n.config = { ...n.config, filter: stampFilter(filter, stored.get(n.id), table.props) };
      }
      set.draft = graph;
    }
    return db.transaction(async (tx) => {
      await unchanged(tx, wf.id, input.revision);
      // updatedAt is when it was last turned on, published or edited: the loop check counts from it.
      const [saved] = await tx.update(workflows).set({ ...set, updatedAt: new Date() }).where(eq(workflows.id, wf.id)).returning();
      await audit(tx, me, "updated", { id: wf.id, name: set.name ?? wf.name });
      return { revision: revisionOf(saved) };
    });
  });
}

/* --------------------------------------------------------------- checking */

/** Values a step writes: columns of the table that can be filled in, and text that names columns of the trigger's table. */
function checkValues(target: Table, from: Table | null, values: Record<string, unknown>, texts: string[], nodeId: string) {
  for (const [propId, v] of Object.entries(values)) {
    const p = target.props.find((x) => x.id === propId) ?? fail("That column isn't in the table.", nodeId);
    if (p.type === "relation" || p.type === "title" || ACTOR_TYPES.has(p.type) || !REGISTRY[p.type].editable) fail(`${p.name} can't be filled in automatically.`, nodeId);
    if (typeof v === "string") texts.push(v);
  }
  checkTexts(from, texts, nodeId);
}
function checkTexts(from: Table | null, texts: (string | undefined)[], nodeId: string) {
  const names = new Set(from?.props.map((p) => p.name) ?? []);
  const unknown = texts.flatMap((t) => templateFields(t ?? "")).find((n) => !names.has(n));
  if (unknown !== undefined) fail(`No column is called ${unknown}.`, nodeId);
}

const column = (table: Table, propId: string, nodeId: string): Prop => table.props.find((p) => p.id === propId) ?? fail("That column isn't in the table.", nodeId);

async function checkTrigger(me: CurrentUser, t: WorkflowTrigger, nodeId: string): Promise<Table | null> {
  if (t.kind === "schedule") return null;
  const table = await ownTable(me, t.tableId, nodeId);
  if (t.kind === "enters_view") {
    const [v] = await db.select({ owner: databaseViews.ownerId }).from(databaseViews).where(and(eq(databaseViews.id, t.viewId), eq(databaseViews.databasePageId, table.id)));
    if (!v || v.owner) fail("Choose a shared view of this table.", nodeId);
  } else if (t.kind === "form_submitted") {
    const [f] = await db.select({ id: databaseForms.id }).from(databaseForms).where(and(eq(databaseForms.id, t.formId), eq(databaseForms.databasePageId, table.id)));
    if (!f) fail("Choose a form of this table.", nodeId);
  } else if (t.kind === "webhook") {
    const [e] = await db.select({ id: webhookEndpoints.id }).from(webhookEndpoints).where(and(eq(webhookEndpoints.id, t.endpointId), eq(webhookEndpoints.workspaceId, me.workspaceId), eq(webhookEndpoints.direction, "in"), eq(webhookEndpoints.targetTableId, table.id)));
    if (!e) fail("Choose an incoming webhook that adds to this table.", nodeId);
  } else {
    const p = column(table, t.propId, nodeId);
    if (t.kind === "date_reached" && p.type !== "date") fail("Choose a date column.", nodeId);
    if (t.kind === "number_crosses")
      for (const c of [p, ...(t.ofPropId ? [column(table, t.ofPropId, nodeId)] : [])]) if (!["number", "formula", "rollup", "progress", "currency", "rating", "duration"].includes(c.type)) fail(`${c.name} doesn't hold a number.`, nodeId);
    if (t.kind === "field_changed_to" && ["select", "status", "multi_select"].includes(p.type) && !p.options.some((o) => o.id === t.value)) fail(`Choose one of the options of ${p.name}.`, nodeId);
  }
  return table;
}

/**
 * Publishing needs full access to every table the graph names. The refusal names those the person can open and only counts the
 * rest, so it tells nobody what exists.
 */
async function checkTables(me: CurrentUser, graph: WorkflowGraph) {
  const named = graph.nodes.flatMap((n) => {
    const id = n.type === "trigger" && n.config.kind !== "schedule" ? n.config.tableId : n.type === "create_row" ? n.config.tableId : n.type === "approval" ? n.config.taskTableId : null;
    return id ? [{ id, nodeId: n.id }] : [];
  });
  const open: string[] = [];
  const hidden = new Set<string>();
  let first = "";
  for (const { id: tableId, nodeId } of named) {
    const a = await pageAccess(me, tableId);
    const mine = a?.page.workspaceId === me.workspaceId && a.level ? a : null;
    if (mine && atLeast(mine.level!, "full")) continue;
    first ||= nodeId;
    if (!mine) hidden.add(tableId);
    else if (!open.includes(mine.page.title || "Untitled")) open.push(mine.page.title || "Untitled");
  }
  if (!open.length && !hidden.size) return;
  const more = hidden.size ? `${hidden.size} ${open.length ? "more " : ""}${hidden.size === 1 ? "table" : "tables"} you can't open` : "";
  fail(`You need full access to every table a workflow uses. Ask for it on ${[open.join(", "), more].filter(Boolean).join(" and ")}.`, first);
}

/** Everything a graph names exists, belongs to this organisation and may be used by this person. */
async function checkGraph(me: CurrentUser, graph: WorkflowGraph, draft: DraftGraph) {
  const start = graph.nodes.find((n) => n.type === "trigger")!;
  const trigger = start.config as WorkflowTrigger;
  await checkTables(me, graph);
  const table = await checkTrigger(me, trigger, start.id);
  const slack = async (nodeId: string) => {
    if (!(await activeConnection(me.workspaceId, "slack"))) fail("Slack isn't connected. An admin can connect it in Settings.", nodeId);
  };
  for (const node of graph.nodes) {
    if (node.type === "condition") {
      const config: { filter: FilterGroup } = node.config;
      // As saved (stamped with the column types it was made with).
      const filter = draft.nodes.find((n) => n.id === node.id)!.config.filter as FilterGroup;
      try {
        validateViewSpec({ ...defaultSpec(), filter: config.filter }, table!.props);
      } catch {
        fail("That condition isn't valid.", node.id);
      }
      if (await limitProblem(table!, { filter }, { op: "and", children: [] }, table!.props)) fail("A condition uses a column that changed or is gone. Set it again.", node.id);
      config.filter = filter;
    } else if (node.type === "wait" && node.config.kind === "until") {
      if (column(table!, node.config.propId, node.id).type !== "date") fail("Choose a date column.", node.id);
    } else if (node.type === "approval") {
      const tasks = await ownTable(me, node.config.taskTableId, node.id);
      if (!tasks.props.some((p) => p.type === "person")) fail("The task table needs a person column.", node.id);
      const a = node.config.assignee;
      if (a.kind === "user" && !(await approver(me.workspaceId, a.userId))) fail("Choose a person of this organisation to approve.", node.id);
      if (a.kind === "field" && column(table!, a.propId, node.id).type !== "person") fail("Choose a person column.", node.id);
      checkTexts(table, [node.config.title], node.id);
    } else if (node.type === "update_row") {
      checkValues(table!, table, node.config.values, [node.config.title ?? ""], node.id);
    } else if (node.type === "create_row") {
      checkValues(await ownTable(me, node.config.tableId, node.id), table, node.config.values, [node.config.title], node.id);
    } else if (node.type === "notify") {
      const r = node.config.recipients;
      for (const p of r.personProps) if (column(table!, p, node.id).type !== "person") fail("Choose a person column.", node.id);
      if (r.userIds.length) {
        const found = await db.select({ id: users.id }).from(users).where(and(eq(users.workspaceId, me.workspaceId), eq(users.active, true), inArray(users.id, r.userIds)));
        if (found.length !== new Set(r.userIds).size) fail("Choose people of this organisation.", node.id);
      }
      checkTexts(table, [node.config.message], node.id);
      if (node.config.channels.includes("slack")) await slack(node.id);
    } else if (node.type === "connector") {
      if (node.config.connector === "slack") {
        await slack(node.id);
        checkTexts(table, [node.config.message], node.id);
      } else {
        const [e] = await db.select({ tables: webhookEndpoints.tableIds, url: webhookEndpoints.url }).from(webhookEndpoints).where(and(eq(webhookEndpoints.id, node.config.endpointId), eq(webhookEndpoints.workspaceId, me.workspaceId), eq(webhookEndpoints.direction, "out")));
        if (!e || (table && !e.tables.includes(table.id))) fail("Choose an outgoing webhook that covers this table.", node.id);
        if (isOwnIncoming(e!.url ?? "")) fail("This webhook leads back into this app, which would start itself again.", node.id);
      }
    }
  }
  return { trigger, table };
}

/** The draft, complete and allowed, or the reasons it isn't. */
async function complete(me: CurrentUser, wf: Workflow) {
  const draft = draftGraphSchema.parse(wf.draft);
  const problems = graphProblems(draft);
  if (problems.length) throw new Problems(problems);
  const graph = workflowGraphSchema.parse(draft);
  return { graph, ...(await checkGraph(me, graph, draft)) };
}

/** Where a workflow starts counting from when it is turned on: nothing that came due while it was off is replayed. */
async function startsAt(workspaceId: string, trigger: WorkflowTrigger) {
  if (trigger.kind === "schedule") return nextOccurrence(trigger, new Date(), await zoneOf(workspaceId));
  return trigger.kind === "date_reached" ? new Date() : null;
}

/** Makes the draft the version new runs follow, acting as the person publishing. Runs already open keep theirs. */
/** `revision`: the draft the person is looking at; publishing another one is refused. */
export async function publishWorkflow(workflowId: string, revision?: string) {
  return run(async () => {
    const me = await requireManager();
    const wf = await mine(me, workflowId);
    const { graph, trigger } = await complete(me, wf);
    const nextRunAt = await startsAt(me.workspaceId, trigger);
    await db.transaction(async (tx) => {
      // Two publishes at once take turns for the version number; a draft saved since it was checked is not published.
      await unchanged(tx, wf.id, revision ?? revisionOf(wf));
      const [{ last }] = await tx.select({ last: max(workflowVersions.number) }).from(workflowVersions).where(eq(workflowVersions.workflowId, wf.id));
      const [version] = await tx.insert(workflowVersions).values({ workspaceId: me.workspaceId, workflowId: wf.id, number: (last ?? 0) + 1, graph, publishedBy: me.id }).returning();
      await tx
        .update(workflows)
        .set({ publishedVersionId: version.id, status: "active", triggerKind: trigger.kind, triggerTableId: trigger.kind === "schedule" ? null : trigger.tableId, triggerConfig: trigger, nextRunAt, createdBy: me.id, updatedAt: new Date() })
        .where(eq(workflows.id, wf.id));
      await audit(tx, me, "published", wf, { version: version.number });
    });
    await wakeParked(me.workspaceId, wf.id);
    await wakeWaits(me.workspaceId, sql`r.workflow_id = ${wf.id}`);
  });
}

export async function setWorkflowStatus(workflowId: string, status: "active" | "paused") {
  return run(async () => {
    const me = await requireManager();
    const wf = await mine(me, workflowId);
    const to = z.enum(["active", "paused"]).parse(status);
    if (wf.status === to) return;
    let nextRunAt: Date | null = wf.nextRunAt;
    if (to === "active") {
      const [version] = wf.publishedVersionId ? await db.select().from(workflowVersions).where(eq(workflowVersions.id, wf.publishedVersionId)) : [];
      if (!version) throw new AppError("VALIDATION", "Publish it first.");
      if (!(await actorFor(me.workspaceId, version.publishedBy))) throw new AppError("VALIDATION", "The person who published it can't run it any more. Publish it again.");
      nextRunAt = await startsAt(me.workspaceId, (version.graph as unknown as WorkflowGraph).nodes.find((n) => n.type === "trigger")!.config as WorkflowTrigger);
    }
    await db.transaction(async (tx) => {
      await tx.update(workflows).set({ status: to, nextRunAt, updatedAt: new Date() }).where(eq(workflows.id, wf.id));
      await audit(tx, me, to === "active" ? "resumed" : "paused", wf);
    });
    // Rows changed while it was paused: its waits for a date read them again.
    if (to === "active") {
      await wakeParked(me.workspaceId, wf.id);
      await wakeWaits(me.workspaceId, sql`r.workflow_id = ${wf.id}`);
    }
  });
}

export async function deleteWorkflow(workflowId: string) {
  return run(async () => {
    const me = await requireManager();
    const wf = await mine(me, workflowId);
    await db.transaction(async (tx) => {
      await tx.delete(workflows).where(eq(workflows.id, wf.id));
      await audit(tx, me, "deleted", wf);
    });
  });
}

/* ------------------------------------------------------------------- runs */

/** A row's name only for someone who can open the row. */
const titleFor = async (me: CurrentUser, rowId: string | null, context: Record<string, unknown>) => (rowId && (await canOpen(me.id, rowId)) ? String(context.title ?? "") : null);

export async function listRuns(workflowId: string) {
  return run(async () => {
    const me = await requireManager();
    const wf = await mine(me, workflowId);
    const list = await db.select().from(workflowRuns).where(eq(workflowRuns.workflowId, wf.id)).orderBy(desc(workflowRuns.startedAt)).limit(100);
    return Promise.all(list.map(async (r) => ({ id: r.id, status: r.status, startedAt: r.startedAt.toISOString(), finishedAt: r.finishedAt?.toISOString() ?? null, error: r.error, rowId: r.rowId, rowTitle: await titleFor(me, r.rowId, r.context) })));
  });
}

async function myRun(me: CurrentUser, runId: unknown) {
  const got = z.uuid().safeParse(runId);
  const [r] = got.success ? await db.select().from(workflowRuns).where(and(eq(workflowRuns.id, got.data), eq(workflowRuns.workspaceId, me.workspaceId))) : [];
  if (!r) throw RUN_GONE();
  return r;
}

export async function getRun(runId: string) {
  return run(async () => {
    const me = await requireManager();
    const r = await myRun(me, runId);
    const [version] = await db.select().from(workflowVersions).where(eq(workflowVersions.id, r.versionId));
    const steps = await db.select().from(workflowSteps).where(eq(workflowSteps.runId, r.id)).orderBy(asc(workflowSteps.createdAt), asc(workflowSteps.id));
    const asked = steps.flatMap((s) => (s.assigneeId ? [s.assigneeId] : []));
    const names = new Map(asked.length ? (await db.select({ id: users.id, name: users.name }).from(users).where(and(eq(users.workspaceId, me.workspaceId), inArray(users.id, asked)))).map((u) => [u.id, u.name]) : []);
    return {
      id: r.id, workflowId: r.workflowId, status: r.status, error: r.error, rowId: r.rowId, rowTitle: await titleFor(me, r.rowId, r.context),
      graph: version.graph as unknown as WorkflowGraph,
      steps: steps.map((s) => ({ id: s.id, nodeId: s.nodeId, status: s.status, error: s.error, attempts: s.attempts, resumeAt: s.resumeAt?.toISOString() ?? null, assigneeId: s.assigneeId, assignee: names.get(s.assigneeId ?? "") ?? null, decision: s.decision, note: (s.output as { note?: string } | null)?.note ?? null })),
    };
  });
}

export async function cancelRun(runId: string) {
  return run(async () => {
    const me = await requireManager();
    const r = await myRun(me, runId);
    const wf = await mine(me, r.workflowId);
    await db.transaction(async (tx) => {
      const [now] = await tx.select({ status: workflowRuns.status }).from(workflowRuns).where(eq(workflowRuns.id, r.id)).for("update");
      if (now?.status !== "running" && now?.status !== "waiting") throw new AppError("VALIDATION", "That run has already ended.");
      await tx.update(workflowRuns).set({ status: "cancelled", finishedAt: new Date() }).where(eq(workflowRuns.id, r.id));
      await tx.update(workflowSteps).set({ status: "skipped", nextAt: null, resumeAt: null, updatedAt: new Date() }).where(and(eq(workflowSteps.runId, r.id), inArray(workflowSteps.status, ["queued", "running", "waiting"])));
      await audit(tx, me, "run_cancelled", wf, { runId: r.id });
    });
  });
}

/** "Retry from here": the failed step runs again, and what follows it. */
export async function retryStep(stepId: string) {
  return run(async () => {
    const me = await requireManager();
    const got = z.uuid().safeParse(stepId);
    const [step] = got.success ? await db.select().from(workflowSteps).where(and(eq(workflowSteps.id, got.data), eq(workflowSteps.workspaceId, me.workspaceId))) : [];
    if (!step) throw RUN_GONE();
    const r = await myRun(me, step.runId);
    const wf = await mine(me, r.workflowId);
    if (wf.status !== "active") throw new AppError("VALIDATION", "Turn the workflow on first.");
    await db.transaction(async (tx) => {
      const [now] = await tx.select({ status: workflowRuns.status }).from(workflowRuns).where(eq(workflowRuns.id, r.id)).for("update");
      const [open] = await tx
        .update(workflowSteps)
        .set({ status: "queued", attempts: 0, error: null, input: null, output: null, resumeAt: null, nextAt: new Date(), updatedAt: new Date() })
        .where(and(eq(workflowSteps.id, step.id), eq(workflowSteps.status, "failed")))
        .returning({ id: workflowSteps.id });
      if (now?.status !== "failed" || !open) throw new AppError("VALIDATION", "Only the step that failed can be retried.");
      await tx.update(workflowRuns).set({ status: "running", error: null, finishedAt: null }).where(eq(workflowRuns.id, r.id));
      await audit(tx, me, "step_retried", wf, { runId: r.id, stepId: step.id });
    });
  });
}

/** "Test with a row": walks the draft and says what each step would do. Nothing is written or sent. */
export async function testWorkflow(workflowId: string, rowId: string) {
  return run(async () => {
    const me = await requireManager();
    const wf = await mine(me, workflowId);
    const { graph, table } = await complete(me, wf);
    const row = table && z.uuid().safeParse(rowId).success ? await currentRow(me.workspaceId, table.id, rowId) : null;
    if (table && (!row || !(await canOpen(me.id, row.id)))) throw new AppError("NOT_FOUND", "Choose a row of the table.");
    const out: { nodeId: string; outcome: "start" | "yes" | "no" | "would_wait" | "would_ask" | "would_run" }[] = [];
    let node: WorkflowNode | undefined = graph.nodes.find((n) => n.type === "trigger");
    while (node && out.length < graph.nodes.length) {
      let branch: string | undefined;
      if (node.type === "trigger") out.push({ nodeId: node.id, outcome: "start" });
      else if (node.type === "condition") {
        const ctx = { run: { workspaceId: me.workspaceId, rowId: row!.id }, graph } as unknown as Ctx;
        branch = (await holdsCondition(ctx, me.id, (node.config as NodeConfig<"condition">).filter)) ? "yes" : "no";
        out.push({ nodeId: node.id, outcome: branch as "yes" | "no" });
      } else if (node.type === "approval") {
        branch = "approved";
        out.push({ nodeId: node.id, outcome: "would_ask" });
      } else out.push({ nodeId: node.id, outcome: node.type === "wait" ? "would_wait" : "would_run" });
      const from: string = node.id;
      const next = graph.edges.find((e) => e.from === from && e.branch === branch);
      node = next && graph.nodes.find((n) => n.id === next.to);
    }
    return out;
  });
}

/* -------------------------------------------------------------- approvals */

/** What is waiting for me. */
export async function myApprovals() {
  return run(async () => approvalsFor(await getCurrentUser()));
}

export async function getApproval(stepId: string) {
  return run(async () => {
    const me = await getCurrentUser();
    if (!z.uuid().safeParse(stepId).success) throw new NoApproval();
    return readApproval(me, stepId);
  });
}

/** `seen` is the version getApproval gave: a row changed since then is looked at again first. */
export async function decideApproval(stepId: string, decision: "approved" | "rejected", seen: string) {
  return run(async () => {
    const me = await getCurrentUser();
    if (!z.uuid().safeParse(stepId).success) throw new NoApproval();
    await decide(me, stepId, z.enum(["approved", "rejected"]).parse(decision), String(seen));
  });
}
