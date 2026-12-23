/*
 * 7.9 AU-13: one step of a run. Loaded by the collab process: no "server-only" import.
 *
 * A step is claimed (attempts + 1, leased), does its work, and is saved with the queueing of the next one in ONE transaction,
 * fenced by `attempts`: a process that was overtaken saves nothing. A step that writes a row saves itself inside the write
 * (writeRow's `also`). Telling people is deduped by the step id. A Slack message can't be deduped, so it is marked before it is
 * sent: a step found marked is not sent again on its own.
 */
import { createHash } from "node:crypto";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { isOwnIncoming } from "../../lib/automations/links";
import { canManageOrg } from "../../lib/org";
import { renderTemplate, templateFields, type NodeConfig, type WorkflowGraph, type WorkflowNode } from "../../lib/automations/types";
import { REGISTRY, textOf } from "../../lib/props/registry";
import type { Prop } from "../../lib/props/types";
import { translator } from "../../i18n/translator";
import { accessNow } from "../access-sql";
import { deliverAlert, slackDeps } from "../automations/deliver";
import { judgeRule, loadTable, type Judge, type Snapshot, type Table } from "../automations/judge";
import { currentRow, resolveRecipients } from "../automations/recipients";
import { writeRow, RowWriteError, type Tx } from "../automations/rows";
import { alreadyTold } from "../row-told";
import { fireAt } from "../automations/rules";
import { activeConnection } from "../connectors/connections";
import { db, schema } from "../db";
import { hiddenForAudience } from "../hidden-props";
import { notify } from "../notify";
import { writeAudit } from "../audit-write";
import { postSlack } from "../connectors/slack";

const { users, webhookDeliveries, webhookEndpoints, workflowRuns, workflows, workflowSteps } = schema;
const say = translator(undefined, "events");

export type Step = typeof workflowSteps.$inferSelect;
export type Run = typeof workflowRuns.$inferSelect;
export type Workflow = typeof workflows.$inferSelect;
export type Version = typeof schema.workflowVersions.$inferSelect;

/** Set by tests only: die around the save of a step, or right after its outside effect. */
export const testHooks: { beforeCommit?: (s: Step) => unknown; afterCommit?: (s: Step) => unknown; afterEffect?: (s: Step) => unknown } = {};

/** Another process has the step now, or the run was stopped: nothing is saved. */
export class Overtaken extends Error {}
/** Trying again would not help. `stop`: the workflow itself can't go on and is paused. */
export class StepFail extends Error {
  constructor(message: string, readonly stop = false) {
    super(message);
  }
}
/** Values are still being worked out: the step comes back, and it doesn't count as a try. */
export class Later extends Error {}

/* ---------------------------------------------------------------- people */

/** Who a run acts as: still an active Owner or Admin of this organisation, or nobody. */
export async function actorFor(workspaceId: string, userId: string | null) {
  if (!userId) return null;
  const [u] = await db.select().from(users).where(and(eq(users.id, userId), eq(users.workspaceId, workspaceId)));
  return u?.active && !u.removedAt && canManageOrg(u.role) ? u : null;
}

export const canOpen = async (userId: string, pageId: string) => {
  const a = await accessNow(db.$client, userId, pageId);
  return a.personOk && a.pageKnown && !a.trashed && a.level !== null;
};

export const admins = (workspaceId: string) => db.select({ id: users.id }).from(users).where(and(eq(users.workspaceId, workspaceId), inArray(users.role, ["owner", "admin"]), eq(users.active, true), isNull(users.removedAt)));

/** Pauses a workflow that can't go on and tells its publisher, or the Admins when they are gone. */
export async function stopWorkflow(wf: Workflow, reason: string): Promise<void> {
  if (wf.status !== "active") return;
  const publisher = await actorFor(wf.workspaceId, wf.createdBy);
  // Told first, stopped second: a crash between repeats the notice, which its sourceId swallows.
  for (const u of publisher ? [publisher] : await admins(wf.workspaceId))
    await notify(db.$client, { workspaceId: wf.workspaceId, userId: u.id, event: "workflow.broken", sourceId: `workflow-broken:${wf.id}:${wf.updatedAt.getTime()}`, actorLabel: wf.name, title: wf.name, detail: { message: reason }, params: { workflow_id: wf.id } });
  await db.transaction(async (tx) => {
    const [done] = await tx.update(workflows).set({ status: "paused", updatedAt: new Date() }).where(and(eq(workflows.id, wf.id), eq(workflows.status, "active"))).returning({ id: workflows.id });
    if (done) await writeAudit(tx, { workspaceId: wf.workspaceId, actorId: null, action: "workflow.stopped", targetType: "workflow", targetId: wf.id, targetLabel: wf.name, detail: { reason } });
  });
}

