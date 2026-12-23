/*
 * 7.9 AU-13 the workflow engine: what starts runs and moves them on. Loaded by the collab process: no "server-only" import.
 * A run keeps the version it started with and acts as the person who published that version. Unique (workflow_id, trigger_key)
 * starts it once. A change whose source is a workflow never starts one, so a workflow can't feed itself or another; a loop
 * through an outside service is held by the limit of 60 run starts a minute per workflow, the rest wait. A restored row is not
 * new. Finished runs and steps are kept 90 days. Deleted organisations and paused workflows are left alone.
 * form_submitted: a row.created whose row has an accepted form_submissions line for formId (written in the row's transaction).
 * A workflow that can't go on (access lost, a column or view gone) is paused and its publisher told (steps.ts stopWorkflow).
 */
import { and, eq, inArray, isNull, lt, sql, type SQL } from "drizzle-orm";
import type { WorkflowGraph, WorkflowTrigger } from "../../lib/automations/types";
import { addDays, dateIn } from "../../lib/views/apply";
import { parseDate } from "../../lib/props/registry";
import { zonedToUtc } from "../../lib/reminders";
import { DEFAULTS, readWorkspaceSettings } from "../../lib/appearance";
import type { RowEvent, RowSnapshot } from "../automations/events";
import { judgeRule, type Judge, type Snapshot } from "../automations/judge";
import { crossed, fireAt, holds, valueOf } from "../automations/rules";
import { db, schema } from "../db";
import { asSystem, withWorkspace } from "../db/tenant";
import { notify } from "../notify";
import { actorFor, admins, canOpen, execute, keep, Later, Overtaken, StepFail, stopWorkflow, testHooks, type Ctx, type Step, type Version, type Workflow } from "./steps";

const { databaseForms, formSubmissions, pages, webhookEndpoints, workflowRuns, workflows, workflowSteps, workflowVersions, workspaces, users } = schema;

/** A claimed step is left alone this long: a process that died only delays it. */
const LEASE_MS = 5 * 60_000;
const MAX_ATTEMPTS = 5;
const RETRY_MS = 30_000;
const PER_ORG = 100;
const PER_TICK = 500;
export const STARTS_PER_MINUTE = 60;
/** Runs for one row within an hour that mean the workflow is feeding itself. */
const LOOP_RUNS = 30;
/** Where the steps of a paused workflow are put, so the 5 s tick doesn't read them: far past any real time. */
const PARKED = "9999-01-01T00:00:00Z";
const KEEP_DAYS = 90;
/**
 * `lanes` steps run side by side, at most `perOrg` of one organisation, one at a time per run, so one slow service holds
 * nobody else; a tick waits `waitMs` for them and leaves what is slower to finish. `orphans`: approvals announced a tick.
 * A test changes these.
 */
export const pace = { lanes: 24, perOrg: 2, waitMs: 4_000, orphans: PER_TICK };

const graphOf = (v: Version) => v.graph as unknown as WorkflowGraph;
const triggerOf = (graph: WorkflowGraph) => graph.nodes.find((n) => n.type === "trigger")!;

/** What a stored failure says: no query text or values. */
function reason(e: unknown) {
  const err = e as { message?: string; name?: string };
  const text = err.message?.startsWith("Failed query") ? "The database refused the step." : (err.message ?? String(e));
  return text.split("\n")[0].slice(0, 300);
}

/* ---------------------------------------------------------------- starting */

/** One run per workflow and key, with its trigger step queued. False: it was started before. */
async function start(wf: Workflow, version: Version, key: string, rowId: string | null, context: Record<string, unknown>, now: Date, also?: (tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) => Promise<void>) {
  return db.transaction(async (tx) => {
    const [run] = await tx.insert(workflowRuns).values({ workspaceId: wf.workspaceId, workflowId: wf.id, versionId: version.id, triggerKey: key, rowId, context, startedAt: now }).onConflictDoNothing().returning({ id: workflowRuns.id });
    if (run) await tx.insert(workflowSteps).values({ workspaceId: wf.workspaceId, runId: run.id, nodeId: triggerOf(graphOf(version)).id, status: "queued", nextAt: now });
    await also?.(tx);
    return Boolean(run);
  });
}

