/* 7.9 the outbox and the row writer against a real database. Run alone: DATABASE_URL=… pnpm exec tsx --test <this file> */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { after, test } from "node:test";
import { and, asc, eq, sql } from "drizzle-orm";
import * as Y from "yjs";
import { db, schema } from "../db";
import type { RowEvent } from "./events";

const { alertRules, databaseProps, outboxEvents, pages, rowChangeLog, users, webhookEndpoints, workspaces } = schema;
const skip = process.env.DATABASE_URL ? false : "needs DATABASE_URL";
after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());

async function setup() {
  const E = await import("./events");
  const R = await import("./rows");
  const tag = `zz-ev-${Date.now()}${Math.floor(Math.random() * 1e5)}`;
  const [ws] = await db.insert(workspaces).values({ name: `ZZ ${tag}` }).returning();
  const person = async (name: string, role: "owner" | "member") => (await db.insert(users).values({ workspaceId: ws.id, email: `${name}-${tag}@example.com`, name, role }).returning())[0];
  const me = await person("owner", "owner");
  const [table] = await db.insert(pages).values({ workspaceId: ws.id, ownerId: me.id, createdBy: me.id, position: "a0", title: "ZZ table", kind: "database" }).returning();
  let n = 0;
  const column = async (name: string, type: string, extra: Record<string, unknown> = {}) =>
    (await db.insert(databaseProps).values({ databasePageId: table.id, name, type: type as "text", options: [], config: {}, position: `a${n++}`, ...extra } as never).returning())[0];
  const title = await column("Name", "title");
  const text = await column("Note", "text");
  const num = await column("N", "number");
  const status = await column("State", "select", { options: [{ id: "o1", name: "Open", color: "gray" }, { id: "o2", name: "Done", color: "gray" }] });
  const watch = () => db.insert(alertRules).values({ workspaceId: ws.id, tableId: table.id, name: "ZZ rule", scope: "table", triggerKind: "field_changed_to", triggerConfig: { propId: status.id, value: "o2" }, recipients: { userIds: [me.id] }, channels: ["inbox"], createdBy: me.id } as never).returning();
  const events = () => db.select().from(outboxEvents).where(eq(outboxEvents.workspaceId, ws.id)).orderBy(asc(outboxEvents.id));
  const row = async (values: Record<string, unknown> = {}) => (await db.insert(pages).values({ workspaceId: ws.id, ownerId: me.id, createdBy: me.id, parentId: table.id, position: `b${n++}`, title: "R", props: values }).returning())[0];
  const edit = (id: string, propId: string, value: unknown, by = me.id) =>
    db.execute(sql`update pages set props = props || jsonb_build_object(${propId}::text, ${JSON.stringify(value)}::jsonb), last_edited_at = clock_timestamp(), last_edited_by = ${by} where id = ${id}`);
  /** Ticks `later` ms from now, handing this organisation's events to a collector. */
  const tick = async (later = 11_000, fail?: () => void) => {
    const got: RowEvent[] = [];
    await E.outboxTick(new Date(Date.now() + later), [
      async (e) => {
        if (e.workspaceId !== ws.id) return;
        got.push(e);
        fail?.();
      },
    ]);
    return got;
  };
  const end = async () => {
    await db.delete(outboxEvents).where(eq(outboxEvents.workspaceId, ws.id));
    await db.delete(rowChangeLog).where(eq(rowChangeLog.workspaceId, ws.id));
    await db.delete(webhookEndpoints).where(eq(webhookEndpoints.workspaceId, ws.id));
    await db.delete(pages).where(eq(pages.workspaceId, ws.id));
    await db.delete(users).where(eq(users.workspaceId, ws.id));
    await db.delete(workspaces).where(eq(workspaces.id, ws.id));
  };
  return { E, R, ws, me, person, table, title, text, num, status, column, watch, events, row, edit, tick, end };
}

