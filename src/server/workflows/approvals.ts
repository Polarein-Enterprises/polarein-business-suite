/*
 * 7.9 AU-13 approvals: who may decide, and deciding once. The person asked decides; when they have left (removed, disabled or
 * now a client), an Owner or Admin may. Always signed in: a link only points at the approval. The row must be live and open to
 * whoever decides, and unchanged since they looked. Loaded by the collab process too: no "server-only" import.
 */
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { WorkflowGraph } from "../../lib/automations/types";
import { canManageOrg, type OrgRole } from "../../lib/org";
import { writeAudit } from "../audit-write";
import { db, schema } from "../db";
import type { Tx } from "../automations/rows";
import { advance, approver, canOpen, rowVersion } from "./steps";

const { pages, workflowRuns, workflows, workflowSteps, workflowVersions } = schema;

export type Decider = { id: string; name: string; workspaceId: string; role: OrgRole };

/** The same words whether it never existed, isn't yours to decide, or is already over. */
export class NoApproval extends Error {
  override message = "That approval is no longer waiting for you.";
}
export class RowChanged extends Error {
  override message = "The row changed. Look again before you decide.";
}

async function waiting(q: Tx | typeof db, user: Decider, stepId: string, lock: boolean) {
  const [step] = await q.select().from(workflowSteps).where(and(eq(workflowSteps.id, stepId), eq(workflowSteps.workspaceId, user.workspaceId)));
  if (!step) throw new NoApproval();
  const runQuery = q.select().from(workflowRuns).where(eq(workflowRuns.id, step.runId));
  // The run first, then the step again: the order the engine and "cancel" take them in.
  const [run] = lock ? await runQuery.for("update") : await runQuery;
  const [now] = await q.select().from(workflowSteps).where(eq(workflowSteps.id, stepId));
  if (run?.status !== "waiting" || now?.status !== "waiting") throw new NoApproval();
  const [published] = await q.select().from(workflowVersions).where(eq(workflowVersions.id, run.versionId));
  const graph = published.graph as unknown as WorkflowGraph;
  const node = graph.nodes.find((n) => n.id === now.nodeId);
  if (node?.type !== "approval") throw new NoApproval();
  const asked = await approver(user.workspaceId, now.assigneeId);
  if (asked ? asked.id !== user.id : !canManageOrg(user.role)) throw new NoApproval();
  let row: typeof pages.$inferSelect | null = null;
  if (run.rowId) {
    const rowQuery = q.select().from(pages).where(and(eq(pages.id, run.rowId), eq(pages.workspaceId, user.workspaceId)));
    [row = null] = lock ? await rowQuery.for("update") : await rowQuery;
    if (!row || row.deletedAt || !(await canOpen(user.id, row.id))) throw new NoApproval();
  }
  const [wf] = await q.select().from(workflows).where(eq(workflows.id, run.workflowId));
  const version = row ? rowVersion({ title: row.title, props: row.props ?? {}, computed: row.computed ?? {} }) : "";
  return { step: now, run, wf, node, graph, row, version };
}

export async function readApproval(user: Decider, stepId: string) {
  const a = await waiting(db, user, stepId, false);
  const asked = (a.step.input as { asked?: string | null } | null)?.asked;
  return {
    stepId: a.step.id,
    workflowName: a.wf.name,
    title: a.node.config.title,
    rowId: a.row?.id ?? null,
    rowTitle: a.row?.title ?? null,
    taskRowId: a.step.taskRowId,
    /** Send it back with the decision: it says what you were looking at. */
    version: a.version,
    changed: Boolean(asked && asked !== a.version),
    askedAt: a.step.createdAt.toISOString(),
  };
}

/** Approve or reject: once, whoever presses first. */
export async function decide(user: Decider, stepId: string, decision: "approved" | "rejected", seen: string): Promise<void> {
  await db.transaction(async (tx) => {
    const a = await waiting(tx, user, stepId, true);
    if (a.version !== seen) throw new RowChanged();
    const [done] = await tx
      .update(workflowSteps)
      .set({ status: "done", decision, output: { decision, by: user.id }, error: null, updatedAt: new Date() })
      .where(and(eq(workflowSteps.id, a.step.id), eq(workflowSteps.status, "waiting")))
      .returning({ id: workflowSteps.id });
    if (!done) throw new NoApproval();
    await advance(tx, { workspaceId: user.workspaceId, runId: a.run.id, graph: a.graph, nodeId: a.step.nodeId, branch: decision, now: new Date() });
    await writeAudit(tx, { workspaceId: user.workspaceId, actorId: user.id, actorLabel: user.name, action: `workflow.${decision}`, targetType: "workflow", targetId: a.wf.id, targetLabel: a.wf.name, detail: { runId: a.run.id, stepId: a.step.id } });
  });
}

/** What is waiting for this person. */
export async function approvalsFor(user: Decider) {
  const list = await db
    .select({ id: workflowSteps.id })
    .from(workflowSteps)
    // Owners and Admins also see those whose person has left; their own come first.
    .where(and(eq(workflowSteps.workspaceId, user.workspaceId), eq(workflowSteps.status, "waiting"), isNull(workflowSteps.resumeAt), canManageOrg(user.role) ? undefined : eq(workflowSteps.assigneeId, user.id)))
    .orderBy(sql`${workflowSteps.assigneeId} is not distinct from ${user.id} desc`, desc(workflowSteps.createdAt))
    .limit(200);
  const out: Awaited<ReturnType<typeof readApproval>>[] = [];
  for (const s of list)
    try {
      out.push(await readApproval(user, s.id));
    } catch (e) {
      if (!(e instanceof NoApproval)) throw e;
    }
  return out;
}