async function published(wf: Workflow): Promise<Version | null> {
  if (!wf.publishedVersionId) return null;
  const [v] = await db.select().from(workflowVersions).where(and(eq(workflowVersions.id, wf.publishedVersionId), eq(workflowVersions.workflowId, wf.id)));
  return v ?? null;
}

/** The published version and who it acts as; a workflow with no such person is stopped. */
async function runnable(wf: Workflow) {
  const version = await published(wf);
  if (!version) return null;
  const actor = await actorFor(wf.workspaceId, version.publishedBy);
  if (!actor) {
    await stopWorkflow(wf, "The person who published this workflow is no longer an active Owner or Admin.");
    return null;
  }
  return { version, actor, trigger: triggerOf(graphOf(version)).config as WorkflowTrigger };
}

/** The same judgement an alert rule with this trigger would make, read by the publisher. Null: nothing to start now. */
async function judged(wf: Workflow, trigger: WorkflowTrigger, actorId: string): Promise<{ judge?: Judge; wait?: boolean }> {
  const got = await judgeRule({
    workspaceId: wf.workspaceId, tableId: wf.triggerTableId!, scope: "table", createdBy: actorId,
    recipients: {} as never, filter: null, triggerKind: trigger.kind as never, triggerConfig: trigger as unknown as Record<string, unknown>,
  });
  if (got?.broken) await stopWorkflow(wf, got.broken);
  return { judge: got?.judge, wait: got?.wait };
}

async function matches(wf: Workflow, trigger: WorkflowTrigger, judge: Judge, e: RowEvent, actorId: string): Promise<boolean> {
  const as = (s: RowSnapshot): Snapshot => ({ ...s, id: e.rowId });
  const me = { id: actorId };
  if (trigger.kind === "enters_view") return (await judge.matches(as(e.after!), me)) && !(e.before && (await judge.matches(as(e.before), me)));
  // Every state the row passed through: a value on the way counts.
  const became = (s: RowSnapshot | null) => (trigger.kind === "number_crosses" ? crossed(s, judge.trigger) : holds(valueOf(s, judge.trigger.propId!), judge.trigger.value));
  let previous = e.before;
  for (const step of e.steps.length ? e.steps : [e.after!]) {
    if (became(step) && !became(previous) && (await judge.matches(as(step), me))) return true;
    previous = step;
  }
  return false;
}

/** Waits for a date (resume_at set) of the runs `which` picks are looked at again now. */
export async function wakeWaits(workspaceId: string, which: SQL) {
  const now = new Date().toISOString();
  await db.execute(sql`
    update workflow_steps s set next_at = ${now}::timestamptz from workflow_runs r
    where r.id = s.run_id and r.status = 'waiting' and s.status = 'waiting' and s.resume_at is not null and s.next_at > ${now}::timestamptz
      and r.workspace_id = ${workspaceId} and ${which}`);
}