test("outbox: a row filled cell by cell is one event after 10 seconds, with every state it passed through", { skip }, async () => {
  const s = await setup();
  try {
    await s.watch();
    const r = await s.row();
    await s.edit(r.id, s.status.id, "o2");
    await db.transaction(async () => {
      await s.edit(r.id, s.status.id, "o1");
      await db.execute(sql`update pages set computed = '{"x": 1}' where id = ${r.id}`);
    });
    assert.deepEqual(await s.tick(5_000), []);
    const [e, ...rest] = await s.tick();
    assert.equal(rest.length, 0);
    assert.equal(e.kind, "row.created");
    assert.equal(e.before, null);
    assert.equal(e.actorId, s.me.id);
    assert.deepEqual(e.steps.map((x) => x.props[s.status.id]), [undefined, "o2", "o1"]);
    assert.ok(e.changed.includes(s.status.id) && e.changed.includes("title"));
    assert.ok((await s.events()).every((x) => x.doneAt && x.batchId === e.id));
    assert.deepEqual(await s.tick(), []);

    // Another person's edit is its own event; a calculation joins the one before it.
    const other = await s.person("other", "member");
    await s.edit(r.id, s.num.id, 1);
    await s.edit(r.id, s.num.id, 2, other.id);
    await db.execute(sql`update pages set computed = '{"x": 2}' where id = ${r.id}`);
    const first = await s.tick();
    const second = await s.tick();
    assert.deepEqual([first.map((x) => x.actorId), second.map((x) => [x.actorId, x.after!.computed.x])], [[s.me.id], [[other.id, 2]]]);
  } finally {
    await s.end();
  }
});

test("outbox: a retry takes exactly its batch, later events wait, and after 5 failures it is set aside", { skip }, async () => {
  const s = await setup();
  try {
    await s.watch();
    const r = await s.row();
    const ids: string[] = [];
    const boom = () => {
      throw new Error("consumer down");
    };
    ids.push(...(await s.tick(11_000, boom)).map((e) => e.id));
    await s.edit(r.id, s.num.id, 7);
    assert.deepEqual(await s.tick(12_000), [], "waiting for its retry, and the later event waits for it");
    for (let i = 1; i <= 4; i++) {
      const got = await s.tick(11_000 + i * 600_000, boom);
      assert.equal(got.length, 1);
      assert.equal(got[0].after!.props[s.num.id], undefined, "the same batch: the later edit is not in it");
      ids.push(got[0].id);
    }
    assert.equal(new Set(ids).size, 1);
    const [first] = await s.events();
    assert.ok(first.doneAt && /consumer down/.test(first.error!) && first.attempts === 5);
    const [next] = await s.tick(11_000 + 5 * 600_000);
    assert.equal(next.after!.props[s.num.id], 7);
  } finally {
    await s.end();
  }
});

test("outbox: one consumer failing does not stop the others, and no failure text holds values", { skip }, async () => {
  const s = await setup();
  try {
    await s.watch();
    await s.row();
    let reached = 0;
    await s.E.outboxTick(new Date(Date.now() + 11_000), [
      async () => {
        await db.execute(sql`select ${"secret-value"}::int`);
      },
      async (e) => void (reached += e.workspaceId === s.ws.id ? 1 : 0),
    ]);
    assert.equal(reached, 1);
    const [e] = await s.events();
    assert.ok(e.error && !e.error.includes("Failed query") && !e.error.includes("params"), e.error!);
  } finally {
    await s.end();
  }
});