/* ---------------------------------------------------------------- saving */

export type Ctx = { step: Step; run: Run; wf: Workflow; version: Version; node: WorkflowNode; graph: WorkflowGraph; now: Date };

/** The step, only while this claim still holds it. */
const mine = (s: Step) => and(eq(workflowSteps.id, s.id), eq(workflowSteps.attempts, s.attempts), eq(workflowSteps.status, "running"));

async function lockRun(tx: Tx, runId: string) {
  const [r] = await tx.select({ status: workflowRuns.status }).from(workflowRuns).where(eq(workflowRuns.id, runId)).for("update");
  if (r?.status !== "running" && r?.status !== "waiting") throw new Overtaken();
}

/** Saves a fenced change to the claimed step. */
export async function keep(q: Tx | typeof db, step: Step, set: Partial<typeof workflowSteps.$inferInsert>) {
  const [row] = await q.update(workflowSteps).set(set).where(mine(step)).returning({ id: workflowSteps.id });
  if (!row) throw new Overtaken();
}

/** Queues what follows this node's branch, or finishes the run. The caller holds the run's row lock. */
export async function advance(tx: Tx, o: { workspaceId: string; runId: string; graph: WorkflowGraph; nodeId: string; branch?: string; now: Date }) {
  const next = o.graph.edges.find((e) => e.from === o.nodeId && e.branch === o.branch);
  if (!next) return void (await tx.update(workflowRuns).set({ status: "done", finishedAt: o.now, error: null }).where(eq(workflowRuns.id, o.runId)));
  await tx.insert(workflowSteps).values({ workspaceId: o.workspaceId, runId: o.runId, nodeId: next.to, status: "queued", nextAt: o.now }).onConflictDoNothing();
  await tx.update(workflowRuns).set({ status: "running" }).where(eq(workflowRuns.id, o.runId));
}

async function commit(tx: Tx, c: Ctx, output: Record<string, unknown>, branch?: string) {
  await lockRun(tx, c.run.id);
  await testHooks.beforeCommit?.(c.step);
  await keep(tx, c.step, { status: "done", output, error: null, nextAt: null, resumeAt: null, updatedAt: c.now });
  await advance(tx, { workspaceId: c.run.workspaceId, runId: c.run.id, graph: c.graph, nodeId: c.step.nodeId, branch, now: c.now });
}

const done = async (c: Ctx, output: Record<string, unknown>, branch?: string) => {
  await db.transaction((tx) => commit(tx, c, output, branch));
};

/* ---------------------------------------------------------------- reading */

/** The table and the run's row as they are now, for a step that needs them. The publisher must still be able to open the row. */
async function rowNow(c: Ctx, actorId: string): Promise<{ table: Table; row: Snapshot }> {
  const tableId = (c.graph.nodes.find((n) => n.type === "trigger")!.config as { tableId?: string }).tableId;
  if (!c.run.rowId || !tableId) throw new StepFail("This step needs a row.", true);
  const table = await loadTable(c.run.workspaceId, tableId);
  if (!table) throw new StepFail("The table is gone or in Trash.", true);
  const row = await currentRow(c.run.workspaceId, table.id, c.run.rowId);
  if (!row) throw new StepFail("The row was deleted.");
  if (!(await canOpen(actorId, row.id))) throw new StepFail("The person who published this workflow can't open the row.", true);
  return { table, row };
}