/** Consumer of the outbox: starts a run for each active workflow whose trigger this event matches (the four rule triggers and form_submitted). */
export async function triggerWorkflows(e: RowEvent): Promise<void> {
  if ((e.kind !== "row.created" && e.kind !== "row.updated") || !e.after || (e.kind === "row.created" && e.restored)) return;
  // A wait for a date on this row reads it again now (a workflow's own write may move the date too).
  if (e.kind === "row.updated") await wakeWaits(e.workspaceId, sql`r.row_id = ${e.rowId}`);
  // The loop rule: what a workflow writes starts no workflow.
  if (e.source?.kind === "workflow") return;
  const list = await db
    .select()
    .from(workflows)
    .where(and(eq(workflows.workspaceId, e.workspaceId), eq(workflows.triggerTableId, e.tableId), eq(workflows.status, "active"), inArray(workflows.triggerKind, ["enters_view", "field_changed_to", "number_crosses", "form_submitted"])));
  let waiting = false;
  for (const wf of list) {
    const got = await runnable(wf);
    if (!got) continue;
    const { version, actor, trigger } = got;
    if (trigger.kind === "form_submitted") {
      if (e.kind !== "row.created") continue;
      const [sent] = await db
        .select({ id: formSubmissions.id })
        .from(formSubmissions)
        .innerJoin(databaseForms, eq(databaseForms.id, formSubmissions.formId))
        .where(and(eq(formSubmissions.formId, trigger.formId), eq(formSubmissions.rowId, e.rowId), eq(formSubmissions.outcome, "accepted"), eq(databaseForms.databasePageId, e.tableId)));
      if (!sent) continue;
    } else {
      const { judge, wait } = await judged(wf, trigger, actor.id);
      waiting ||= Boolean(wait);
      if (!judge || !(await matches(wf, trigger, judge, e, actor.id))) continue;
    }
    // A row already deleted needs nothing; one the publisher can't open stops the workflow.
    const [live] = await db.select({ id: pages.id }).from(pages).where(and(eq(pages.id, e.rowId), isNull(pages.deletedAt)));
    if (!live) continue;
    if (!(await canOpen(actor.id, e.rowId))) {
      await stopWorkflow(wf, "The person who published this workflow can't open the row.");
      continue;
    }
    await start(wf, version, `${trigger.kind}:${e.id}`, e.rowId, { title: e.after.title, at: new Date(e.at).toISOString() }, new Date());
  }
  if (waiting) throw new Error("The table is still working out its values.");
}

/** Called by receiveWebhook after it has written the row: starts the active workflows with a "webhook" trigger on this endpoint. */
export async function triggerWorkflowsForWebhook(endpointId: string, event: { workspaceId: string; rowId: string; payload: Record<string, unknown>; eventId: string }): Promise<void> {
  await withWorkspace(event.workspaceId, async () => {
    const [endpoint] = await db.select({ table: webhookEndpoints.targetTableId }).from(webhookEndpoints).where(and(eq(webhookEndpoints.id, endpointId), eq(webhookEndpoints.workspaceId, event.workspaceId), eq(webhookEndpoints.direction, "in")));
    if (!endpoint?.table) return;
    const [row] = await db.select({ title: pages.title }).from(pages).where(and(eq(pages.id, event.rowId), eq(pages.workspaceId, event.workspaceId), eq(pages.parentId, endpoint.table), isNull(pages.deletedAt)));
    if (!row) return;
    const list = await db
      .select()
      .from(workflows)
      .where(and(eq(workflows.workspaceId, event.workspaceId), eq(workflows.status, "active"), eq(workflows.triggerKind, "webhook"), eq(workflows.triggerTableId, endpoint.table), sql`${workflows.triggerConfig} ->> 'endpointId' = ${endpointId}`));
    for (const wf of list) {
      const got = await runnable(wf);
      if (!got) continue;
      if (!(await canOpen(got.actor.id, event.rowId))) await stopWorkflow(wf, "The person who published this workflow can't open the row.");
      // What was sent is in the row; the payload itself is not kept.
      else await start(wf, got.version, `webhook:${endpointId}:${event.eventId}`, event.rowId, { title: row.title }, new Date());
    }
  });
}

/* ----------------------------------------------------------------- running */

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * The same row started LOOP_RUNS times within an hour (since it was last turned on or changed): a webhook brings the row back,
 * or two systems answer each other, at whatever rate. Counted by when the row changed. Many different rows, however fast,
 * are only held back.
 */