test("outbox: a process that dies while delivering loses nothing", { skip, timeout: 90_000 }, async () => {
  const s = await setup();
  try {
    await s.watch();
    await s.row();
    const code = `import("./src/server/automations/events.ts").then((E) => E.outboxTick(new Date(Date.now() + 11000), [async (e) => { if (e.workspaceId === "${s.ws.id}") { process.stdout.write("IN"); await new Promise((r) => setTimeout(r, 60000)); } }]))`;
    const child = spawn("pnpm", ["-s", "exec", "tsx", "-e", code], { env: process.env, detached: true });
    await new Promise<void>((done, fail) => {
      child.stdout.on("data", (d) => String(d).includes("IN") && done());
      child.on("exit", () => fail(new Error("the child ended early")));
    });
    process.kill(-child.pid!, "SIGKILL");
    const [claimed] = await s.events();
    assert.ok(claimed.batchId && !claimed.doneAt);
    assert.deepEqual(await s.tick(11_000), [], "leased");
    const [e] = await s.tick(11_000 + 6 * 60_000);
    assert.equal(e.id, claimed.batchId);
    assert.ok((await s.events())[0].doneAt);
  } finally {
    await s.end();
  }
});

test("outbox: a table with unfinished work waits; column changes make no events", { skip }, async () => {
  const s = await setup();
  try {
    const { quietRows, forgetColumns } = await import("../table-engine");
    const r = await s.row({ [s.num.id]: 1 });
    await s.watch();
    // A bulk rewrite of a column is nobody's edit.
    await db.transaction(async (tx) => {
      await quietRows(tx);
      await tx.execute(sql`update pages set props = props || jsonb_build_object(${s.num.id}::text, 2) where parent_id = ${s.table.id}`);
    });
    assert.deepEqual(await s.events(), []);
    await s.edit(r.id, s.status.id, "o2");
    await db.execute(sql`update pages set page_options = page_options || '{"pending":[{"id":"x","kind":"recompute","columns":[]}]}'::jsonb where id = ${s.table.id}`);
    assert.deepEqual(await s.tick(), []);
    await db.transaction((tx) => forgetColumns(tx, s.table.id, [s.num.id], true));
    await db.execute(sql`update pages set page_options = page_options - 'pending' where id = ${s.table.id}`);
    const [e] = await s.tick();
    assert.equal(e.after!.props[s.status.id], "o2");
    assert.equal(e.after!.props[s.num.id], undefined, "the half-done column is not judged");
    assert.deepEqual(e.changed, [s.status.id]);
  } finally {
    await s.end();
  }
});

test("outbox: one table's flood does not hold back another table of the same organisation", { skip, timeout: 120_000 }, async () => {
  const s = await setup();
  try {
    await s.watch();
    const [other] = await db.insert(pages).values({ workspaceId: s.ws.id, ownerId: s.me.id, createdBy: s.me.id, position: "a1", title: "ZZ other table", kind: "database" }).returning();
    await db.insert(alertRules).values({ workspaceId: s.ws.id, tableId: other.id, name: "ZZ rule 2", scope: "table", triggerKind: "field_changed_to", triggerConfig: { propId: s.status.id, value: "o2" }, recipients: { userIds: [s.me.id] }, channels: ["inbox"], createdBy: s.me.id } as never);
    await db.insert(pages).values(Array.from({ length: 150 }, (_, i) => ({ workspaceId: s.ws.id, ownerId: s.me.id, createdBy: s.me.id, parentId: s.table.id, position: `c${1000 + i}`, title: "R" })));
    const [late] = await db.insert(pages).values({ workspaceId: s.ws.id, ownerId: s.me.id, createdBy: s.me.id, parentId: other.id, position: "d0", title: "R" }).returning();
    const got = await s.tick();
    assert.equal(got.length, 100);
    assert.ok(got.slice(0, 8).some((e) => e.rowId === late.id), "the other table's row is among the first");
  } finally {
    await s.end();
  }
});

test("outbox: organisations take turns; a deleted one is skipped", { skip }, async () => {
  const [a, b] = [await setup(), await setup()];
  try {
    await a.watch();
    await b.watch();
    for (let i = 0; i < 3; i++) await a.row();
    await b.row();
    const order: string[] = [];
    // One lane shows the order; and time enough for whatever else the database holds, so a slow machine can't end the tick early.
    a.E.pace.lanes = 1;
    a.E.pace.tickMs = 600_000;
    await a.E.outboxTick(new Date(Date.now() + 11_000), [async (e) => void ((e.workspaceId === a.ws.id || e.workspaceId === b.ws.id) && order.push(e.workspaceId === a.ws.id ? "a" : "b"))]);
    a.E.pace.lanes = 4;
    a.E.pace.tickMs = 20_000;
    assert.deepEqual(order, ["a", "b", "a", "a"]);
    await a.row();
    await db.update(workspaces).set({ deletedAt: new Date() }).where(eq(workspaces.id, a.ws.id));
    assert.deepEqual(await a.tick(), []);
  } finally {
    await a.end();
    await b.end();
  }
});