/** {row.title} and {field:Name}, from the columns in `props`. */
function filler(table: Table | null, row: Snapshot | null, people: Map<string, { name: string }>, props = table?.props ?? []) {
  return (text: string) => {
    const fields: Record<string, string> = {};
    if (table && row)
      for (const name of templateFields(text)) {
        const p = props.find((x) => x.name === name);
        if (!p) continue;
        const v = REGISTRY[p.type].read(row, p) as unknown;
        fields[name] = v && typeof v === "object" && "error" in v ? "" : textOf(p, v, { people, timeZone: table.timeZone, now: new Date() });
      }
    return renderTemplate(text, { rowTitle: row?.title ?? "", fields });
  };
}

const peopleOf = async (workspaceId: string) => new Map((await db.select({ id: users.id, name: users.name }).from(users).where(eq(users.workspaceId, workspaceId))).map((u) => [u.id, u]));

/** The run's row and table when it has them (a schedule run has none). */
async function maybeRow(c: Ctx, actorId: string) {
  return c.run.rowId ? rowNow(c, actorId) : { table: null, row: null };
}

/** The values of update_row and create_row, their text filled in. A column that is gone stops the workflow. */
function filled(target: Table, values: Record<string, unknown>, fill: (t: string) => string) {
  const out: Record<string, unknown> = {};
  for (const [id, v] of Object.entries(values)) {
    if (!target.props.some((p) => p.id === id)) throw new StepFail("A column this workflow writes to was deleted.", true);
    out[id] = typeof v === "string" ? fill(v) : v;
  }
  return out;
}

/** Who a rule-like question is asked for: judge.ts wants a trigger column, and the title column is always there. */
const asRule = (c: Ctx, tableId: string, props: Prop[], actorId: string, extra: { filter?: unknown; recipients?: unknown }) => ({
  workspaceId: c.run.workspaceId,
  tableId,
  scope: "table" as const,
  createdBy: actorId,
  recipients: (extra.recipients ?? {}) as never,
  filter: (extra.filter ?? null) as never,
  triggerKind: "field_changed_to" as const,
  triggerConfig: { propId: props.find((p) => p.type === "title")?.id ?? props[0]?.id },
});

/** Does the row match the condition? Fails closed: a condition that can't be applied as saved stops the workflow. */
export async function holdsCondition(c: Ctx, actorId: string, filter: unknown): Promise<boolean> {
  const { table, row } = await rowNow(c, actorId);
  const judged = await judgeRule(asRule(c, table.id, table.props, actorId, { filter }));
  if (judged?.wait) throw new Later();
  if (!judged?.judge) throw new StepFail(`A condition can't be applied: ${judged?.broken ?? "the table is gone."}`, true);
  return judged.judge.matches(row, { id: actorId });
}

/* ---------------------------------------------------------------- waiting */

const RECHECK_MS = 24 * 3600_000;

async function until(c: Ctx, cfg: NodeConfig<"wait">, actorId: string): Promise<Date> {
  if (cfg.kind === "duration") return c.step.resumeAt ?? new Date(c.now.getTime() + cfg.amount * { minutes: 60_000, hours: 3600_000, days: 86_400_000 }[cfg.unit]);
  const { table, row } = await rowNow(c, actorId);
  if (table.props.find((p) => p.id === cfg.propId)?.type !== "date") throw new StepFail("The date column this waits for is gone.", true);
  const due = fireAt(row.props[cfg.propId], cfg.offsetDays ?? 0, cfg.at ?? "09:00", table.timeZone);
  if (!due) throw new StepFail("The date this waits for is empty.");
  return due.at;
}

async function wait(c: Ctx, actorId: string) {
  const cfg = c.node.config as NodeConfig<"wait">;
  const at = await until(c, cfg, actorId);
  if (at.getTime() <= c.now.getTime()) return done(c, { resumedAt: c.now.toISOString() });
  // A date may be moved while we wait: a change to the row wakes it (engine.ts), and once a day it is read anyway.
  const next = cfg.kind === "until" ? new Date(Math.min(at.getTime(), c.now.getTime() + RECHECK_MS)) : at;
  await db.transaction(async (tx) => {
    await lockRun(tx, c.run.id);
    await keep(tx, c.step, { status: "waiting", resumeAt: at, nextAt: next, attempts: 0, error: null, updatedAt: c.now });
    await tx.update(workflowRuns).set({ status: "waiting" }).where(eq(workflowRuns.id, c.run.id));
  });
}

