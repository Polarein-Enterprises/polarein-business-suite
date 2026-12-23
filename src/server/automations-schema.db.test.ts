/*
 * 7.9 phase 0 schema against Postgres (skipped without DATABASE_URL; run alone with
 * pnpm exec tsx --env-file=.env --test src/server/automations-schema.db.test.ts). Own workspace "ZZ automations-schema", removed at the end.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import { eq, sql } from "drizzle-orm";
import {
  alertRuleFires, alertRuleMutes, alertRules, connections, connectionSecrets, connectorEvents, outboxEvents, pages, rowChangeLog,
  users, webhookDeliveries, webhookEndpoints, workflowRuns, workflows, workflowSteps, workflowVersions, workspaces,
} from "./db/schema";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;
const file = new URL("../../docs/migrations/7.9-automations.sql", import.meta.url);

test("7.9 schema: file reruns, constraints, the outbox trigger", { skip, timeout: 60_000 }, async () => {
  const { db } = await import("./db");
  const fails = async (fn: () => Promise<unknown>, re: RegExp) => {
    await assert.rejects(fn(), (e: unknown) => {
      const c = (e as { cause?: { message?: string; constraint_name?: string } }).cause;
      return re.test(`${(e as Error).message} ${c?.message ?? ""} ${c?.constraint_name ?? ""}`);
    });
  };
  const { default: postgres } = await import("postgres");
  const raw = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
  const count = async () => (await raw`select (select count(*) from pg_constraint)::int + (select count(*) from pg_indexes)::int + (select count(*) from pg_policies)::int + (select count(*) from pg_trigger)::int as n`)[0].n as number;
  await raw.unsafe(readFileSync(file, "utf8"));
  const before = await count();
  await raw.unsafe(readFileSync(file, "utf8"));
  assert.equal(await count(), before, "a second run adds nothing");

  const [ws] = await db.insert(workspaces).values({ name: "ZZ automations-schema" }).returning();
  try {
    const [u] = await db.insert(users).values({ workspaceId: ws.id, email: `zz-as-${randomUUID()}@example.com`, name: "ZZ", role: "owner" }).returning();
    const base = { workspaceId: ws.id, ownerId: u.id, createdBy: u.id };
    const [table] = await db.insert(pages).values({ ...base, title: "ZZ table", kind: "database", position: "a0" }).returning();
    const [plain] = await db.insert(pages).values({ ...base, title: "ZZ page", position: "a1" }).returning();
    const addRow = async (parentId = table.id, props: Record<string, unknown> = {}) =>
      (await db.insert(pages).values({ ...base, parentId, title: "ZZ row", props, position: `a${randomUUID()}` }).returning())[0];
    const events = async () => db.select().from(outboxEvents).where(eq(outboxEvents.workspaceId, ws.id)).orderBy(outboxEvents.id);
    const logs = async () => db.select().from(rowChangeLog).where(eq(rowChangeLog.workspaceId, ws.id)).orderBy(rowChangeLog.at);
    const clear = async () => {
      await db.delete(outboxEvents).where(eq(outboxEvents.workspaceId, ws.id));
      await db.delete(rowChangeLog).where(eq(rowChangeLog.workspaceId, ws.id));
    };
    const set = (id: string, values: Partial<typeof pages.$inferInsert>) => db.update(pages).set(values).where(eq(pages.id, id));

    /* constraints */
    const rule = { workspaceId: ws.id, tableId: table.id, name: "ZZ rule", scope: "table" as const, triggerKind: "enters_view" as const, triggerConfig: { viewId: randomUUID() }, recipients: { personProps: [], roles: [], userIds: [u.id], rowClient: false }, channels: ["inbox" as const], createdBy: u.id };
    for (const [bad, re] of [
      [{ name: "" }, /name_check/], [{ scope: "x" }, /scope_check/], [{ triggerKind: "x" }, /trigger_kind_check/], [{ channels: [] }, /channels_check/],
      [{ channels: ["sms"] }, /channels_check/], [{ channels: ["slack"] }, /slack_target_check/], [{ messageTemplate: "m".repeat(501) }, /message_template_check/], [{ status: "x" }, /status_check/],
    ] as const) await fails(() => db.insert(alertRules).values({ ...rule, ...(bad as object) }), re);

    /* nothing watches: nothing is written */
    const quiet = await addRow();
    await set(quiet.id, { title: "ZZ quiet" });
    await set(quiet.id, { deletedAt: new Date() });
    await set(quiet.id, { deletedAt: null });
    assert.deepEqual([await events(), await logs()], [[], []]);
    // a paused rule, a date rule, a draft workflow and a paused endpoint watch nothing
    await db.insert(alertRules).values([{ ...rule, status: "paused" }, { ...rule, triggerKind: "date_reached" }]);
    await db.insert(workflows).values({ workspaceId: ws.id, name: "ZZ draft", triggerTableId: table.id });
    await db.insert(webhookEndpoints).values({ workspaceId: ws.id, direction: "out", name: "ZZ paused", status: "paused", tableIds: [table.id] });
    await addRow();
    assert.deepEqual(await events(), []);

    /* each kind of watcher alone */
    for (const [on, off] of [
      [() => db.insert(alertRules).values(rule), () => db.delete(alertRules).where(eq(alertRules.workspaceId, ws.id))],
      [() => db.insert(webhookEndpoints).values({ workspaceId: ws.id, direction: "out", name: "ZZ out", tableIds: [table.id] }), () => db.delete(webhookEndpoints).where(eq(webhookEndpoints.workspaceId, ws.id))],
      [() => db.insert(workflows).values({ workspaceId: ws.id, name: "ZZ on", status: "active", triggerKind: "form_submitted", triggerTableId: table.id }), () => db.delete(workflows).where(eq(workflows.workspaceId, ws.id))],
    ]) {
      await on!();
      await clear();
      await addRow();
      assert.equal((await events()).length, 1);
      await off!();
    }

    /* a watched table: insert, update, delete, restore */
    await db.insert(alertRules).values(rule);
    await clear();
    const row = await addRow(table.id, { a: 1 });
    await set(row.id, { props: { a: 2 }, lastEditedBy: u.id, lastEditedAt: new Date() });
    await set(row.id, { computed: { f: 3 } });
    await set(row.id, { deletedAt: new Date(), deletedBy: u.id });
    await set(row.id, { title: "ZZ in trash" });
    await set(row.id, { deletedAt: null });
    const got = await events();
    assert.deepEqual(got.map((e) => [e.kind, e.tableId, e.rowId, e.actorId]), [
      ["row.created", table.id, row.id, u.id], ["row.updated", table.id, row.id, u.id], ["row.updated", table.id, row.id, null],
      ["row.deleted", table.id, row.id, u.id], ["row.created", table.id, row.id, null], // a restore does not say who
    ]);
    assert.deepEqual(got[0]!.before, null);
    assert.deepEqual([got[0]!.after?.title, got[0]!.after?.props, got[0]!.after?.computed, got[0]!.after?.meta.createdBy], ["ZZ row", { a: 1 }, {}, u.id]);
    assert.deepEqual([got[1]!.before?.props, got[1]!.after?.props], [{ a: 1 }, { a: 2 }]);
    assert.deepEqual([got[2]!.before?.computed, got[2]!.after?.computed], [{}, { f: 3 }]);
    assert.deepEqual([got[3]!.before?.title, got[3]!.after], ["ZZ row", null]);
    assert.deepEqual([got[4]!.before, got[4]!.after?.title], [null, "ZZ in trash"]);
    assert.deepEqual([got[0]!.source, got[0]!.attempts, got[0]!.doneAt], [null, 0, null]);

    /* unchanged tracked fields, untracked fields, pages that are not rows */
    await clear();
    await set(row.id, { title: "ZZ in trash", props: { a: 2 }, computed: { f: 3 } });
    await set(row.id, { position: "a9", updatedAt: new Date() });
    await set(plain.id, { title: "ZZ renamed" });
    await addRow(plain.id);
    assert.deepEqual(await events(), []);

    /* pbs.change_source: the log, watched or not, and the event's source */
    const source = { kind: "workflow" as const, id: randomUUID(), label: "Workflow: ZZ" };
    const asSource = (fn: (tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) => Promise<unknown>) =>
      db.transaction(async (tx) => {
        await tx.execute(sql`select set_config('pbs.change_source', ${JSON.stringify(source)}, true)`);
        await fn(tx);
      });
    let made = "";
    await asSource(async (tx) => {
      const [r] = await tx.insert(pages).values({ ...base, parentId: table.id, title: "ZZ new", props: { a: 1 }, position: "b0" }).returning();
      made = r.id;
      await tx.update(pages).set({ props: { a: 1, b: 2 } }).where(eq(pages.id, r.id));
      await tx.update(pages).set({ computed: { f: 1 } }).where(eq(pages.id, r.id)); // a recalculation is not logged
    });
    assert.deepEqual((await logs()).map((l) => [l.pageId, l.kind, l.sourceId, l.label, l.propIds.sort(), l.created]), [
      [made, "workflow", source.id, source.label, ["a", "title"], true],
      [made, "workflow", source.id, source.label, ["b"], false],
    ]);
    assert.deepEqual((await events())[0]!.source, source);
    await db.delete(alertRules).where(eq(alertRules.workspaceId, ws.id));
    await clear();
    await asSource((tx) => tx.update(pages).set({ title: "ZZ again" }).where(eq(pages.id, made)));
    assert.deepEqual([(await events()).length, (await logs()).map((l) => l.propIds)], [0, [["title"]]]);
    await set(made, { title: "ZZ by a person" }); // the setting ended with its transaction
    assert.equal((await logs()).length, 1);

    /* the same as pbs_app, under the organisation's policies (PBS_RLS=1) */
    await db.insert(alertRules).values(rule);
    await clear();
    await raw.begin(async (tx) => {
      await tx`select set_config('app.workspace_id', ${ws.id}, true), set_config('role', 'pbs_app', true), set_config('pbs.change_source', ${JSON.stringify(source)}, true)`;
      await tx`update pages set title = 'ZZ limited' where id = ${made}`;
    });
    assert.deepEqual([(await events()).length, (await logs()).length], [1, 1]);

    /* R1: one save's events share `at`. R4: a change that does not say who names nobody, not the last editor */
    await clear();
    await db.transaction(async (tx) => {
      await tx.update(pages).set({ props: { a: 3 } }).where(eq(pages.id, made));
      await tx.update(pages).set({ computed: { f: 9 } }).where(eq(pages.id, made));
    });
    const save = await events();
    assert.deepEqual([save.length, save[0]!.at.getTime() === save[1]!.at.getTime(), save[0]!.actorId], [2, true, null]);

    /* S20, S22: a move is deleted there and created here; a restore says so; only row-change workflows watch */
    const [other] = await db.insert(pages).values({ ...base, title: "ZZ table 2", kind: "database", position: "a2" }).returning();
    const [rule2] = await db.insert(alertRules).values({ ...rule, tableId: other.id }).returning();
    await clear();
    await set(made, { parentId: other.id });
    assert.deepEqual((await events()).map((e) => [e.kind, e.tableId, e.actorId, e.restored]), [["row.deleted", table.id, null, false], ["row.created", other.id, null, false]]);
    await clear();
    await set(made, { parentId: plain.id }); // out of every table
    await set(made, { parentId: table.id }); // back in, from a plain page
    assert.deepEqual((await events()).map((e) => [e.kind, e.tableId]), [["row.deleted", other.id], ["row.created", table.id]]);
    await clear();
    await set(made, { rowNumber: 7 });
    await set(made, { deletedAt: new Date() });
    await set(made, { deletedAt: null });
    const moved = await events();
    assert.deepEqual(moved.map((e) => [e.kind, e.restored]), [["row.updated", false], ["row.deleted", false], ["row.created", true]]);
    assert.equal(moved[2]!.after?.meta.number, 7);
    assert.equal(moved[2]!.after?.meta.createdBy, u.id);
    assert.match(moved[2]!.after!.meta.createdAt, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    await db.delete(alertRules).where(eq(alertRules.id, rule2.id));
    await db.delete(alertRules).where(eq(alertRules.tableId, table.id));
    await db.insert(workflows).values(["webhook", "schedule", "date_reached"].map((triggerKind) => ({ workspaceId: ws.id, name: "ZZ no rows", status: "active" as const, triggerKind: triggerKind as never, triggerTableId: table.id })));
    await clear();
    await set(made, { title: "ZZ unwatched again" });
    assert.deepEqual(await events(), []);
    await db.insert(alertRules).values(rule);

    /* S6: an edit of a watched row does not wait for whoever holds the organisation's row (the Trash purge) */
    const holder = postgres(process.env.DATABASE_URL!, { max: 1 });
    try {
      await holder.begin(async (held) => {
        await held`select 1 from workspaces where id = ${ws.id} for update`;
        await raw.begin(async (tx) => {
          await tx`set local lock_timeout = '2s'`;
          await tx`update pages set title = 'ZZ during the purge' where id = ${made}`;
        });
      });
    } finally {
      await holder.end();
    }
    assert.equal((await events()).length, 1);

    /* comment events are unique per row and comment */
    const comment = { workspaceId: ws.id, tableId: table.id, rowId: made, kind: "comment.created" as const, commentId: "c1" };
    await db.insert(outboxEvents).values(comment);
    await fails(() => db.insert(outboxEvents).values(comment), /outbox_events_comment/);
    await fails(() => db.insert(outboxEvents).values({ ...comment, kind: "x" as never, commentId: "c2" }), /kind_check/);

    /* the other tables' constraints */
    const [r1] = await db.insert(alertRules).values({ ...rule, channels: ["slack"], slackTarget: { kind: "dm" } }).returning();
    const fire = { workspaceId: ws.id, ruleId: r1.id, rowId: made, fireKey: "due:2026-12-09" };
    await db.insert(alertRuleFires).values(fire);
    await fails(() => db.insert(alertRuleFires).values(fire), /alert_rule_fires_once/);
    await db.insert(alertRuleMutes).values({ workspaceId: ws.id, ruleId: r1.id, userId: u.id });
    await fails(() => db.insert(alertRuleMutes).values({ workspaceId: ws.id, ruleId: r1.id, userId: u.id }), /alert_rule_mutes/);

    const conn = { workspaceId: ws.id, connectorKey: "slack" as const, name: "ZZ Slack", externalId: `T-${randomUUID()}`, createdBy: u.id };
    const [c1] = await db.insert(connections).values(conn).returning();
    assert.deepEqual([c1.status, c1.reach, c1.config, c1.scopes], ["active", {}, {}, []]);
    await fails(() => db.insert(connections).values(conn), /connections_external/);
    await db.update(connections).set({ status: "disconnected" }).where(eq(connections.id, c1.id));
    const [c2] = await db.insert(connections).values(conn).returning();
    await fails(() => db.insert(connections).values({ ...conn, connectorKey: "x" as never }), /connector_key_check/);
    await fails(() => db.update(connections).set({ status: "x" as never }).where(eq(connections.id, c2.id)), /status_check/);
    await db.insert(connectionSecrets).values({ connectionId: c2.id, workspaceId: ws.id, sealed: "v1.x" });

    const [ep] = await db.insert(webhookEndpoints).values({ workspaceId: ws.id, direction: "in", name: "ZZ in", targetTableId: table.id, tokenHash: randomUUID() }).returning();
    await fails(() => db.insert(webhookEndpoints).values({ workspaceId: ws.id, direction: "in", name: "ZZ in 2", tokenHash: ep.tokenHash }), /token_hash/);
    await fails(() => db.update(webhookEndpoints).set({ events: ["x" as never] }).where(eq(webhookEndpoints.id, ep.id)), /events_check/);
    await fails(() => db.update(webhookEndpoints).set({ direction: "x" as never }).where(eq(webhookEndpoints.id, ep.id)), /direction_check/);
    const line = { workspaceId: ws.id, direction: "in" as const, status: "ok" as const, summary: "ZZ", externalEventId: "d1" };
    // a failed or refused call does not count as seen: the same id can be sent again, and then succeed
    for (const parent of [{ endpointId: ep.id }, { connectionId: c2.id }])
      await db.insert(connectorEvents).values([{ ...line, ...parent, status: "failed" }, { ...line, ...parent, status: "failed" }, { ...line, ...parent, status: "refused" }]);
    await db.insert(connectorEvents).values({ ...line, endpointId: ep.id });
    await db.insert(connectorEvents).values({ ...line, connectionId: c2.id });
    await fails(() => db.insert(connectorEvents).values({ ...line, endpointId: ep.id }), /endpoint_replay/);
    await fails(() => db.insert(connectorEvents).values({ ...line, connectionId: c2.id }), /connection_replay/);
    await fails(() => db.insert(connectorEvents).values({ ...line, externalEventId: null }), /one_parent_check/);
    await fails(() => db.insert(connectorEvents).values({ ...line, connectionId: c2.id, endpointId: ep.id, externalEventId: null }), /one_parent_check/);
    await fails(() => db.insert(connectorEvents).values({ ...line, endpointId: ep.id, externalEventId: null, summary: "s".repeat(301) }), /summary_check/);
    const delivery = { workspaceId: ws.id, endpointId: ep.id, eventId: randomUUID(), event: "row.created", payload: {} };
    await db.insert(webhookDeliveries).values(delivery);
    await fails(() => db.insert(webhookDeliveries).values(delivery), /webhook_deliveries_once/);

    const [wf] = await db.insert(workflows).values({ workspaceId: ws.id, name: "ZZ flow", createdBy: u.id }).returning();
    assert.deepEqual([wf.status, wf.draft], ["draft", { nodes: [], edges: [] }]);
    await fails(() => db.update(workflows).set({ triggerKind: "x" as never }).where(eq(workflows.id, wf.id)), /trigger_kind_check/);
    const [v] = await db.insert(workflowVersions).values({ workspaceId: ws.id, workflowId: wf.id, number: 1, graph: {} }).returning();
    await fails(() => db.insert(workflowVersions).values({ workspaceId: ws.id, workflowId: wf.id, number: 1, graph: {} }), /workflow_versions_number/);
    await db.update(workflows).set({ publishedVersionId: v.id }).where(eq(workflows.id, wf.id));
    const run = { workspaceId: ws.id, workflowId: wf.id, versionId: v.id, triggerKey: "k", rowId: made };
    const [started] = await db.insert(workflowRuns).values(run).returning();
    await fails(() => db.insert(workflowRuns).values(run), /workflow_runs_trigger/);
    const step = { workspaceId: ws.id, runId: started.id, nodeId: "t" };
    await db.insert(workflowSteps).values(step);
    await fails(() => db.insert(workflowSteps).values(step), /workflow_steps_node/);
    await fails(() => db.update(workflowSteps).set({ decision: "x" as never }).where(eq(workflowSteps.runId, started.id)), /decision_check/);
    await fails(() => db.update(workflowSteps).set({ status: "x" as never }).where(eq(workflowSteps.runId, started.id)), /status_check/);

    // a table that is purged takes its rules with it
    await db.delete(pages).where(eq(pages.parentId, table.id));
    await db.delete(pages).where(eq(pages.id, table.id));
    assert.equal((await db.select().from(alertRules).where(eq(alertRules.workspaceId, ws.id))).length, 0);
  } finally {
    await raw.end();
    await db.delete(pages).where(sql`workspace_id = ${ws.id} and parent_id is not null`);
    await db.delete(pages).where(eq(pages.workspaceId, ws.id));
    await db.delete(users).where(eq(users.workspaceId, ws.id));
    await db.delete(workspaces).where(eq(workspaces.id, ws.id)); // the 7.9 rows cascade
  }
});