test("comments on a row become one event each; old ones and unwatched tables none", { skip }, async () => {
  const s = await setup();
  try {
    const r = await s.row();
    const doc = new Y.Doc();
    const thread = new Y.Map<unknown>();
    const list = new Y.Array<Y.Map<unknown>>();
    doc.getMap("threads").set("t1", thread);
    thread.set("comments", list);
    const add = (id: string, at: number) => {
      const c = new Y.Map<unknown>();
      c.set("id", id);
      c.set("userId", s.me.id);
      c.set("createdAt", at);
      list.push([c]);
    };
    add("c-old", Date.now() - 3600_000);
    add("c1", Date.now());
    await s.E.recordComments(r.id, doc);
    assert.deepEqual(await s.events(), [], "nothing watches the table");
    await s.watch();
    await s.E.recordComments(r.id, doc);
    await s.E.recordComments(r.id, doc);
    const all = await s.events();
    assert.deepEqual(all.map((e) => [e.kind, e.commentId, e.actorId]), [["comment.created", "c1", s.me.id]]);
    const [e] = await s.tick();
    assert.deepEqual([e.kind, e.before, e.after, e.changed], ["comment.created", null, null, []]);
  } finally {
    await s.end();
  }
});

test("writeRow: writes as the person, with the source, the row number and formulas", { skip }, async () => {
  const s = await setup();
  try {
    const source = { kind: "webhook" as const, id: crypto.randomUUID(), label: "ZZ hook" };
    const twice = await s.column("Twice", "formula", { config: { formula: (await import("../table-engine")).compileFormula('prop("N") * 2', [s.num as never], "x") } });
    await s.watch();
    const input = { workspaceId: s.ws.id, tableId: s.table.id, actorId: s.me.id, source };
    const made = await s.R.writeRow({ ...input, title: "Order", values: { [s.num.id]: 21, [s.status.id]: "o1" } });
    assert.ok(made.created);
    let [row] = await db.select().from(pages).where(eq(pages.id, made.rowId));
    assert.deepEqual([row.title, row.props![s.num.id], row.computed![twice.id], row.rowNumber, row.createdBy], ["Order", 21, 42, 1, s.me.id]);
    const again = await s.R.writeRow({ ...input, rowId: made.rowId, values: { [s.num.id]: 5, [s.status.id]: null } });
    assert.equal(again.created, false);
    [row] = await db.select().from(pages).where(eq(pages.id, made.rowId));
    assert.deepEqual([row.computed![twice.id], s.status.id in row.props!], [10, false]);
    const log = await db.select().from(rowChangeLog).where(eq(rowChangeLog.pageId, made.rowId)).orderBy(asc(rowChangeLog.at));
    assert.deepEqual(log.map((l) => [l.kind, l.label, l.created]), [["webhook", "ZZ hook", true], ["webhook", "ZZ hook", false]]);
    assert.ok((await s.events()).every((e) => e.source?.label === "ZZ hook"));
    assert.equal(await s.R.findRowByKey(s.ws.id, s.table.id, s.num.id, 5), made.rowId);
    assert.equal(await s.R.findRowByKey(s.ws.id, s.table.id, "title", "Order"), made.rowId);

    // The same source also shows in "Created by".
    await s.column("By", "created_by");
    const { withReadValues } = await import("../relations").catch(() => ({ withReadValues: null }));
    if (withReadValues) {
      const props = await db.select().from(databaseProps).where(eq(databaseProps.databasePageId, s.table.id));
      const [read] = await withReadValues({ ...s.me } as never, s.table.id, [{ id: made.rowId, title: "Order", props: {}, computed: {}, meta: {} }] as never, props as never, []);
      assert.equal((read as { meta: { createdVia?: string } }).meta.createdVia, "Webhook: ZZ hook");
    }
  } finally {
    await s.end();
  }
});