/* ---------------------------------------------------------------- writing */

const source = (wf: Workflow) => ({ kind: "workflow" as const, id: wf.id, label: wf.name });

async function write(input: Parameters<typeof writeRow>[0]) {
  try {
    return await writeRow(input);
  } catch (e) {
    if (e instanceof RowWriteError) throw new StepFail(e.message);
    throw e;
  }
}

async function updateRow(c: Ctx, actorId: string) {
  const cfg = c.node.config as NodeConfig<"update_row">;
  const { table, row } = await rowNow(c, actorId);
  const fill = filler(table, row, await peopleOf(c.run.workspaceId));
  await write({
    workspaceId: c.run.workspaceId, tableId: table.id, actorId, source: source(c.wf), rowId: row.id,
    ...(cfg.title ? { title: fill(cfg.title) } : {}),
    values: filled(table, cfg.values, fill),
    also: (tx) => commit(tx, c, { rowId: row.id }),
  });
}

async function createRow(c: Ctx, actorId: string) {
  const cfg = c.node.config as NodeConfig<"create_row">;
  const { table, row } = await maybeRow(c, actorId);
  const target = await loadTable(c.run.workspaceId, cfg.tableId);
  if (!target) throw new StepFail("The table to add to is gone or in Trash.", true);
  const fill = filler(table, row, await peopleOf(c.run.workspaceId));
  await write({
    workspaceId: c.run.workspaceId, tableId: target.id, actorId, source: source(c.wf),
    title: fill(cfg.title),
    values: filled(target, cfg.values, fill),
    also: (tx, made) => commit(tx, c, { rowId: made.rowId }),
  });
}

/* ---------------------------------------------------------------- approval */

/** What the approver saw: a later change to the row asks them to look again. */
export const rowVersion = (row: { title: string; props: unknown; computed: unknown }) => createHash("sha256").update(JSON.stringify([row.title, row.props, row.computed])).digest("hex").slice(0, 32);

/** The person an approval step asks: active, of this organisation, not a client. */
export async function approver(workspaceId: string, userId: unknown) {
  if (typeof userId !== "string" || !/^[0-9a-f-]{36}$/i.test(userId)) return null;
  const [u] = await db.select().from(users).where(and(eq(users.id, userId), eq(users.workspaceId, workspaceId)));
  return u?.active && !u.removedAt && u.role !== "guest" ? u : null;
}

async function approval(c: Ctx, actorId: string) {
  const cfg = c.node.config as NodeConfig<"approval">;
  const { table, row } = await maybeRow(c, actorId);
  // A task already made names the person: ask them, even if the person column has changed since.
  const cell = c.step.taskRowId && c.step.assigneeId ? c.step.assigneeId : cfg.assignee.kind === "user" ? cfg.assignee.userId : [row?.props[cfg.assignee.propId]].flat()[0];
  const person = await approver(c.run.workspaceId, cell);
  if (!person) throw new StepFail("There is nobody to approve this.");
  if (row && !(await canOpen(person.id, row.id))) throw new StepFail(`${person.name} can't open the row, so they can't approve it.`);

  let taskRowId = c.step.taskRowId;
  if (!taskRowId) {
    const tasks = await loadTable(c.run.workspaceId, cfg.taskTableId);
    const who = tasks?.props.find((p) => p.type === "person");
    if (!tasks || !who) throw new StepFail("The task table is gone or has no person column.", true);
    const fill = filler(table, row, await peopleOf(c.run.workspaceId));
    const made = await write({
      workspaceId: c.run.workspaceId, tableId: tasks.id, actorId, source: source(c.wf), title: fill(cfg.title),
      values: { [who.id]: [person.id] },
      // The task is recorded with the step, so it is made once.
      also: async (tx, { rowId }) => {
        await lockRun(tx, c.run.id);
        await keep(tx, c.step, { taskRowId: rowId, assigneeId: person.id, input: { asked: row ? rowVersion(row) : null } });
        // The approval notice below is the one they get for this task.
        await alreadyTold(tx, { rowId, propId: who.id, userId: person.id });
      },
    });
    taskRowId = made.rowId;
  }
  await notify(db.$client, {
    workspaceId: c.run.workspaceId, userId: person.id, event: "workflow.approval", sourceId: `approval:${c.step.id}`, actorLabel: c.wf.name,
    pageId: (await canOpen(person.id, taskRowId)) ? taskRowId : null, title: row?.title ?? c.wf.name, params: { step_id: c.step.id },
  });
  await db.transaction(async (tx) => {
    await lockRun(tx, c.run.id);
    await testHooks.beforeCommit?.(c.step);
    await keep(tx, c.step, { status: "waiting", assigneeId: person.id, nextAt: null, error: null, updatedAt: c.now });
    await tx.update(workflowRuns).set({ status: "waiting" }).where(eq(workflowRuns.id, c.run.id));
  });
}

