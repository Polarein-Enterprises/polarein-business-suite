/*
 * 7.9 AU-13: the workflow engine against a real database; Slack against a local fake. Skipped without DATABASE_URL;
 * run alone: pnpm exec tsx --env-file=.env --test src/server/workflows/engine.db.test.ts
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import {
  auditLog, databaseForms, databaseViews, formSubmissions, notifications, pages, teamspaceMembers, users, webhookDeliveries, webhookEndpoints,
  workflowRuns, workflows, workflowSteps, workspaces,
} from "../db/schema";
import * as schema from "../db/schema";
import { fakeHttp, type Got } from "../test-support/fake-http";
import { as, load, makeWorld } from "../search/test-world";

process.env.APP_URL = "https://pbs.example.com";
after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;
const req = createRequire(`${process.cwd()}/src/server/x.ts`);
req.cache[req.resolve("server-only")] ??= { id: "server-only", filename: "server-only", loaded: true, exports: {} } as never;

const MIN = 60_000;
const DAY = 86_400_000;

test("7.9 workflows", { skip, timeout: 280_000 }, async (t) => {
  const w = await makeWorld();
  const { db } = w;
  const E = load<typeof import("../automations/events")>("automations/events");
  const G = load<typeof import("./engine")>("workflows/engine");
  // A loaded machine must not end a tick before its steps have run.
  G.pace.waitMs = 120_000;
  const S = load<typeof import("./steps")>("workflows/steps");
  const A = load<typeof import("../workflow-actions")>("workflow-actions");
  const Rows = load<typeof import("../automations/rows")>("automations/rows");
  const D = load<typeof import("../automations/deliver")>("automations/deliver");
  const C = load<typeof import("../connectors/connections")>("connectors/connections");

  const slack = await fakeHttp((got: Got) => {
    const method = got.path.replace("/api/", "").split("?")[0];
    if (method === "users.lookupByEmail") return { body: { ok: true, user: { id: "U1" } } };
    if (method === "conversations.open") return { body: { ok: true, channel: { id: "D1" } } };
    return { body: { ok: true } };
  });
  D.slackDeps.pinned = slack.deps;
  const posted = () => slack.calls.filter((c) => c.path.startsWith("/api/chat.postMessage")).map((c) => new URLSearchParams(c.body));

  await db.update(workspaces).set({ settings: { "workspace.timezone": "Europe/London" } }).where(eq(workspaces.id, w.A.id));
  const opt = (id: string) => ({ id, name: id, color: "blue" as const, createdBy: w.owner.id, createdAt: "2026-01-01" });

  const table = await w.mk({ kind: "database", title: "ZZ Work" });
  const titleProp = await w.prop(table.id, "Name", "title");
  const status = await w.prop(table.id, "Status", "select", { options: ["todo", "ready", "approved", "rejected", "done"].map(opt), position: "a1" });
  const note = await w.prop(table.id, "Note", "text", { position: "a2" });
  const due = await w.prop(table.id, "Due", "date", { position: "a3" });
  const lead = await w.prop(table.id, "Lead", "person", { position: "a4" });
  const count = await w.prop(table.id, "Count", "number", { position: "a5" });
  const tasks = await w.mk({ kind: "database", title: "ZZ Tasks" });
  await w.prop(tasks.id, "Name", "title");
  const owns = await w.prop(tasks.id, "Who", "person", { position: "a1" });
  const other = await w.mk({ kind: "database", title: "ZZ Other" });
  await w.prop(other.id, "Name", "title");
  const otherNote = await w.prop(other.id, "Note", "text", { position: "a1" });
  const hidden = await w.mk({ kind: "database", title: "ZZ Private", teamspaceId: null, ownerId: w.owner.id });
  await w.prop(hidden.id, "Name", "title");
  const admin = w.admin;
  // Publishing needs full access: in the home teamspace that is its owners.
  await db.update(teamspaceMembers).set({ role: "owner" }).where(and(eq(teamspaceMembers.userId, admin.id), eq(teamspaceMembers.teamspaceId, w.home.id)));

  const mkRow = async (tableId: string, title: string, props: Record<string, unknown> = {}) => {
    const r = await w.mk({ parentId: tableId, title, props });
    return r;
  };
  const row = async (id: string) => (await db.select().from(pages).where(eq(pages.id, id)))[0]!;
  const rowsOf = (tableId: string) => db.select().from(pages).where(and(eq(pages.parentId, tableId), isNull(pages.deletedAt))).orderBy(asc(pages.createdAt), asc(pages.id));
  const set = (id: string, propId: string, v: unknown, by = w.owner.id) =>
    db.execute(sql`update pages set props = props || jsonb_build_object(${propId}::text, ${JSON.stringify(v)}::text::jsonb), last_edited_at = clock_timestamp(), last_edited_by = ${by} where id = ${id}`);

  /* ------------------------------------------------------------------ graphs */
  type N = { id: string; type: string; config: Record<string, unknown>; position: { x: number; y: number } };
  const node = (id: string, type: string, config: Record<string, unknown>): N => ({ id, type, config, position: { x: 0, y: 0 } });
  const trigger = (config: Record<string, unknown> = { kind: "field_changed_to", tableId: table.id, propId: status.id, value: "ready" }) => node("t", "trigger", config);
  const chain = (...nodes: N[]) => ({ nodes, edges: nodes.slice(1).map((n, i) => ({ from: nodes[i].id, to: n.id })) });
  const setNote = (value: string, id = "u") => node(id, "update_row", { values: { [note.id]: value } });
  const addOther = (title: string, id = "c") => node(id, "create_row", { tableId: other.id, title, values: {} });
  const is = (propId: string, value: unknown) => ({ filter: { op: "and", children: [{ propId, op: "is", value }] } });

  const made: string[] = [];
  const save = async (graph: unknown, name = "ZZ flow") => {
    as(admin);
    const c = await A.createWorkflow(name);
    assert.ok(c.ok, c.ok ? "" : c.error);
    made.push(c.data.id);
    const s = await A.saveWorkflow(c.data.id, { graph });
    assert.ok(s.ok, s.ok ? "" : s.error);
    return c.data.id;
  };
  const publish = async (graph: unknown, name?: string) => {
    const id = await save(graph, name);
    const p = await A.publishWorkflow(id);
    assert.ok(p.ok, p.ok ? "" : `${p.error} ${JSON.stringify(p.problems)}`);
    return id;
  };
  const runs = (id: string) => db.select().from(workflowRuns).where(eq(workflowRuns.workflowId, id)).orderBy(asc(workflowRuns.startedAt), asc(workflowRuns.id));
  const stepsOf = (runId: string) => db.select().from(workflowSteps).where(eq(workflowSteps.runId, runId)).orderBy(asc(workflowSteps.createdAt), asc(workflowSteps.id));
  const step = async (runId: string, nodeId: string) => (await stepsOf(runId)).find((s) => s.nodeId === nodeId)!;
  const flow = async (id: string) => (await db.select().from(workflows).where(eq(workflows.id, id)))[0]!;
  const outbox = () => E.outboxTick(new Date(Date.now() + MIN), [G.triggerWorkflows]);
  /** The collab loop, until nothing is due at `now`. */
  const drain = async (now = new Date(Date.now() + 1000), rounds = 15) => {
    for (let i = 0; i < rounds; i++) await G.workflowsTick(new Date(now.getTime() + i));
  };
  const go = async () => (await outbox(), await drain());
  const items = (userId: string) => db.select().from(notifications).where(eq(notifications.userId, userId)).orderBy(asc(notifications.createdAt));
  const clear = async () => {
    for (const id of made.splice(0)) await db.delete(workflows).where(eq(workflows.id, id));
    await db.delete(notifications).where(eq(notifications.workspaceId, w.A.id));
    await db.execute(sql`delete from outbox_events where workspace_id = ${w.A.id}`);
    for (const tb of [table, tasks, other]) await db.delete(pages).where(eq(pages.parentId, tb.id));
    await db.execute(sql`delete from form_rate_limits`);
    S.testHooks.beforeCommit = S.testHooks.afterCommit = undefined;
    slack.calls.length = 0;
  };
  t.afterEach(clear);

  try {
    await t.test("publishing: admins only, complete graph, full access to every table, columns of the table", async () => {
      as(w.member);
      assert.equal((await A.createWorkflow("ZZ no")).ok, false);
      assert.equal((await A.listWorkflows()).ok, false);
      const bad = async (graph: unknown, re: RegExp) => {
        const id = await save(graph);
        const p = await A.publishWorkflow(id);
        assert.equal(p.ok, false, String(re));
        if (!p.ok) assert.match(`${p.error} ${JSON.stringify(p.problems ?? [])}`, re);
        assert.equal((await flow(id)).status, "draft");
      };
      await bad(chain(setNote("x")), /Add a trigger/);
      await bad(chain(trigger(), node("if", "condition", { filter: { op: "and", children: [{ op: "or", children: [] }] } })), /Add a rule to this condition/);
      await bad(chain(trigger(), node("u", "update_row", { values: {} })), /Finish setting up/);
      await bad(chain(trigger({ kind: "field_changed_to", tableId: hidden.id, propId: titleProp.id, value: "x" }), addOther("x")), /full access/);
      await bad(chain(trigger(), node("c", "create_row", { tableId: hidden.id, title: "x", values: {} })), /full access.*Ask for it on 1 table you can't open\./);
      // A table they can open is named; one they can't is only counted.
      const seen = await w.mk({ kind: "database", title: "ZZ Seen", teamspaceId: w.secret.id });
      await bad(chain(trigger(), node("c", "create_row", { tableId: seen.id, title: "x", values: {} }), node("d", "create_row", { tableId: hidden.id, title: "x", values: {} })), /on ZZ Seen and 1 more table you can't open\./);
      await bad(chain(trigger({ kind: "field_changed_to", tableId: table.id, propId: otherNote.id, value: "x" }), setNote("x")), /column/i);
      await bad(chain(trigger(), node("u", "update_row", { values: { [titleProp.id]: "x" } })), /can't be filled|column/i);
      await bad(chain(trigger(), node("u", "update_row", { values: { [note.id]: "{field:Nope}" } })), /Nope/);
      await bad(chain(trigger(), node("a", "approval", { assignee: { kind: "user", userId: w.guest.id }, title: "ok?", taskTableId: tasks.id })), /person/i);
      await bad(chain(trigger(), node("a", "approval", { assignee: { kind: "user", userId: w.bOwner.id }, title: "ok?", taskTableId: tasks.id })), /person/i);
    });

    await t.test("each trigger starts one run per event, and a run does each step once", async () => {
      const id = await publish(chain(trigger(), setNote("seen {row.title}"), addOther("from {row.title}")));
      const r = await mkRow(table.id, "ZZ one", { [status.id]: "todo" });
      await set(r.id, status.id, "ready");
      await go();
      await go();
      const [run, ...more] = await runs(id);
      assert.equal(more.length, 0);
      assert.equal(run.status, "done");
      assert.equal((await row(r.id)).props![note.id], "seen ZZ one");
      assert.deepEqual((await rowsOf(other.id)).map((x) => x.title), ["from ZZ one"]);
      assert.deepEqual((await stepsOf(run.id)).map((s) => [s.nodeId, s.status, s.attempts]), [["t", "done", 1], ["u", "done", 1], ["c", "done", 1]]);
    });

    await t.test("crash before a step is saved, after it, and between steps: nothing twice, nothing skipped", async () => {
      const id = await publish(chain(trigger(), setNote("x"), addOther("one", "c1"), addOther("two", "c2")));
      const r = await mkRow(table.id, "ZZ crash");
      await set(r.id, status.id, "ready");
      await outbox();
      let before = 0;
      let afterwards = 0;
      // Every step dies once before it commits and once right after.
      const died = new Set<string>();
      S.testHooks.beforeCommit = (s) => {
        if (died.has(`b${s.nodeId}`)) return;
        died.add(`b${s.nodeId}`);
        before++;
        throw new Error("crash before commit");
      };
      S.testHooks.afterCommit = (s) => {
        if (died.has(`a${s.nodeId}`)) return;
        died.add(`a${s.nodeId}`);
        afterwards++;
        throw new Error("crash after commit");
      };
      for (let i = 0; i < 20; i++) await G.workflowsTick(new Date(Date.now() + i * 10 * MIN));
      const [run] = await runs(id);
      assert.ok(before >= 4 && afterwards >= 4, `${before} ${afterwards}`);
      assert.equal(run.status, "done", run.error ?? "");
      assert.deepEqual((await rowsOf(other.id)).map((x) => x.title).sort(), ["one", "two"]);
    });

    await t.test("a process that dies with a step claimed: the lease runs out and the step runs once", async () => {
      const id = await publish(chain(trigger(), addOther("leased")));
      const r = await mkRow(table.id, "ZZ lease");
      await set(r.id, status.id, "ready");
      await outbox();
      await G.workflowsTick(new Date(Date.now() + 1000));
      const [run] = await runs(id);
      await db.update(workflowSteps).set({ status: "running", attempts: 1, nextAt: new Date(Date.now() + 5 * MIN) }).where(and(eq(workflowSteps.runId, run.id), eq(workflowSteps.nodeId, "c")));
      await G.workflowsTick(new Date(Date.now() + MIN));
      assert.equal((await rowsOf(other.id)).length, 0, "still leased");
      await G.workflowsTick(new Date(Date.now() + 6 * MIN));
      assert.equal((await rowsOf(other.id)).length, 1);
    });

    await t.test("two processes at once run a step once; a step overtaken by another writes nothing", async () => {
      const id = await publish(chain(trigger(), addOther("race")));
      for (let i = 0; i < 4; i++) await set((await mkRow(table.id, `ZZ r${i}`)).id, status.id, "ready");
      await outbox();
      for (let i = 0; i < 6; i++) await Promise.all([G.workflowsTick(new Date(Date.now() + 1000 + i)), G.workflowsTick(new Date(Date.now() + 1000 + i))]);
      assert.equal((await rowsOf(other.id)).length, 4);
      assert.ok((await runs(id)).every((x) => x.status === "done"));
      // Fencing: the lease is taken over while the step is inside its write.
      await db.delete(pages).where(eq(pages.parentId, other.id));
      await set((await mkRow(table.id, "ZZ fenced")).id, status.id, "ready");
      await outbox();
      await G.workflowsTick(new Date(Date.now() + 1000));
      S.testHooks.beforeCommit = async (s) => {
        S.testHooks.beforeCommit = undefined;
        await db.execute(sql`update workflow_steps set attempts = attempts + 1 where id = ${s.id}`);
      };
      await G.workflowsTick(new Date(Date.now() + 1001));
      assert.equal((await rowsOf(other.id)).length, 0);
    });

    await t.test("a workflow's own write never starts a workflow: itself, or two that would feed each other", async () => {
      const self = await publish(chain(trigger({ kind: "field_changed_to", tableId: table.id, propId: note.id, value: "go" }), node("u", "update_row", { values: { [status.id]: "done", [count.id]: 1 } })));
      const a = await publish(chain(trigger(), setNote("go")), "ZZ a");
      const b = await publish(chain(trigger({ kind: "field_changed_to", tableId: table.id, propId: status.id, value: "done" }), node("u", "update_row", { values: { [status.id]: "ready" } })), "ZZ b");
      const r = await mkRow(table.id, "ZZ loop", { [status.id]: "todo" });
      await set(r.id, status.id, "ready");
      await go();
      await go();
      await go();
      assert.equal((await runs(a)).length, 1);
      assert.equal((await runs(self)).length, 0, "a's write of Note starts nothing");
      assert.equal((await runs(b)).length, 0);
    });

    await t.test("conditions take their branch, and fail closed: stops the run and pauses the workflow", async () => {
      const graph = {
        nodes: [trigger(), node("if", "condition", is(note.id, "yes")), addOther("Y", "y"), addOther("N", "n")],
        edges: [{ from: "t", to: "if" }, { from: "if", to: "y", branch: "yes" }, { from: "if", to: "n", branch: "no" }],
      };
      const id = await publish(graph);
      await set((await mkRow(table.id, "ZZ y", { [note.id]: "yes" })).id, status.id, "ready");
      await set((await mkRow(table.id, "ZZ n", { [note.id]: "no" })).id, status.id, "ready");
      await go();
      assert.deepEqual((await rowsOf(other.id)).map((x) => x.title).sort(), ["N", "Y"]);
      // The column the condition reads is retyped: it must not match everything.
      await db.execute(sql`update database_props set type = 'number' where id = ${note.id}`);
      await db.execute(sql`update workflow_versions set graph = jsonb_set(graph, '{nodes,1,config,filter,children,0,type}', '"text"') where workflow_id = ${id}`);
      try {
        await db.delete(pages).where(eq(pages.parentId, other.id));
        await set((await mkRow(table.id, "ZZ broken")).id, status.id, "ready");
        await go();
        assert.equal((await rowsOf(other.id)).length, 0);
        const run = (await runs(id)).at(-1)!;
        assert.equal(run.status, "failed");
        assert.match(run.error!, /condition|column/i);
        assert.equal((await flow(id)).status, "paused");
        assert.ok((await items(admin.id)).some((n) => JSON.stringify(n.params).includes("ZZ flow") || n.actorLabel === "ZZ flow"));
      } finally {
        await db.execute(sql`update database_props set type = 'text' where id = ${note.id}`);
      }
    });

    await t.test("the publisher's access is checked at every step", async () => {
      const id = await publish(chain(trigger(), node("w", "wait", { kind: "duration", amount: 1, unit: "days" }), addOther("late")));
      await set((await mkRow(table.id, "ZZ demoted")).id, status.id, "ready");
      await go();
      assert.equal((await runs(id))[0].status, "waiting");
      await db.update(users).set({ role: "member" }).where(eq(users.id, admin.id));
      try {
        await drain(new Date(Date.now() + 2 * DAY));
        assert.equal((await rowsOf(other.id)).length, 0);
        const [run] = await runs(id);
        assert.equal(run.status, "failed");
        assert.equal((await flow(id)).status, "paused");
        assert.ok((await db.select().from(auditLog).where(and(eq(auditLog.workspaceId, w.A.id), eq(auditLog.action, "workflow.stopped")))).length);
      } finally {
        await db.update(users).set({ role: "admin" }).where(eq(users.id, admin.id));
      }
    });

    await t.test("a changed workflow leaves open runs on their version; a paused one holds them", async () => {
      const wait = node("w", "wait", { kind: "duration", amount: 2, unit: "hours" });
      const id = await publish(chain(trigger(), wait, addOther("old")));
      await set((await mkRow(table.id, "ZZ v")).id, status.id, "ready");
      await go();
      as(admin);
      assert.ok((await A.saveWorkflow(id, { graph: chain(trigger(), wait, addOther("new")) })).ok);
      assert.ok((await A.publishWorkflow(id)).ok);
      assert.ok((await A.setWorkflowStatus(id, "paused")).ok);
      await drain(new Date(Date.now() + DAY));
      assert.equal((await rowsOf(other.id)).length, 0, "paused");
      assert.ok((await A.setWorkflowStatus(id, "active")).ok);
      await drain(new Date(Date.now() + DAY));
      assert.deepEqual((await rowsOf(other.id)).map((x) => x.title), ["old"]);
    });

    await t.test("waiting until a date: reads the date again when it wakes", async () => {
      const id = await publish(chain(trigger(), node("w", "wait", { kind: "until", propId: due.id, offsetDays: -1, at: "09:00" }), addOther("due")));
      const soon = new Date(Date.now() + 5 * DAY).toISOString().slice(0, 10);
      const later = new Date(Date.now() + 9 * DAY).toISOString().slice(0, 10);
      const r = await mkRow(table.id, "ZZ until", { [due.id]: soon });
      await set(r.id, status.id, "ready");
      await go();
      const [run] = await runs(id);
      assert.equal((await step(run.id, "w")).status, "waiting");
      await set(r.id, due.id, later);
      await drain(new Date(Date.now() + 5 * DAY));
      assert.equal((await rowsOf(other.id)).length, 0, "the date moved");
      await drain(new Date(Date.now() + 9 * DAY));
      assert.equal((await rowsOf(other.id)).length, 1);
    });

    const approvalGraph = (assignee: Record<string, unknown>) => ({
      nodes: [trigger(), node("a", "approval", { assignee, title: "Approve {row.title}", taskTableId: tasks.id }), addOther("yes", "y"), addOther("no", "n")],
      edges: [{ from: "t", to: "a" }, { from: "a", to: "y", branch: "approved" }, { from: "a", to: "n", branch: "rejected" }],
    });
    const asked = async (assignee: Record<string, unknown>, props: Record<string, unknown> = {}) => {
      const id = await publish(approvalGraph(assignee));
      const r = await mkRow(table.id, "ZZ ask", props);
      await set(r.id, status.id, "ready");
      await go();
      const [run] = await runs(id);
      return { id, r, run, step: await step(run.id, "a") };
    };

    await t.test("approval: a task and a notice for the person; only they decide, once", async () => {
      const x = await asked({ kind: "user", userId: w.member.id });
      assert.equal(x.run.status, "waiting", x.run.error ?? "");
      const [task, ...more] = await rowsOf(tasks.id);
      assert.equal(more.length, 0);
      assert.equal(task.title, "Approve ZZ ask");
      assert.deepEqual([task.props![owns.id]].flat(), [w.member.id]);
      const [notice] = await items(w.member.id);
      assert.equal((await items(w.member.id)).length, 1);
      assert.equal((notice.detail as { href: string }).href, `/approvals/${x.step.id}`);
      // The approval notice is the one: the assignment loop has nothing to add for the task it made.
      const { assignmentTick } = await import("../../../server/notify-events");
      await assignmentTick(db.$client);
      assert.equal((await items(w.member.id)).length, 1, "no second item");
      assert.equal((await db.execute(sql`select 1 from notifications where user_id = ${w.member.id} and kind = 'assignment' and page_id = ${task.id}`)).length, 0);
      for (const u of [w.member2, w.owner, admin, w.guest, w.bOwner]) {
        as(u);
        assert.equal((await A.getApproval(x.step.id)).ok, false, u.name);
        assert.equal((await A.decideApproval(x.step.id, "approved", "")).ok, false, u.name);
      }
      as(w.member);
      const got = await A.getApproval(x.step.id);
      assert.ok(got.ok, got.ok ? "" : got.error);
      assert.equal(got.data.rowTitle, "ZZ ask");
      const listed = await A.myApprovals();
      assert.deepEqual(listed.ok && listed.data.map((a) => a.stepId), [x.step.id]);
      const both = await Promise.all([A.decideApproval(x.step.id, "approved", got.data.version), A.decideApproval(x.step.id, "rejected", got.data.version)]);
      assert.equal(both.filter((b) => b.ok).length, 1);
      await drain();
      const taken = both[0].ok ? "yes" : "no";
      assert.deepEqual((await rowsOf(other.id)).map((p) => p.title), [taken]);
      assert.equal((await A.decideApproval(x.step.id, "approved", got.data.version)).ok, false);
      assert.ok((await db.select().from(auditLog).where(and(eq(auditLog.workspaceId, w.A.id), sql`${auditLog.action} in ('workflow.approved','workflow.rejected')`))).length);
    });

    await t.test("approval after the row changed: the person must look again", async () => {
      const x = await asked({ kind: "field", propId: lead.id }, { [lead.id]: [w.member.id] });
      as(w.member);
      const first = await A.getApproval(x.step.id);
      assert.ok(first.ok, first.ok ? "" : first.error);
      await set(x.r.id, count.id, 99999);
      const stale = await A.decideApproval(x.step.id, "approved", first.data.version);
      assert.equal(stale.ok, false);
      assert.equal((await step(x.run.id, "a")).status, "waiting");
      const again = await A.getApproval(x.step.id);
      assert.ok(again.ok);
      assert.equal(again.data.changed, true);
      assert.ok((await A.decideApproval(x.step.id, "approved", again.data.version)).ok);
    });

    await t.test("approval when the person has left: owners and admins may decide; cancelled or row gone: nobody", async () => {
      const x = await asked({ kind: "user", userId: w.member2.id });
      await db.update(users).set({ active: false }).where(eq(users.id, w.member2.id));
      try {
        as(w.member2);
        assert.equal((await A.decideApproval(x.step.id, "approved", "")).ok, false);
        as(w.member);
        assert.equal((await A.getApproval(x.step.id)).ok, false);
        await G.scheduleTick(new Date());
        await G.scheduleTick(new Date());
        assert.equal((await items(w.owner.id)).filter((n) => JSON.stringify(n.params).includes(x.step.id)).length, 1, "admins told once");
        as(w.owner);
        const got = await A.getApproval(x.step.id);
        assert.ok(got.ok, got.ok ? "" : got.error);
        assert.ok((await A.decideApproval(x.step.id, "rejected", got.data.version)).ok);
      } finally {
        await db.update(users).set({ active: true }).where(eq(users.id, w.member2.id));
      }
      const y = await asked({ kind: "user", userId: w.member.id });
      as(admin);
      assert.ok((await A.cancelRun(y.run.id)).ok);
      as(w.member);
      assert.equal((await A.decideApproval(y.step.id, "approved", "")).ok, false);
      const z = await asked({ kind: "user", userId: w.member.id });
      await db.update(pages).set({ deletedAt: new Date() }).where(eq(pages.id, z.r.id));
      as(w.member);
      assert.equal((await A.decideApproval(z.step.id, "approved", "")).ok, false);
    });

    await t.test("notify tells each person once; a Slack post that may have gone out is not sent again by itself", async () => {
      const [c] = [await C.createConnection({ workspaceId: w.A.id, key: "slack", name: "ZZ slack", externalId: `T${w.tag}`, createdBy: w.owner.id, secrets: { botToken: "xoxb-zz" } } as never)];
      try {
        const id = await publish(chain(
          trigger(),
          node("n", "notify", { recipients: { userIds: [w.member.id] }, channels: ["inbox"], message: "Look at {row.title}" }),
          node("s", "connector", { connector: "slack", channelId: "C123", message: "Posted {row.title}" }),
        ));
        let dead = 0;
        S.testHooks.afterEffect = (s) => {
          if (s.nodeId === "n" && !dead++) throw new Error("crash after telling");
          if (s.nodeId === "s") throw new Error("crash after posting");
        };
        await set((await mkRow(table.id, "ZZ tell")).id, status.id, "ready");
        await outbox();
        for (let i = 0; i < 12; i++) await G.workflowsTick(new Date(Date.now() + i * 10 * MIN));
        assert.equal((await items(w.member.id)).length, 1);
        assert.equal(posted().length, 1, "never posted twice");
        const [run] = await runs(id);
        assert.equal(run.status, "failed");
        assert.match(run.error!, /may already have been sent/);
        S.testHooks.afterEffect = undefined;
        as(admin);
        assert.ok((await A.retryStep((await step(run.id, "s")).id)).ok);
        await drain(new Date(Date.now() + DAY));
        assert.equal((await runs(id))[0].status, "done");
        assert.equal(posted().length, 2);
      } finally {
        await db.execute(sql`delete from connections where id = ${c.id}`);
      }
    });

    await t.test("call a webhook: one delivery however often the step is run", async () => {
      const [hook] = await db.insert(webhookEndpoints).values({ workspaceId: w.A.id, direction: "out", name: "ZZ hook", url: "https://hooks.example.com/zz", tableIds: [table.id], events: ["row.created"], sealedSecret: "x", createdBy: admin.id }).returning();
      try {
        const id = await publish(chain(trigger(), node("h", "connector", { connector: "webhook", endpointId: hook.id })));
        let dead = 0;
        S.testHooks.afterCommit = (s) => {
          if (s.nodeId === "h" && !dead++) throw new Error("crash");
        };
        await set((await mkRow(table.id, "ZZ hooked")).id, status.id, "ready");
        await outbox();
        for (let i = 0; i < 8; i++) await G.workflowsTick(new Date(Date.now() + i * 10 * MIN));
        assert.equal((await runs(id))[0].status, "done");
        const sent = await db.select().from(webhookDeliveries).where(eq(webhookDeliveries.endpointId, hook.id));
        assert.equal(sent.length, 1);
        assert.match(JSON.stringify(sent[0].payload), /ZZ hooked/);
      } finally {
        await db.delete(webhookEndpoints).where(eq(webhookEndpoints.id, hook.id));
      }
    });

    await t.test("the other triggers: entering a view, a number crossing, a form, an incoming webhook, a date", async () => {
      const [view] = await db.insert(databaseViews).values({ databasePageId: table.id, name: "ZZ done", spec: { type: "table", filter: { op: "and", children: [{ propId: status.id, op: "is", value: "done" }] } }, position: "a0", createdBy: w.owner.id }).returning();
      const [form] = await db.insert(databaseForms).values({ databasePageId: table.id, token: `zz${w.tag}`, title: "ZZ form", name: "ZZ form", createdBy: w.owner.id } as never).returning();
      const entered = await publish(chain(trigger({ kind: "enters_view", tableId: table.id, viewId: view.id }), addOther("entered")), "ZZ entered");
      const crossed = await publish(chain(trigger({ kind: "number_crosses", tableId: table.id, propId: count.id, op: ">=", value: 10 }), addOther("crossed")), "ZZ crossed");
      const formed = await publish(chain(trigger({ kind: "form_submitted", tableId: table.id, formId: form.id }), addOther("formed")), "ZZ formed");
      const [endpoint] = await db.insert(webhookEndpoints).values({ workspaceId: w.A.id, direction: "in", name: "ZZ in", targetTableId: table.id, fieldMap: { a: note.id }, tokenHash: `zz${w.tag}`, sealedSecret: "x", createdBy: admin.id }).returning();
      try {
        const hooked = await publish(chain(trigger({ kind: "webhook", tableId: table.id, endpointId: endpoint.id }), addOther("hooked")), "ZZ hooked");
        const r = await mkRow(table.id, "ZZ t", { [status.id]: "todo", [count.id]: 1 });
        await outbox();
        await set(r.id, status.id, "done");
        await set(r.id, count.id, 12);
        await go();
        await set(r.id, count.id, 13);
        await go();
        assert.equal((await runs(entered)).length, 1);
        assert.equal((await runs(crossed)).length, 1);
        assert.equal((await runs(formed)).length, 0);
        const f = await mkRow(table.id, "ZZ f");
        await db.insert(formSubmissions).values({ formId: form.id, rowId: f.id, outcome: "accepted" });
        await go();
        assert.equal((await runs(formed)).length, 1);
        const event = { workspaceId: w.A.id, rowId: r.id, payload: {}, eventId: "id:zz1" };
        await G.triggerWorkflowsForWebhook(endpoint.id, event);
        await G.triggerWorkflowsForWebhook(endpoint.id, event);
        await G.triggerWorkflowsForWebhook(endpoint.id, { ...event, workspaceId: w.B.id, eventId: "id:zz2" });
        assert.equal((await runs(hooked)).length, 1);
      } finally {
        await db.delete(webhookEndpoints).where(eq(webhookEndpoints.id, endpoint.id));
        await db.delete(databaseForms).where(eq(databaseForms.id, form.id));
      }
    });

    await t.test("date reached: once per row and day", async () => {
      const id = await publish(chain(trigger({ kind: "date_reached", tableId: table.id, propId: due.id, offsetDays: 0, at: "09:00" }), addOther("today")));
      const day = new Date(Date.now() + 2 * DAY).toISOString().slice(0, 10);
      await mkRow(table.id, "ZZ date", { [due.id]: day });
      await G.scheduleTick(new Date(`${day}T08:00:00Z`));
      assert.equal((await runs(id)).length, 0);
      await G.scheduleTick(new Date(`${day}T09:00:30Z`));
      await G.scheduleTick(new Date(`${day}T09:01:00Z`));
      assert.equal((await runs(id)).length, 1);
    });

    await t.test("schedules: 09:00 local across the clock change, and one catch-up after downtime", async () => {
      const id = await publish(chain(trigger({ kind: "schedule", every: "day", at: "09:00" }), addOther("daily")));
      // Europe/London goes forward on 28 March 2027.
      await db.update(workflows).set({ nextRunAt: null }).where(eq(workflows.id, id));
      await G.scheduleTick(new Date("2027-03-27T08:00:00Z"));
      assert.equal((await flow(id)).nextRunAt!.toISOString(), "2027-03-27T09:00:00.000Z");
      await G.scheduleTick(new Date("2027-03-27T09:00:10Z"));
      assert.equal((await flow(id)).nextRunAt!.toISOString(), "2027-03-28T08:00:00.000Z");
      await Promise.all([G.scheduleTick(new Date("2027-03-28T08:00:10Z")), G.scheduleTick(new Date("2027-03-28T08:00:10Z"))]);
      assert.equal((await runs(id)).length, 2);
      // Down for ten days.
      await G.scheduleTick(new Date("2027-04-07T12:00:00Z"));
      await G.scheduleTick(new Date("2027-04-07T12:01:00Z"));
      assert.equal((await runs(id)).length, 3);
      assert.equal((await flow(id)).nextRunAt!.toISOString(), "2027-04-08T08:00:00.000Z");
      await drain(new Date("2027-04-07T12:02:00Z"));
      assert.equal((await rowsOf(other.id)).length, 3);
    });

    await t.test("at most 60 runs of a workflow start in a minute; the rest wait", async () => {
      const id = await publish(chain(trigger({ kind: "schedule", every: "day", at: "09:00" }), addOther("many")));
      const [v] = [...(await db.execute<{ id: string }>(sql`select published_version_id as id from workflows where id = ${id}`))];
      const rs = await db.insert(workflowRuns).values(Array.from({ length: 65 }, (_, i) => ({ workspaceId: w.A.id, workflowId: id, versionId: v.id, triggerKey: `zz${i}` }))).returning();
      await db.insert(workflowSteps).values(rs.map((r) => ({ workspaceId: w.A.id, runId: r.id, nodeId: "t", status: "queued" as const })));
      const now = Date.now() + 1000;
      for (let i = 0; i < 6; i++) await G.workflowsTick(new Date(now + i));
      const started = async () => (await db.select().from(workflowSteps).where(and(eq(workflowSteps.workspaceId, w.A.id), eq(workflowSteps.nodeId, "t"), eq(workflowSteps.status, "done")))).length;
      assert.equal(await started(), 60);
      for (let i = 0; i < 3; i++) await G.workflowsTick(new Date(now + 2 * MIN + i));
      assert.equal(await started(), 65);
    });

    await t.test("a webhook step can't call this app's own incoming address", async () => {
      const [hook] = await db.insert(webhookEndpoints).values({ workspaceId: w.A.id, direction: "out", name: "ZZ self", url: "https://pbs.example.com/api/connectors/webhook/zz", tableIds: [table.id], events: ["row.created"], sealedSecret: "x", createdBy: admin.id }).returning();
      try {
        const id = await save(chain(trigger(), node("h", "connector", { connector: "webhook", endpointId: hook.id })));
        const p = await A.publishWorkflow(id);
        assert.ok(!p.ok && /leads back into this app/.test(p.error));
      } finally {
        await db.delete(webhookEndpoints).where(eq(webhookEndpoints.id, hook.id));
      }
    });

    /** Runs of a published workflow put in the queue by hand. */
    const queue = async (workflowId: string, n: number, key: string, set: Partial<typeof workflowSteps.$inferInsert> = {}, run: Partial<typeof workflowRuns.$inferInsert> = {}) => {
      const [v] = [...(await db.execute<{ id: string }>(sql`select published_version_id as id from workflows where id = ${workflowId}`))];
      const rs = await db.insert(workflowRuns).values(Array.from({ length: n }, (_, i) => ({ workspaceId: w.A.id, workflowId, versionId: v.id, triggerKey: `${key}${i}`, ...run }))).returning();
      return db.insert(workflowSteps).values(rs.map((r) => ({ workspaceId: w.A.id, runId: r.id, nodeId: "t", status: "queued" as const, nextAt: new Date(), ...set }))).returning();
    };
    const daily = () => trigger({ kind: "schedule", every: "day", at: "09:00" });
    const doneSteps = async (workflowId: string) => [...(await db.execute<{ n: number }>(sql`select count(*)::int as n from workflow_steps s join workflow_runs r on r.id = s.run_id where r.workflow_id = ${workflowId} and s.status = 'done'`))][0].n;

    await t.test("held starts are moved to when there is room, and don't hold up another workflow", async () => {
      const big = await publish(chain(daily(), addOther("big")));
      const small = await publish(chain(daily(), addOther("one", "c1"), addOther("two", "c2")));
      const now = Date.now() + 1000;
      await queue(big, 250, "big", { nextAt: new Date(now - MIN) });
      await queue(small, 1, "small", { nextAt: new Date(now - 1000) });
      for (let i = 0; i < 4; i++) await G.workflowsTick(new Date(now + i));
      assert.equal(await doneSteps(small), 3);
      const left = [...(await db.execute<{ soon: number; all: number; last: string }>(sql`
        select count(*) filter (where s.next_at <= ${new Date(now + 30_000).toISOString()}::timestamptz)::int as soon, count(*)::int as all, max(s.next_at) as last
        from workflow_steps s join workflow_runs r on r.id = s.run_id where r.workflow_id = ${big} and s.node_id = 't' and s.status = 'queued'`))][0];
      assert.equal(left.all, 190);
      assert.equal(left.soon, 0, "none is looked at again before there is room");
      assert.ok(new Date(left.last).getTime() >= now + 3 * MIN, "60 a minute");
    });

    await t.test("one row started 30 times within an hour is a loop, at any rate: paused with the reason", async () => {
      const id = await publish(chain(daily(), addOther("loop")));
      await db.update(workflows).set({ updatedAt: new Date(Date.now() - 2 * 3600_000) }).where(eq(workflows.id, id));
      const r = await mkRow(table.id, "ZZ looping");
      const now = Date.now();
      // Well under 60 a minute: one every 100 seconds.
      for (let i = 1; i <= 29; i++) await queue(id, 1, `l${i}-`, { status: "done", attempts: 1, updatedAt: new Date(now - i * 100_000) }, { rowId: r.id, startedAt: new Date(now - i * 100_000) });
      await queue(id, 1, "edit", {}, { rowId: r.id, startedAt: new Date(now) });
      await G.workflowsTick(new Date(now + 1000));
      assert.equal((await flow(id)).status, "paused");
      const got = await A.getWorkflow(id);
      assert.ok(got.ok && /feeding itself/.test(got.data.stopped!));
      assert.ok((await items(admin.id)).some((n) => (n.detail as { href?: string } | null)?.href === `/settings/organisation/workflows/${id}`));
      // The reason stays after the workflow is renamed.
      assert.ok((await A.saveWorkflow(id, { name: "ZZ renamed" })).ok);
      const after = await A.getWorkflow(id);
      assert.ok(after.ok && /feeding itself/.test(after.data.stopped!));
      // Turned on again, the old starts are not counted against it.
      assert.ok((await A.setWorkflowStatus(id, "active")).ok);
      await queue(id, 1, "again", {}, { rowId: r.id, startedAt: new Date() });
      await G.workflowsTick(new Date(Date.now() + 1000));
      assert.equal((await flow(id)).status, "active");
    });

    await t.test("many different rows are only held back, never paused", async () => {
      const id = await publish(chain(daily(), addOther("busy")));
      await db.update(workflows).set({ updatedAt: new Date(Date.now() - 2 * 3600_000) }).where(eq(workflows.id, id));
      const now = Date.now();
      const rows = [await mkRow(table.id, "ZZ busy 1"), await mkRow(table.id, "ZZ busy 2")];
      for (let minute = 1; minute <= 6; minute++) await queue(id, 70, `m${minute}-`, { status: "done", attempts: 1, updatedAt: new Date(now - minute * MIN + 5_000) }, { startedAt: new Date(now - minute * MIN) });
      await queue(id, 1, "a", {}, { rowId: rows[0].id, startedAt: new Date(now) });
      await queue(id, 1, "b", {}, { rowId: rows[1].id, startedAt: new Date(now) });
      await G.workflowsTick(new Date(now + 1000));
      assert.equal((await flow(id)).status, "active");
    });

    await t.test("a held start is not overtaken by newer ones", async () => {
      const id = await publish(chain(daily(), addOther("order")));
      const now = Date.now() + 1000;
      await queue(id, 60, "full", { status: "done", attempts: 1, updatedAt: new Date(now - 30_000) });
      const old = await queue(id, 80, "old", { nextAt: new Date(now + 90_000), createdAt: new Date(now - 5 * MIN) });
      const fresh = await queue(id, 30, "new", { nextAt: new Date(now - 100), createdAt: new Date(now - 1000) });
      await G.workflowsTick(new Date(now));
      const at = new Map((await db.select().from(workflowSteps).where(eq(workflowSteps.workspaceId, w.A.id))).map((s) => [s.id, s.nextAt?.getTime() ?? 0]));
      assert.ok(Math.max(...old.map((s) => at.get(s.id)!)) <= Math.min(...fresh.map((s) => at.get(s.id)!)));
    });

    await t.test("starts held back for an hour: the publisher is told once, and it stays on", async () => {
      const id = await publish(chain(daily(), addOther("late")));
      await db.update(workflows).set({ updatedAt: new Date(Date.now() - 2 * 3600_000) }).where(eq(workflows.id, id));
      const now = Date.now() + 1000;
      await queue(id, 60, "full", { status: "done", attempts: 1, updatedAt: new Date(now - 30_000) });
      await queue(id, 3, "old", { nextAt: new Date(now - 100), createdAt: new Date(now - 61 * MIN) });
      const told = async () => (await items(admin.id)).filter((n) => (n.detail as { href?: string } | null)?.href === `/settings/organisation/workflows/${id}`);
      await G.workflowsTick(new Date(now));
      assert.equal((await told()).length, 1);
      await G.workflowsTick(new Date(now + 2 * MIN));
      assert.equal((await told()).length, 1);
      assert.equal((await flow(id)).status, "active");
    });

    await t.test("a step left parked under a workflow that is on is woken", async () => {
      const id = await publish(chain(daily(), addOther("unparked")));
      await queue(id, 1, "p", { nextAt: new Date("9999-01-01T00:00:00Z") });
      await G.scheduleTick();
      await drain();
      assert.ok((await rowsOf(other.id)).some((p) => p.title === "unparked"));
    });

    await t.test("a paused workflow's steps leave the queue, and come back when it is turned on", async () => {
      const id = await publish(chain(daily(), addOther("parked")));
      const [queued] = await queue(id, 1, "p");
      assert.ok((await A.setWorkflowStatus(id, "paused")).ok);
      await G.scheduleTick();
      const parked = (await db.select().from(workflowSteps).where(eq(workflowSteps.id, queued.id)))[0]!;
      assert.ok(parked.nextAt!.getUTCFullYear() > 9000, "out of the way of the 5 s tick");
      assert.ok((await A.setWorkflowStatus(id, "active")).ok);
      await drain();
      assert.deepEqual((await rowsOf(other.id)).map((p) => p.title), ["parked"]);
    });

    await t.test("a failed step is tried again later, counted from when it failed", async () => {
      const id = await publish(chain(daily()));
      const [queued] = await queue(id, 1, "slow");
      S.testHooks.beforeCommit = async () => {
        await new Promise((done) => setTimeout(done, 1500));
        throw new Error("slow failure");
      };
      const now = Date.now();
      await G.workflowsTick(new Date(now));
      const again = (await db.select().from(workflowSteps).where(eq(workflowSteps.id, queued.id)))[0]!;
      assert.ok(again.nextAt!.getTime() >= now + 1500 + 30_000, `retried ${again.nextAt!.getTime() - now} ms after the tick began`);
    });

    await t.test("a save from a screen that is out of date is refused, and so is its publish", async () => {
      const id = await save(chain(trigger(), setNote("first")), "ZZ shared");
      const opened = await A.getWorkflow(id);
      assert.ok(opened.ok);
      // Another admin saves in the meantime.
      const theirs = await A.saveWorkflow(id, { name: "ZZ theirs", graph: chain(trigger(), setNote("second")), revision: opened.data.revision });
      assert.ok(theirs.ok, theirs.ok ? "" : theirs.error);
      const mine = await A.saveWorkflow(id, { name: "ZZ mine", graph: chain(trigger(), setNote("third")), revision: opened.data.revision });
      assert.ok(!mine.ok && /changed this workflow/.test(mine.error));
      assert.equal((await flow(id)).name, "ZZ theirs");
      const late = await A.publishWorkflow(id, opened.data.revision);
      assert.ok(!late.ok && /changed this workflow/.test(late.error));
      // Their own next save goes through with the revision they were given.
      assert.ok(theirs.ok && (await A.saveWorkflow(id, { name: "ZZ theirs 2", revision: theirs.data.revision })).ok);
      // Pausing and turning on change nothing that was loaded.
      const now = await A.getWorkflow(id);
      assert.ok(now.ok && (await A.publishWorkflow(id, now.data.revision)).ok);
      assert.ok((await A.setWorkflowStatus(id, "paused")).ok);
      assert.ok(now.ok && (await A.saveWorkflow(id, { name: "ZZ theirs 3", revision: now.data.revision })).ok);
    });

    await t.test("a wait for a date is not looked at until the row changes, a day passes or the date comes", async () => {
      const id = await publish(chain(trigger(), node("w", "wait", { kind: "until", propId: due.id, offsetDays: 0, at: "09:00" }), addOther("woken")));
      const r = await mkRow(table.id, "ZZ sleeper", { [due.id]: new Date(Date.now() + 30 * DAY).toISOString().slice(0, 10) });
      await set(r.id, status.id, "ready");
      await go();
      const [run] = await runs(id);
      const waiting = await step(run.id, "w");
      assert.ok(waiting.nextAt!.getTime() > Date.now() + 23 * 3600_000, "looked at once a day");
      // The date moves to the past: the change wakes it at once.
      await set(r.id, due.id, "2026-01-01");
      await go();
      assert.equal((await rowsOf(other.id)).length, 1);
    });

    await t.test("a slow service holds up only its own workflow's organisation lanes; a claim's lease starts when it is taken", async () => {
      const slow = await publish(chain(daily()));
      const quick = await publish(chain(daily()));
      const now = Date.now() + 1000;
      const [v] = [...(await db.execute<{ id: string }>(sql`select published_version_id as id from workflows where id = ${quick}`))];
      // The same trigger-only workflow in the other organisation.
      const [theirs] = await db.insert(workflows).values({ workspaceId: w.B.id, name: "ZZ b flow", status: "active", draft: chain(daily()) as never, createdBy: w.bOwner.id }).returning();
      const [{ graph }] = [...(await db.execute<{ graph: unknown }>(sql`select graph from workflow_versions where id = ${v.id}`))];
      const [bv] = await db.insert(schema.workflowVersions).values({ workspaceId: w.B.id, workflowId: theirs.id, number: 1, graph: graph as never, publishedBy: w.bOwner.id }).returning();
      await db.update(workflows).set({ publishedVersionId: bv.id }).where(eq(workflows.id, theirs.id));
      const [brun] = await db.insert(workflowRuns).values({ workspaceId: w.B.id, workflowId: theirs.id, versionId: bv.id, triggerKey: "zz" }).returning();
      await db.insert(workflowSteps).values({ workspaceId: w.B.id, runId: brun.id, nodeId: "t", status: "queued", nextAt: new Date(now - 100) });
      await queue(slow, 8, "s", { nextAt: new Date(now - 2000) });
      const took: Record<string, number> = {};
      const lease: number[] = [];
      let at = 0;
      S.testHooks.beforeCommit = (s) => void lease.push(s.nextAt!.getTime() - now - 5 * MIN);
      S.testHooks.afterCommit = async (s) => {
        if (s.workspaceId === w.B.id) took.other = Date.now() - at;
        else await new Promise((done) => setTimeout(done, 400));
      };
      at = Date.now();
      try {
        await G.workflowsTick(new Date(now));
        assert.ok(took.other < 400, `the other organisation waited ${took.other} ms`);
        assert.equal(await doneSteps(slow), 8);
        assert.ok(Math.max(...lease) >= 700, `the last claim's lease counted from the tick's start: ${Math.max(...lease)}`);
      } finally {
        await db.delete(workflows).where(eq(workflows.id, theirs.id));
      }
    });

    await t.test("orphaned approvals are all announced, a batch at a time", async () => {
      const id = await publish(chain(daily()));
      const made = await queue(id, 3, "orph", { status: "waiting", nodeId: "t", nextAt: null }, { status: "waiting" });
      const size = G.pace.orphans;
      G.pace.orphans = 2;
      try {
        await G.scheduleTick();
        await G.scheduleTick();
        const told = new Set((await items(admin.id)).map((n) => (n.detail as { href?: string } | null)?.href));
        for (const s of made) assert.ok(told.has(`/approvals/${s.id}`));
      } finally {
        G.pace.orphans = size;
      }
    });

    await t.test("after 90 days: a paused workflow's waiting runs end, and versions no run uses are removed", async () => {
      const id = await publish(chain(daily()));
      const first = (await flow(id)).publishedVersionId!;
      as(admin);
      assert.ok((await A.publishWorkflow(id)).ok);
      await queue(id, 1, "old", { status: "waiting", nextAt: new Date(Date.now() + DAY) }, { status: "waiting" });
      await db.update(workflows).set({ status: "paused" }).where(eq(workflows.id, id));
      await G.scheduleTick(new Date(Date.now() + 80 * DAY));
      assert.equal((await runs(id))[0].status, "waiting");
      await G.scheduleTick(new Date(Date.now() + 100 * DAY));
      assert.equal((await runs(id))[0].status, "cancelled");
      const versions = [...(await db.execute<{ id: string }>(sql`select id from workflow_versions where workflow_id = ${id}`))].map((v) => v.id);
      assert.deepEqual(versions, [(await flow(id)).publishedVersionId]);
      assert.ok(!versions.includes(first));
    });

    await t.test("date reached: a time moved later the same day fires again", async () => {
      const id = await publish(chain(trigger({ kind: "date_reached", tableId: table.id, propId: due.id, offsetDays: 0 }), addOther("timed")));
      const day = new Date(Date.now() + 2 * DAY).toISOString().slice(0, 10);
      const r = await mkRow(table.id, "ZZ timed", { [due.id]: `${day}T10:00` });
      await G.scheduleTick(new Date(`${day}T10:00:30Z`));
      await set(r.id, due.id, `${day}T17:00`);
      await G.scheduleTick(new Date(`${day}T17:00:30Z`));
      await G.scheduleTick(new Date(`${day}T17:01:30Z`));
      assert.equal((await runs(id)).length, 2);
    });

    await t.test("an approval asked again after a crash is the same person's as the task", async () => {
      let died = false;
      S.testHooks.beforeCommit = (s) => {
        if (died || s.nodeId !== "a") return;
        died = true;
        throw new Error("crash");
      };
      const x = await asked({ kind: "field", propId: lead.id }, { [lead.id]: [w.member.id] });
      await set(x.r.id, lead.id, [w.member2.id]);
      await drain(new Date(Date.now() + 10 * MIN));
      const [task] = await rowsOf(tasks.id);
      const again = await step(x.run.id, "a");
      assert.equal(again.status, "waiting", again.error ?? "");
      assert.equal(again.assigneeId, w.member.id);
      assert.deepEqual([task.props![owns.id]].flat(), [w.member.id]);
    });

    await t.test("a workflow says when there is something new to publish", async () => {
      const graph = chain(trigger(), setNote("x"));
      const id = await save(graph);
      const changed = async () => {
        const got = await A.getWorkflow(id);
        assert.ok(got.ok);
        return got.data.changed;
      };
      assert.equal(await changed(), true);
      assert.ok((await A.publishWorkflow(id)).ok);
      assert.equal(await changed(), false);
      // Only moved on the canvas: nothing new.
      await A.saveWorkflow(id, { graph: { ...graph, nodes: graph.nodes.map((n) => ({ ...n, position: { x: 5, y: 9 } })) } });
      assert.equal(await changed(), false);
      await A.saveWorkflow(id, { graph: chain(trigger(), setNote("y")) });
      assert.equal(await changed(), true);
    });

    await t.test("a trial with a row changes nothing", async () => {
      const id = await save(chain(trigger(), node("if", "condition", is(note.id, "yes")), setNote("trial")));
      await db.update(workflows).set({ draft: { nodes: [trigger(), node("if", "condition", is(note.id, "yes")), setNote("trial")], edges: [{ from: "t", to: "if" }, { from: "if", to: "u", branch: "yes" }] } }).where(eq(workflows.id, id));
      const r = await mkRow(table.id, "ZZ trial", { [note.id]: "yes" });
      as(admin);
      const out = await A.testWorkflow(id, r.id);
      assert.ok(out.ok, out.ok ? "" : out.error);
      assert.deepEqual(out.data.map((s) => [s.nodeId, s.outcome]), [["t", "start"], ["if", "yes"], ["u", "would_run"]]);
      assert.equal((await row(r.id)).props![note.id], "yes");
      assert.equal((await runs(id)).length, 0);
    });

    await t.test("another organisation sees and does nothing", async () => {
      const x = await asked({ kind: "user", userId: w.member.id });
      as(w.bOwner);
      const list = await A.listWorkflows();
      assert.ok(list.ok && list.data.length === 0);
      for (const f of [() => A.getWorkflow(x.id), () => A.saveWorkflow(x.id, { name: "ZZ theirs" }), () => A.publishWorkflow(x.id), () => A.setWorkflowStatus(x.id, "paused"), () => A.deleteWorkflow(x.id), () => A.listRuns(x.id), () => A.getRun(x.run.id), () => A.cancelRun(x.run.id), () => A.retryStep(x.step.id), () => A.testWorkflow(x.id, x.r.id), () => A.getApproval(x.step.id)])
        assert.equal((await f()).ok, false);
      assert.equal((await flow(x.id)).status, "active");
    });
  } finally {
    await slack.close();
    await clear().catch(() => {});
    await db.execute(sql`delete from database_views where database_page_id = ${table.id}`);
    await w.cleanup();
  }
  // Notes: Rows is loaded so a crash test can't pass against a stub writer.
  assert.equal(typeof Rows.writeRow, "function");
});