test("writeRow: refuses like every other writer, and writes nothing", { skip }, async () => {
  const s = await setup();
  try {
    const source = { kind: "workflow" as const, id: crypto.randomUUID(), label: "ZZ flow" };
    const member = await s.person("member", "member");
    const secret = await s.column("Secret", "text", { hiddenFrom: ["member"] });
    const input = { workspaceId: s.ws.id, tableId: s.table.id, actorId: s.me.id, source, values: {} };
    const no = async (over: Record<string, unknown>, message: RegExp) => assert.rejects(s.R.writeRow({ ...input, ...over } as never), (e: Error) => e.name === "RowWriteError" && message.test(e.message));
    await no({ actorId: member.id }, /can no longer edit/);
    await no({ values: { [s.status.id]: "nope" } }, /State/);
    await no({ values: { [s.num.id]: "words" } }, /N:/);
    await no({ values: { [s.title.id]: "x" } }, /filled in automatically/);
    await no({ values: { [crypto.randomUUID()]: "x" } }, /no longer exists/);
    await no({ rowId: crypto.randomUUID() }, /no longer in the table/);
    await db.update(pages).set({ ownerId: member.id }).where(eq(pages.id, s.table.id));
    await no({ actorId: member.id, values: { [secret.id]: "x" } }, /no longer exists/);
    await db.update(pages).set({ ownerId: s.me.id }).where(eq(pages.id, s.table.id));
    await db.update(users).set({ active: false }).where(eq(users.id, member.id));
    await no({ actorId: member.id }, /can no longer edit/);
    const other = await setup();
    try {
      await no({ workspaceId: other.ws.id }, /no longer exists/);
      await no({ actorId: other.me.id }, /can no longer edit/);
    } finally {
      await other.end();
    }
    assert.equal((await db.select().from(pages).where(eq(pages.parentId, s.table.id))).length, 0);
    // `also` throwing undoes the row.
    await assert.rejects(s.R.writeRow({ ...input, also: async () => Promise.reject(new Error("step not saved")) }), /step not saved/);
    assert.equal((await db.select().from(pages).where(eq(pages.parentId, s.table.id))).length, 0);
    // A table at its limit takes no more.
    await s.row();
    s.R.limits.rows = 1;
    try {
      await no({ actorId: s.me.id }, /full/);
    } finally {
      s.R.limits.rows = 50_000;
    }
  } finally {
    await s.end();
  }
});

test("writeRow by key: two calls at once make one row; a caller's transaction rolling back undoes it", { skip }, async () => {
  const s = await setup();
  try {
    const input = { workspaceId: s.ws.id, tableId: s.table.id, actorId: s.me.id, source: { kind: "connector" as const, id: crypto.randomUUID(), label: "Tally" }, key: { propId: s.text.id, value: "INV-1" } };
    const both = await Promise.all([s.R.writeRow({ ...input, values: { [s.num.id]: 1 } }), s.R.writeRow({ ...input, values: { [s.num.id]: 2 } })]);
    assert.equal(new Set(both.map((x) => x.rowId)).size, 1);
    assert.deepEqual(both.map((x) => x.created).sort(), [false, true]);
    const byTitle = await s.R.writeRow({ ...input, key: { propId: "title", value: "Acme" }, values: {} });
    assert.equal((await db.select().from(pages).where(eq(pages.id, byTitle.rowId)))[0].title, "Acme");
    // As every caller of writeRow is: inside its organisation. With row security on, a transaction opened for no organisation
    // is on another connection, which writeRow's own can't join.
    const { withWorkspace } = await import("../db/tenant");
    await assert.rejects(
      withWorkspace(s.ws.id, () =>
        db.transaction(async () => {
          await s.R.writeRow({ ...input, key: { propId: s.text.id, value: "INV-2" }, values: {} });
          throw new Error("stop");
        }),
      ),
      /stop/,
    );
    assert.equal(await s.R.findRowByKey(s.ws.id, s.table.id, s.text.id, "INV-2"), null);
    // The next statement of a caller is not attributed to the source.
    await withWorkspace(s.ws.id, () =>
      db.transaction(async () => {
        await s.R.writeRow({ ...input, values: { [s.num.id]: 3 } });
        const [{ v }] = await db.execute<{ v: string }>(sql`select current_setting('pbs.change_source', true) as v`);
        assert.equal(v, "");
      }),
    );
  } finally {
    await s.end();
  }
});