async function looping(tx: Tx, wf: Workflow, rowId: string, now: Date) {
  const since = new Date(Math.max(now.getTime() - 3600_000, wf.updatedAt.getTime())).toISOString();
  const [{ n }] = [...(await tx.execute<{ n: number }>(sql`
    select count(*)::int as n from workflow_runs
    where workflow_id = ${wf.id} and row_id = ${rowId} and started_at > ${since}::timestamptz and coalesce((context ->> 'at')::timestamptz, started_at) > ${since}::timestamptz`))];
  return n >= LOOP_RUNS;
}

/** Starts have waited an hour behind the per-minute limit: whoever published it is told once. It stays on. */
async function tellHeld(wf: Workflow) {
  const publisher = await actorFor(wf.workspaceId, wf.createdBy);
  const to = publisher ? [publisher] : await admins(wf.workspaceId);
  const detail = { subject: wf.name, label: wf.name, message: `Runs have been waiting over an hour: it starts at most ${STARTS_PER_MINUTE} a minute and more are arriving. If that isn't expected, check what changes its table.`, href: `/settings/organisation/workflows/${wf.id}` };
  if (to.length)
    await db
      .insert(schema.notifications)
      .values(to.map((u) => ({ workspaceId: wf.workspaceId, userId: u.id, actorId: null, kind: "connector_attention" as const, sourceId: `workflow-held:${wf.id}:${wf.updatedAt.getTime()}`, detail })))
      .onConflictDoNothing();
}

/** All of a workflow's starts still in the queue, moved to when there will be room for them, 60 a minute. */
async function postpone(tx: Tx, wf: Workflow, nodeId: string, free: Date) {
  // Rows another lane holds are skipped: it moves them itself once it has the lock.
  await tx.execute(sql`
    with l as materialized (
      select s.id, s.created_at from workflow_steps s join workflow_runs r on r.id = s.run_id
      where r.workflow_id = ${wf.id} and s.workspace_id = ${wf.workspaceId} and s.node_id = ${nodeId} and s.status = 'queued' and s.attempts = 0
      for update of s skip locked),
    q as (select id, ${free.toISOString()}::timestamptz + ((row_number() over (order by created_at, id) - 1) / ${sql.raw(String(STARTS_PER_MINUTE))}) * interval '1 minute' as at from l)
    update workflow_steps s set next_at = q.at from q where s.id = q.id and s.next_at is distinct from q.at`);
}