/* ---------------------------------------------------------------- telling */

/** Marked before a message goes to Slack, which can't be asked twice safely. */
const sending = (c: Ctx) => keep(db, c.step, { input: { ...(c.step.input ?? {}), sending: true } });
const MAYBE_SENT = "The Slack message may already have been sent. Check Slack before you retry.";

async function tell(c: Ctx, actorId: string) {
  const cfg = c.node.config as NodeConfig<"notify">;
  const marked = Boolean((c.step.input as { sending?: boolean } | null)?.sending);
  const toSlack = cfg.channels.includes("slack");
  const { table, row } = await maybeRow(c, actorId);
  let told = 0;
  let note: string | null = null;
  if (table && row) {
    const judged = await judgeRule(asRule(c, table.id, table.props, actorId, { recipients: cfg.recipients }));
    if (judged?.wait) throw new Later();
    if (!judged?.judge) throw new StepFail(judged?.broken ?? "The table is gone.", true);
    const subject = { workspaceId: c.run.workspaceId, tableId: table.id, rowId: row.id, before: null, after: row, actorId: null };
    const rule = { ...asRule(c, table.id, table.props, actorId, { recipients: cfg.recipients }), id: null };
    const people = await resolveRecipients(rule, subject, judged.judge as Judge);
    if (toSlack && !marked) await sending(c);
    ({ told, note } = await deliverAlert(
      { workspaceId: c.run.workspaceId, name: c.wf.name, subjects: [subject], channels: cfg.channels, slackTarget: cfg.slackTarget, template: cfg.message, key: c.step.id, skipSlack: marked, createdBy: actorId },
      people,
    ));
  } else {
    // No row: the people and roles named, with the message as written.
    const all = await db.select({ id: users.id, role: users.role }).from(users).where(and(eq(users.workspaceId, c.run.workspaceId), eq(users.active, true), isNull(users.removedAt)));
    const r = cfg.recipients;
    const text = filler(null, null, new Map())(cfg.message);
    if (toSlack && !marked) await sending(c);
    if (toSlack && cfg.slackTarget?.kind === "channel" && !marked) await postSlack(c.run.workspaceId, { channelId: cfg.slackTarget.channelId }, { text: `${c.wf.name}: ${text}`, url: "/inbox" }, slackDeps.pinned);
    const only = cfg.channels.filter((x): x is "push" | "email" => x === "push" || x === "email");
    for (const u of all) {
      if (u.role === "guest" || !(r.userIds?.includes(u.id) || (r.roles as string[] | undefined)?.includes(u.role))) continue;
      if (toSlack && cfg.slackTarget?.kind === "dm" && !marked) await postSlack(c.run.workspaceId, { userId: u.id }, { text: `${c.wf.name}: ${text}`, url: "/inbox" }, slackDeps.pinned);
      const sent = await notify(db.$client, { workspaceId: c.run.workspaceId, userId: u.id, event: "alert.fired", sourceId: `alert:${c.step.id}`, actorLabel: c.wf.name, title: c.wf.name, detail: { message: text }, channels: only });
      if (sent.ok || sent.skipped === "duplicate") told++;
    }
  }
  if (marked) note = [note, MAYBE_SENT].filter(Boolean).join(" ");
  await testHooks.afterEffect?.(c.step);
  await done(c, { told, ...(note ? { note } : {}) });
}

/* -------------------------------------------------------------- connectors */