test("writeRow by key: the sender's value is read the way the column stores it, and a value it can't take makes no row", { skip }, async () => {
  const s = await setup();
  try {
    const mail = await s.column("Mail", "email");
    const due = await s.column("Due", "date");
    const input = { workspaceId: s.ws.id, tableId: s.table.id, actorId: s.me.id, source: { kind: "webhook" as const, id: crypto.randomUUID(), label: "ZZ" } };
    const put = (propId: string, value: unknown, values: Record<string, unknown> = {}) => s.R.writeRow({ ...input, values, key: { propId, value } });
    for (const [propId, a, b] of [
      [s.num.id, 1, "1"],
      [s.text.id, "ACME ", "Acme"],
      [mail.id, "Zz@Example.com", " zz@example.com"],
      [s.status.id, "Open", "o1"],
      [due.id, "14/12/2026", "2026-12-14"],
      ["title", "Acme Ltd ", "ACME LTD"],
    ] as const) {
      const first = await put(propId, a, propId === "title" ? {} : { [propId]: a });
      const second = await put(propId, b, propId === "title" ? {} : { [propId]: b });
      assert.deepEqual([first.created, second.created, second.rowId], [true, false, first.rowId], `${String(a)} / ${String(b)}`);
      assert.equal(await s.R.findRowByKey(s.ws.id, s.table.id, propId, b), first.rowId);
    }
    const [row] = await db.select().from(pages).where(eq(pages.id, (await put(s.text.id, "acme")).rowId));
    assert.equal(row.props![s.text.id], "ACME", "the row keeps its own spelling");
    // Option names, one or several, as the REST API takes them; a shared or unknown name is refused.
    const tags = await s.column("Tags", "multi_select", { options: [{ id: "t1", name: "Red", color: "gray" }, { id: "t2", name: "Blue", color: "gray" }, { id: "t3", name: "Twice", color: "gray" }, { id: "t4", name: "Twice", color: "gray" }] });
    const made = await s.R.writeRow({ ...input, values: { [s.status.id]: "Done", [tags.id]: ["Red", "t2"] } });
    const [named] = await db.select().from(pages).where(eq(pages.id, made.rowId));
    assert.deepEqual([named.props![s.status.id], named.props![tags.id]], ["o2", ["t1", "t2"]]);
    const before = (await db.select().from(pages).where(eq(pages.parentId, s.table.id))).length;
    for (const [propId, value] of [[s.num.id, "one"], [s.status.id, "Nope"], [due.id, "soon"], [mail.id, "not an address"], [s.text.id, "   "]] as const)
      await assert.rejects(put(propId, value), (e: Error) => e.name === "RowWriteError", String(value));
    for (const values of [{ [tags.id]: ["Twice"] }, { [s.status.id]: "Maybe" }, { [s.text.id]: "a\u0000b" }])
      await assert.rejects(s.R.writeRow({ ...input, values }), (e: Error) => e.name === "RowWriteError" && !e.message.includes("Failed query"), JSON.stringify(values));
    await assert.rejects(s.R.writeRow({ ...input, title: "a\u0000", values: {} }), (e: Error) => e.name === "RowWriteError");
    await assert.rejects(put(s.text.id, "a\u0000b"), (e: Error) => e.name === "RowWriteError");
    assert.equal((await db.select().from(pages).where(eq(pages.parentId, s.table.id))).length, before);
  } finally {
    await s.end();
  }
});