/** Takes a due step for this process, or leaves it. */
async function claim(stepId: string, now: Date, began: number): Promise<Ctx | { flood: Workflow } | { held: Workflow } | null> {
  return db.transaction(async (tx) => {
    const [step] = await tx.select().from(workflowSteps).where(eq(workflowSteps.id, stepId)).for("update", { skipLocked: true });
    if (!step) return null;
    const due = step.status === "waiting" ? [step.nextAt, step.resumeAt].some((t) => t && t <= now) : (step.status === "queued" || step.status === "running") && (step.nextAt ?? step.createdAt) <= now;
    if (!due) return null;
    const [run] = await tx.select().from(workflowRuns).where(eq(workflowRuns.id, step.runId));
    if (!run || (run.status !== "running" && run.status !== "waiting")) return null;
    const [wf] = await tx.select().from(workflows).where(eq(workflows.id, run.workflowId));
    const [version] = await tx.select().from(workflowVersions).where(eq(workflowVersions.id, run.versionId));
    if (wf?.status !== "active" || !version) return null;
    const graph = graphOf(version);
    const node = graph.nodes.find((n) => n.id === step.nodeId);
    if (!node) return null;
    if (node.type === "trigger" && step.status === "queued" && !step.attempts) {
      if (run.rowId && (await looping(tx, wf, run.rowId, now))) return { flood: wf };
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`workflow-starts:${wf.id}`}, 0))`);
      const [{ n, first }] = [...(await tx.execute<{ n: number; first: string | null }>(sql`
        select count(*)::int as n, min(s.updated_at) as first from workflow_steps s join workflow_runs r on r.id = s.run_id
        where s.workspace_id = ${wf.workspaceId} and s.attempts > 0 and s.updated_at > ${new Date(now.getTime() - 60_000).toISOString()}::timestamptz
          and s.node_id = ${node.id} and r.workflow_id = ${wf.id}`))];
      if (n >= STARTS_PER_MINUTE) {
        const [{ since }] = [...(await tx.execute<{ since: string | null }>(sql`
          select min(s.created_at) as since from workflow_steps s join workflow_runs r on r.id = s.run_id
          where r.workflow_id = ${wf.id} and s.workspace_id = ${wf.workspaceId} and s.node_id = ${node.id} and s.status = 'queued' and s.attempts = 0`))];
        await postpone(tx, wf, node.id, new Date(new Date(first!).getTime() + 60_000));
        // Counted from when it was last turned on too: what waited while it was paused isn't "arriving faster than it starts".
        return since && now.getTime() - Math.max(new Date(since).getTime(), wf.updatedAt.getTime()) >= 3600_000 ? { held: wf } : null;
      }
    }
    const [claimed] = await tx
      .update(workflowSteps)
      // The lease runs from the claim, not from the tick's start: the step may have waited its turn.
      .set({ status: "running", attempts: step.attempts + 1, nextAt: new Date(now.getTime() + Date.now() - began + LEASE_MS), updatedAt: now })
      .where(eq(workflowSteps.id, step.id))
      .returning();
    return { step: claimed, run, wf, version, node, graph, now };
  });
}

/** Ends a step and its run as failed; false when another process has it. */
async function fail(c: Ctx, message: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [run] = await tx.select({ status: workflowRuns.status }).from(workflowRuns).where(eq(workflowRuns.id, c.run.id)).for("update");
    if (run?.status !== "running" && run?.status !== "waiting") return false;
    try {
      await keep(tx, c.step, { status: "failed", error: message, nextAt: null, updatedAt: c.now });
    } catch (e) {
      if (e instanceof Overtaken) return false;
      throw e;
    }
    await tx.update(workflowRuns).set({ status: "failed", error: message, finishedAt: c.now }).where(eq(workflowRuns.id, c.run.id));
    return true;
  });
}

/** Back in the queue (or back to waiting), if this process still has it. */
async function release(c: Ctx, set: Partial<Step>) {
  try {
    await keep(db, c.step, { status: c.step.resumeAt ? "waiting" : "queued", ...set });
  } catch (e) {
    if (!(e instanceof Overtaken)) throw e;
  }
}

async function runStep(stepId: string, now: Date, began: number) {
  const c = await claim(stepId, now, began);
  if (!c) return;
  if ("held" in c) return tellHeld(c.held);
  if ("flood" in c) return stopWorkflow(c.flood, `It started ${LOOP_RUNS} runs for the same row within an hour, which usually means it is feeding itself through an outside service. Check its webhooks, then turn it on again.`);
  try {
    if (c.step.attempts > MAX_ATTEMPTS) throw new StepFail(c.step.error ?? "The step could not be finished.");
    await execute(c);
    await testHooks.afterCommit?.(c.step);
  } catch (e) {
    if (e instanceof Overtaken) return;
    // The wait before another try counts from now, not from the tick: the step may have taken long to fail.
    const later = (wait: number) => new Date(now.getTime() + Date.now() - began + wait);
    if (e instanceof Later) return release(c, { attempts: c.step.attempts - 1, nextAt: later(RETRY_MS) });
    const message = reason(e);
    if (e instanceof StepFail || c.step.attempts >= MAX_ATTEMPTS) {
      if ((await fail(c, message)) && e instanceof StepFail && e.stop) await stopWorkflow(c.wf, message);
      return;
    }
    console.error("[workflows]", c.step.id, message);
    await release(c, { error: message, nextAt: later(c.step.attempts * RETRY_MS) });
  }
}

/** Steps this process is running, and how many of each organisation. */
const running = new Set<string>();
const inOrg = new Map<string, number>();

/** Every 5 s: runs due steps, saving each result before queueing the next, and resumes waits. Safe with two processes. */
export async function workflowsTick(now: Date = new Date()): Promise<void> {
  const at = now.toISOString();
  const began = Date.now();
  // Organisations take turns, and workflows within one, each with a cap, so neither can hold the others up.
  const due = await asSystem(async () =>
    db.execute<{ id: string; workspace_id: string }>(sql`
      with d as materialized (
        select id, workspace_id, run_id, coalesce(next_at, created_at) as due from workflow_steps
        where (status in ('queued', 'running', 'waiting') and next_at <= ${at}::timestamptz)
          or (status in ('queued', 'running') and next_at is null and created_at <= ${at}::timestamptz))
      select id, workspace_id from (
        select id, workspace_id, due, row_number() over (partition by workspace_id order by mine, due, id) as turn from (
          select d.id, d.workspace_id, d.due, row_number() over (partition by d.workspace_id, r.workflow_id order by d.due, d.id) as mine
          from d
          join workflow_runs r on r.id = d.run_id and r.status in ('running', 'waiting')
          join workflows f on f.id = r.workflow_id and f.status = 'active'
          join workspaces w on w.id = d.workspace_id and w.deleted_at is null
        ) y
      ) x where turn <= ${PER_ORG} order by turn, due limit ${PER_TICK}`),
  );
  const queue = due.filter((s) => !running.has(s.id));
  await new Promise<void>((resolve) => {
    let mine = 0;
    let over = false;
    const end = () => {
      over = true;
      clearTimeout(timer);
      resolve();
    };
    // What isn't started by then is found again by the next tick.
    const timer = setTimeout(end, pace.waitMs);
    const pump = () => {
      while (!over && running.size < pace.lanes) {
        const i = queue.findIndex((s) => (inOrg.get(s.workspace_id) ?? 0) < pace.perOrg);
        if (i < 0) break;
        const [s] = queue.splice(i, 1);
        running.add(s.id);
        inOrg.set(s.workspace_id, (inOrg.get(s.workspace_id) ?? 0) + 1);
        mine++;
        void withWorkspace(s.workspace_id, () => runStep(s.id, now, began))
          .catch((e) => console.error("[workflows]", s.id, reason(e)))
          .finally(() => {
            running.delete(s.id);
            inOrg.set(s.workspace_id, inOrg.get(s.workspace_id)! - 1);
            mine--;
            pump();
          });
      }
      // Nothing of ours left running and nothing we may start (other ticks' slow steps hold the lanes).
      if (!over && !mine) end();
    };
    pump();
  });
}

/* ---------------------------------------------------------------- schedules */

type Schedule = Extract<WorkflowTrigger, { kind: "schedule" }>;

/** The first time after `after` the schedule asks for, in the organisation's time zone (the calendar day first, so clock changes don't move it). */
export function nextOccurrence(t: Schedule, after: Date, timeZone: string): Date {
  let day = addDays(dateIn(after, timeZone), -1);
  for (let i = 0; i < 70; i++, day = addDays(day, 1)) {
    const [y, m, d] = day.split("-").map(Number);
    if (t.every === "week" && new Date(Date.UTC(y, m - 1, d)).getUTCDay() !== t.weekday) continue;
    if (t.every === "month" && d !== Math.min(t.monthDay!, new Date(Date.UTC(y, m, 0)).getUTCDate())) continue;
    const at = zonedToUtc(`${day}T${t.at ?? "09:00"}`, timeZone);
    if (at && at > after) return at;
  }
  throw new Error("No next time for this schedule.");
}

export async function zoneOf(workspaceId: string): Promise<string> {
  const [ws] = await db.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, workspaceId));
  return readWorkspaceSettings(ws?.settings)["workspace.timezone"] ?? DEFAULTS["workspace.timezone"]!;
}

/** Still the time we read: another process, or a publish, has not moved it. */
const unmoved = (wf: Workflow) => and(eq(workflows.id, wf.id), wf.nextRunAt ? eq(workflows.nextRunAt, wf.nextRunAt) : isNull(workflows.nextRunAt));

async function scheduled(wf: Workflow, now: Date) {
  const got = await runnable(wf);
  if (!got || got.trigger.kind !== "schedule") return;
  const next = nextOccurrence(got.trigger, now, await zoneOf(wf.workspaceId));
  const move = async (tx: Pick<typeof db, "update">) => void (await tx.update(workflows).set({ nextRunAt: next }).where(unmoved(wf)));
  if (!wf.nextRunAt || wf.nextRunAt > now) return void (wf.nextRunAt ? null : await move(db));
  // However long we were away, one run: the key is the time that was waiting.
  await start(wf, got.version, `schedule:${wf.nextRunAt.toISOString()}`, null, {}, now, move);
}

async function dated(wf: Workflow, now: Date) {
  const got = await runnable(wf);
  if (!got || got.trigger.kind !== "date_reached") return;
  const { judge } = await judged(wf, got.trigger, got.actor.id);
  if (!judge) return; // stopped, the table in Trash, or values still being worked out: the window stays open
  const t = got.trigger;
  const from = Math.max((wf.nextRunAt ?? now).getTime(), now.getTime() - 24 * 3600_000);
  if (wf.nextRunAt && from >= now.getTime()) return;
  const rows = await db.select().from(pages).where(and(eq(pages.parentId, wf.triggerTableId!), eq(pages.workspaceId, wf.workspaceId), isNull(pages.deletedAt), sql`${pages.props} ->> ${t.propId} is not null`));
  for (const r of rows) {
    const due = fireAt((r.props as Record<string, unknown>)[t.propId], t.offsetDays, t.at ?? "09:00", judge.table.timeZone);
    if (!due || due.at.getTime() <= from || due.at > now) continue;
    const row: Snapshot = { id: r.id, title: r.title, props: r.props ?? {}, computed: r.computed ?? {}, meta: { createdAt: r.createdAt.toISOString(), createdBy: r.createdBy, editedAt: r.lastEditedAt?.toISOString() ?? null, editedBy: r.lastEditedBy, number: r.rowNumber } };
    if (!(await judge.matches(row, { id: got.actor.id }))) continue;
    if (!(await canOpen(got.actor.id, r.id))) return stopWorkflow(wf, "The person who published this workflow can't open the row.");
    // The column, the offset and a time of day are part of it: any of them moved is a new moment.
    const cell = parseDate((r.props as Record<string, unknown>)[t.propId]);
    await start(wf, got.version, `date:${r.id}:${t.propId}:${t.offsetDays}:${due.day}${cell?.time ? cell.start.slice(10) : ""}`, r.id, { title: r.title }, now);
  }
  // Only once the whole window has its runs.
  await db.update(workflows).set({ nextRunAt: now }).where(unmoved(wf));
}

/** An approval whose person has left would wait unseen: the Owners and Admins, who may decide it now, are told once. */
async function orphaned() {
  const list = await asSystem(async () =>
    db.execute<{ id: string; workspace_id: string; name: string }>(sql`
      select s.id, s.workspace_id, f.name from workflow_steps s
      join workflow_runs r on r.id = s.run_id and r.status = 'waiting'
      join workflows f on f.id = r.workflow_id
      join workspaces w on w.id = s.workspace_id and w.deleted_at is null
      left join users u on u.id = s.assignee_id and u.active and u.removed_at is null and u.role <> 'guest'
      where s.status = 'waiting' and s.resume_at is null and u.id is null and not coalesce(s.output ? 'orphanTold', false) limit ${pace.orphans}`),
  );
  for (const s of list)
    await withWorkspace(s.workspace_id, async () => {
      const admins = await db.select({ id: users.id }).from(users).where(and(eq(users.workspaceId, s.workspace_id), inArray(users.role, ["owner", "admin"]), eq(users.active, true), isNull(users.removedAt)));
      for (const u of admins) await notify(db.$client, { workspaceId: s.workspace_id, userId: u.id, event: "workflow.approval", sourceId: `approval-orphan:${s.id}`, actorLabel: s.name, title: s.name, params: { step_id: s.id } });
      await db.update(workflowSteps).set({ output: { orphanTold: true } }).where(and(eq(workflowSteps.id, s.id), eq(workflowSteps.status, "waiting")));
    }).catch((e) => console.error("[schedules]", s.id, reason(e)));
}

/** A paused workflow's steps are put out of the queue's way; turning it on brings them back (wakeParked). */
async function park() {
  await asSystem(async () => {
    await db.execute(sql`
      update workflow_steps s set next_at = ${PARKED}::timestamptz from workflow_runs r join workflows f on f.id = r.workflow_id
      where r.id = s.run_id and f.status = 'paused' and r.status in ('running', 'waiting') and s.status in ('queued', 'running', 'waiting')
        and s.next_at < ${PARKED}::timestamptz`);
    // Turned on in the moment between reading and writing above: nothing stays parked.
    await db.execute(sql`
      update workflow_steps s set next_at = now() from workflow_runs r join workflows f on f.id = r.workflow_id
      where r.id = s.run_id and f.status = 'active' and r.status in ('running', 'waiting') and s.status in ('queued', 'running', 'waiting')
        and s.next_at = ${PARKED}::timestamptz`);
  });
}

export async function wakeParked(workspaceId: string, workflowId: string) {
  await db.execute(sql`
    update workflow_steps s set next_at = now() from workflow_runs r
    where r.id = s.run_id and r.workflow_id = ${workflowId} and r.workspace_id = ${workspaceId} and s.next_at = ${PARKED}::timestamptz`);
}

/** Every 60 s: starts the runs of "schedule" triggers (next_run_at) and of "date_reached" triggers (next_run_at = end of the last window checked, at most 24 hours back). */
export async function scheduleTick(now: Date = new Date()): Promise<void> {
  const list = await asSystem(async () =>
    (await db.select({ wf: workflows }).from(workflows).innerJoin(workspaces, and(eq(workspaces.id, workflows.workspaceId), isNull(workspaces.deletedAt))).where(and(eq(workflows.status, "active"), inArray(workflows.triggerKind, ["schedule", "date_reached"])))).map((r) => r.wf),
  );
  for (const wf of list) await withWorkspace(wf.workspaceId, () => (wf.triggerKind === "schedule" ? scheduled(wf, now) : dated(wf, now))).catch((e) => console.error("[schedules]", wf.id, reason(e)));
  await orphaned();
  await park();
  await purge(now);
}

/** Kept 90 days: finished runs and their steps, waiting runs of a paused workflow, and versions no run uses any more. */
async function purge(now: Date) {
  const cut = new Date(now.getTime() - KEEP_DAYS * 86_400_000);
  await asSystem(async () => {
    await db.execute(sql`
      with ended as (
        update workflow_runs r set status = 'cancelled', error = 'Its workflow stayed paused for 90 days.', finished_at = ${now.toISOString()}::timestamptz
        from workflows f where f.id = r.workflow_id and f.status = 'paused' and f.updated_at < ${cut.toISOString()}::timestamptz
          and r.status in ('running', 'waiting') and r.started_at < ${cut.toISOString()}::timestamptz
        returning r.id)
      update workflow_steps s set status = 'skipped', next_at = null, resume_at = null from ended e where s.run_id = e.id and s.status in ('queued', 'running', 'waiting')`);
    await db.delete(workflowRuns).where(and(inArray(workflowRuns.status, ["done", "failed", "cancelled"]), lt(workflowRuns.finishedAt, cut)));
    await db.execute(sql`
      delete from workflow_versions v where v.created_at < ${cut.toISOString()}::timestamptz
        and not exists (select 1 from workflows f where f.published_version_id = v.id)
        and not exists (select 1 from workflow_runs r where r.version_id = v.id)`);
  });
}