async function slack(c: Ctx, actorId: string, cfg: { channelId: string; message: string }) {
  if ((c.step.input as { sending?: boolean } | null)?.sending) throw new StepFail(MAYBE_SENT);
  if (!(await activeConnection(c.run.workspaceId, "slack"))) throw new StepFail("Slack isn't connected.");
  const { table, row } = await maybeRow(c, actorId);
  await sending(c);
  let posted = false;
  let note: string | null = null;
  if (table && row) {
    // deliver.ts posts only what every Member and Guest may see of a row the publisher can open.
    const subject = { workspaceId: c.run.workspaceId, tableId: table.id, rowId: row.id, before: null, after: row, actorId: null };
    note = (await deliverAlert({ workspaceId: c.run.workspaceId, name: c.wf.name, subjects: [subject], channels: ["slack"], slackTarget: { kind: "channel", channelId: cfg.channelId }, template: cfg.message, key: c.step.id, createdBy: actorId, onSlack: async () => void (posted = true) }, [])).note;
  } else posted = (await postSlack(c.run.workspaceId, { channelId: cfg.channelId }, { text: `${c.wf.name}: ${filler(null, null, new Map())(cfg.message)}`, url: "/inbox" }, slackDeps.pinned)).ok;
  await testHooks.afterEffect?.(c.step);
  if (!posted) throw new StepFail(note ?? say("alertNote.slackFailed"));
  await done(c, { posted: true });
}

async function webhook(c: Ctx, actorId: string, endpointId: string) {
  const [to] = await db.select().from(webhookEndpoints).where(and(eq(webhookEndpoints.id, endpointId), eq(webhookEndpoints.workspaceId, c.run.workspaceId), eq(webhookEndpoints.direction, "out")));
  if (!to || to.status !== "active") throw new StepFail("The webhook address is paused or gone.", !to);
  if (isOwnIncoming(to.url ?? "")) throw new StepFail("This webhook address leads back into this app.", true);
  const { table, row } = await maybeRow(c, actorId);
  if (table && !to.tableIds.includes(table.id)) throw new StepFail("This webhook address no longer covers the table.", true);
  // The same columns a row webhook sends: none hidden from Members.
  const hidden = table ? await hiddenForAudience("member", c.run.workspaceId, table.id) : new Set<string>();
  const fields = table && row ? table.props.filter((p) => !hidden.has(p.id) && (row.props[p.id] ?? row.computed[p.id]) !== undefined).map((p) => ({ id: p.id, name: p.name, type: p.type, value: row.props[p.id] ?? row.computed[p.id] })) : [];
  const payload = {
    id: c.step.id, event: "workflow", at: c.now.toISOString(), source: { kind: "workflow", label: c.wf.name },
    ...(table && row ? { table: { id: table.id, name: table.title }, row: { id: row.id, title: row.title, fields } } : {}),
  };
  await db.transaction(async (tx) => {
    // One delivery per step: the step id is its event id.
    await tx.insert(webhookDeliveries).values({ workspaceId: c.run.workspaceId, endpointId: to.id, eventId: c.step.id, event: "workflow", rowId: row?.id ?? null, payload, nextAt: c.now }).onConflictDoNothing();
    await commit(tx, c, { queued: true });
  });
}

/* ------------------------------------------------------------------ runner */

export async function execute(c: Ctx): Promise<void> {
  const actor = await actorFor(c.run.workspaceId, c.version.publishedBy);
  if (!actor) throw new StepFail("The person who published this workflow is no longer an active Owner or Admin.", true);
  switch (c.node.type) {
    case "trigger": return done(c, {});
    case "condition": {
      const yes = await holdsCondition(c, actor.id, (c.node.config as NodeConfig<"condition">).filter);
      return done(c, { matched: yes }, yes ? "yes" : "no");
    }
    case "wait": return wait(c, actor.id);
    case "approval": return approval(c, actor.id);
    case "update_row": return updateRow(c, actor.id);
    case "create_row": return createRow(c, actor.id);
    case "notify": return tell(c, actor.id);
    case "connector": {
      const cfg = c.node.config as NodeConfig<"connector">;
      return cfg.connector === "slack" ? slack(c, actor.id, cfg) : webhook(c, actor.id, cfg.endpointId);
    }
  }
}