test("outbox: 50,000 events of one organisation don't delay another's, this tick or the next", { skip, timeout: 120_000 }, async () => {
  const [big, small] = [await setup(), await setup()];
  const flood = (s: typeof big, n: number) =>
    db.execute(sql`insert into outbox_events (workspace_id, table_id, row_id, kind, after, at) select ${s.ws.id}, ${s.table.id}, gen_random_uuid(), 'row.created', '{"title":"","props":{},"computed":{}}', now() - interval '1 hour' from generate_series(1, ${sql.raw(String(n))})`);
  const tickMs = big.E.pace.tickMs;
  try {
    await flood(big, 50_000);
    await flood(small, 1);
    big.E.pace.tickMs = 2_000;
    for (let tick = 0; tick < 2; tick++) {
      const order: string[] = [];
      const t0 = Date.now();
      await big.E.outboxTick(new Date(), [async (e) => void order.push(e.workspaceId === small.ws.id ? "small" : "big")]);
      assert.ok(order.indexOf("small") >= 0 && order.indexOf("small") < big.E.pace.lanes, `small organisation at ${order.indexOf("small")} of ${order.length}`);
      console.log("#>> tick with 50,000 waiting:", order.length, "delivered in", Date.now() - t0, "ms");
      await flood(small, 1);
    }
  } finally {
    big.E.pace.tickMs = tickMs;
    await big.end();
    await small.end();
  }
});

test("outbox: the organisation served longest ago goes first", { skip }, async () => {
  const worlds = [await setup(), await setup(), await setup()];
  const E = worlds[0].E;
  const was = { ...E.pace };
  try {
    for (const w of worlds) for (let i = 0; i < 3; i++) await db.execute(sql`insert into outbox_events (workspace_id, table_id, row_id, kind, at) values (${w.ws.id}, ${w.table.id}, gen_random_uuid(), 'row.deleted', now() - interval '1 hour')`);
    Object.assign(E.pace, { lanes: 1, tickMs: 0 }); // one event a tick
    const order: number[] = [];
    for (let i = 0; i < 9; i++) await E.outboxTick(new Date(), [async (e) => void order.push(worlds.findIndex((w) => w.ws.id === e.workspaceId))]);
    for (const at of [0, 3, 6]) assert.equal(new Set(order.slice(at, at + 3)).size, 3, order.join());
  } finally {
    Object.assign(E.pace, was);
    for (const w of worlds) await w.end();
  }
});

test("outbox: an event that hangs holds one lane only, counts as a failure and is set aside", { skip }, async () => {
  const s = await setup();
  const was = { ...s.E.pace };
  try {
    await s.watch();
    for (let i = 0; i < 6; i++) await s.row();
    Object.assign(s.E.pace, { deliverMs: 500 });
    let hung = "";
    const done: string[] = [];
    const consumer = async (e: RowEvent) => {
      if (e.workspaceId !== s.ws.id) return;
      hung ||= e.rowId;
      if (e.rowId === hung) await new Promise(() => {});
      done.push(e.rowId);
    };
    await s.E.outboxTick(new Date(Date.now() + 11_000), [consumer]);
    assert.equal(done.length, 5);
    for (let i = 1; i <= 4; i++) await s.E.outboxTick(new Date(Date.now() + 11_000 + i * 600_000), [consumer]);
    const [stuck] = (await s.events()).filter((e) => e.rowId === hung);
    assert.ok(stuck.doneAt && stuck.attempts === 5 && /too long/.test(stuck.error!), `${stuck.attempts} ${stuck.error}`);
  } finally {
    Object.assign(s.E.pace, was);
    await s.end();
  }
});
