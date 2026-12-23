/*
 * 7.9 AU-9 webhooks, both ways, against a local fake (no real call). The workflow engine is a FAKE here (marked below):
 * replace it with the real one when 7.9 phase B7 is in. Skipped without DATABASE_URL; run alone:
 * pnpm exec tsx --env-file=.env --test src/server/connectors-webhooks.db.test.ts
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { and, eq, inArray } from "drizzle-orm";
import { signWebhook, verifyWebhook } from "../lib/automations/signature";
import type { RowEvent } from "./automations/events";
import { auditLog, connectorEvents, databaseProps, notifications, pages, users, webhookDeliveries, webhookEndpoints, workspaces } from "./db/schema";
import { as, load, makeWorld } from "./search/test-world";
import { fakeHttp } from "./test-support/fake-http";

process.env.APP_URL = "https://pbs.example.com";
after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;

const req = createRequire(`${process.cwd()}/src/server/x.ts`);
const stubFile = (file: string, exports: object) => (req.cache[file] = { id: file, filename: file, loaded: true, exports } as never);

test("7.9 webhooks", { skip, timeout: 120_000 }, async (t) => {
  const w = await makeWorld();
  const { db } = w;

  /* ---- FAKE workflow engine (phase B7) ---- */
  const started: { endpointId: string; rowId: string; eventId: string }[] = [];
  let engineDown = false;
  stubFile(req.resolve(`${process.cwd()}/src/server/workflows/engine.ts`), {
    triggerWorkflowsForWebhook: async (endpointId: string, e: { rowId: string; eventId: string }) => {
      if (engineDown) throw new Error("down");
      started.push({ endpointId, rowId: e.rowId, eventId: e.eventId });
    },
  });
  /* ---- end of the fake ---- */

  const A = load<typeof import("./webhook-actions")>("webhook-actions");
  const Out = load<typeof import("./connectors/webhooks-out")>("connectors/webhooks-out");
  const In = load<typeof import("./connectors/webhooks-in")>("connectors/webhooks-in");

  const table = await w.mk({ kind: "database", title: "ZZ tasks" });
  const open = await w.prop(table.id, "Note", "text");
  const secretProp = await w.prop(table.id, "Cost", "number", { hiddenFrom: ["member"] } as never);
  const key = await w.prop(table.id, "Ref", "text");
  const formula = await w.prop(table.id, "Sum", "formula");
  const row = await w.mk({ kind: "page", parentId: table.id, title: "ZZ row" });
  const bTable = await db.insert(pages).values({ workspaceId: w.B.id, createdBy: w.bOwner.id, ownerId: w.bOwner.id, position: "a0", title: "ZZ b", kind: "database" }).returning().then((r) => r[0]!);

  /** The rows incoming calls made, oldest first. */
  const written = async () => (await db.select().from(pages).where(eq(pages.parentId, table.id)).orderBy(pages.createdAt)).filter((r) => r.id !== row.id);
  let status = 200;
  let slow: string | null = null;
  const server = await fakeHttp((got) => ({ status: got.path === "/big" ? 200 : status, delayMs: slow && got.path === slow ? (slow === "/dead" ? 60_000 : 8000) : 0, body: got.path === "/big" ? "x".repeat(1_200_000) : "seen" }));
  const meta = { createdAt: new Date().toISOString(), createdBy: w.owner.id, editedAt: null, editedBy: null, number: 1 };
  const event = (over: Partial<RowEvent> = {}): RowEvent => {
    const after = { title: "ZZ row", props: { [open.id]: "hello", [secretProp.id]: 987654 }, computed: {}, meta };
    return { id: randomUUID(), workspaceId: w.A.id, tableId: table.id, rowId: row.id, kind: "row.updated", before: after, after, changed: [open.id, secretProp.id], steps: [after], restored: false, actorId: w.owner.id, source: null, commentId: null, at: new Date(), ...over };
  };
  const queued = (endpointId: string) => db.select().from(webhookDeliveries).where(eq(webhookDeliveries.endpointId, endpointId)).orderBy(webhookDeliveries.createdAt);
  const endpoint = async (id: string) => (await db.select().from(webhookEndpoints).where(eq(webhookEndpoints.id, id)))[0]!;
  const lines = (id: string) => db.select().from(connectorEvents).where(eq(connectorEvents.endpointId, id));
  const later = (ms: number) => new Date(Date.now() + ms);
  const ids: string[] = [];
  const out = async (path = "/hook", events: ("row.updated" | "row.created" | "comment.created")[] = ["row.updated"]) => {
    as(w.owner);
    const made = await A.createOutgoingWebhook({ name: `ZZ out ${path}`, url: `https://hooks.example.com${path}`, tableIds: [table.id], events });
    ids.push(made.id);
    return made;
  };
  const drop = async () => {
    for (const id of ids.splice(0)) await db.delete(webhookEndpoints).where(eq(webhookEndpoints.id, id));
  };

  try {
    t.afterEach(async () => { slow = null; status = 200; await drop(); });
    await t.test("saving: admins only, full access to the tables, public https, secret shown once", async () => {
      as(w.member);
      await assert.rejects(A.createOutgoingWebhook({ name: "n", url: "https://hooks.example.com/", tableIds: [table.id], events: ["row.updated"] }), /Only owners and admins/);
      as(w.owner);
      await assert.rejects(A.createOutgoingWebhook({ name: "n", url: "https://127.0.0.1/", tableIds: [table.id], events: ["row.updated"] }), /public https/);
      await assert.rejects(A.createOutgoingWebhook({ name: "n", url: "http://hooks.example.com/", tableIds: [table.id], events: ["row.updated"] }), /public https/);
      await assert.rejects(A.createOutgoingWebhook({ name: "n", url: "https://hooks.example.com/", tableIds: [bTable.id], events: ["row.updated"] }), /full access/);
      await assert.rejects(A.createOutgoingWebhook({ name: "n", url: "https://pbs.example.com/api/connectors/webhook/zz", tableIds: [table.id], events: ["row.updated"] }), /leads back/);
      await assert.rejects(A.createIncomingWebhook({ name: "n", tableId: bTable.id, fieldMap: { a: "title" } }), /full access/);
      await assert.rejects(A.createIncomingWebhook({ name: "n", tableId: table.id, fieldMap: { a: formula.id } }), /can't be written/);
      await assert.rejects(A.createIncomingWebhook({ name: "n", tableId: table.id, keyPropId: key.id, fieldMap: { a: "title" } }), /identifying column/);
      const made = await out();
      assert.match(made.secret, /^whsec_/);
      const list = await A.listWebhooks();
      const audit = await db.select().from(auditLog).where(eq(auditLog.workspaceId, w.A.id));
      assert.ok(!JSON.stringify([list, audit]).includes(made.secret));
      assert.ok(!(await endpoint(made.id)).sealedSecret!.includes(made.secret));
      as(w.bOwner);
      assert.equal((await A.listWebhooks()).length, 0);
      for (const f of [() => A.deleteWebhook(made.id), () => A.webhookDeliveries(made.id), () => A.webhookLog(made.id), () => A.sendTestWebhook(made.id), () => A.rotateWebhookSecret(made.id), () => A.setWebhookPaused(made.id, true)])
        await assert.rejects(f(), /not found/i);

    });

    await t.test("queued once per event, without fields a Member can't see; signed; claimed before sending", async () => {
      const made = await out();
      const other = await out("/only-created", ["row.created"]);
      const e = event();
      await Out.enqueueWebhooks(e);
      await Out.enqueueWebhooks(e);
      const [d, ...more] = await queued(made.id);
      assert.equal(more.length, 0);
      assert.equal((await queued(other.id)).length, 0);
      assert.ok(!JSON.stringify(d!.payload).includes("987654") && !JSON.stringify(d!.payload).includes(secretProp.id));
      assert.ok(JSON.stringify(d!.payload).includes("hello"));
      let during: typeof d | undefined;
      const spy = await fakeHttp(async () => ((during = (await queued(made.id))[0]), {}));
      await Out.deliveriesTick(later(1000), spy.deps);
      await spy.close();
      assert.equal(during!.attempts, 1, "the claim is saved before the send");
      assert.ok(during!.nextAt! > later(60_000), "and leased, so another process leaves it");
      const got = spy.calls[0]!;
      assert.ok(verifyWebhook(made.secret, got.body, got.headers["polarein-signature"] as string));
      assert.equal(got.headers["polarein-event-id"], d!.eventId);
      assert.equal(JSON.parse(got.body).id, d!.eventId);
      assert.equal((await queued(made.id))[0]!.status, "ok");
      assert.ok((await endpoint(made.id)).lastOkAt);

    });

    await t.test("access and hidden fields are read again when it is sent", async () => {
      const made = await out();
      await Out.enqueueWebhooks(event());
      await db.update(databaseProps).set({ hiddenFrom: ["member"] }).where(eq(databaseProps.id, open.id));
      const n = server.calls.length;
      await Out.deliveriesTick(later(1000), server.deps);
      assert.ok(!server.calls[n]!.body.includes("hello"));
      await db.update(databaseProps).set({ hiddenFrom: [] }).where(eq(databaseProps.id, open.id));

      await Out.enqueueWebhooks(event());
      const gone = await db.insert(users).values({ workspaceId: w.A.id, email: `zz-gone-${randomUUID()}@example.com`, name: "ZZ gone", role: "admin", active: false }).returning().then((r) => r[0]!);
      await db.update(webhookEndpoints).set({ createdBy: gone.id }).where(eq(webhookEndpoints.id, made.id));
      await Out.deliveriesTick(later(1000), server.deps);
      assert.equal(server.calls.length, n + 1, "nothing goes out");
      assert.equal((await queued(made.id)).at(-1)!.status, "failed");
      assert.match((await endpoint(made.id)).lastError!, /can no longer open/);
      await Out.enqueueWebhooks(event());
      assert.equal((await queued(made.id)).length, 2, "nothing is queued either");

    });

    await t.test("retries, then paused and the admins told; a success since means only that one fails", async () => {
      const made = await out();
      status = 500;
      await Out.enqueueWebhooks(event());
      let now = later(1000);
      for (let i = 0; i <= Out.RETRY_MS.length; i++) {
        const before = server.calls.length;
        await Out.deliveriesTick(new Date(now.getTime() - 1500), server.deps);
        if (i) assert.equal(server.calls.length, before, "not before its time");
        await Out.deliveriesTick(now, server.deps);
        assert.equal(server.calls.length, before + 1, `attempt ${i + 1}`);
        now = new Date(now.getTime() + (Out.RETRY_MS[i] ?? 0) + 1000);
      }
      const [d] = await queued(made.id);
      assert.deepEqual([d!.status, d!.attempts, d!.responseStatus], ["failed", 7, 500]);
      assert.equal((await endpoint(made.id)).status, "paused");
      const told = (await db.select().from(notifications).where(eq(notifications.workspaceId, w.A.id))).filter((x) => x.sourceId?.includes(made.id));
      assert.ok(told.every((x) => x.kind === "connector_attention"));
      assert.deepEqual(told.map((x) => x.userId).sort(), [w.owner.id, w.admin.id].sort());
      assert.equal((await lines(made.id)).filter((l) => l.status === "failed").length, 7);

      as(w.admin);
      await assert.rejects(A.sendTestWebhook(made.id), /Resume/);
      await assert.rejects(A.setWebhookPaused(made.id, false), /full access/, "an admin without full access to the table can't resume it");
      await w.share(table.id, w.admin.id, "full");
      await A.setWebhookPaused(made.id, false);
      assert.equal((await endpoint(made.id)).createdBy, w.admin.id, "it now runs as the person who resumed it");
      await Out.enqueueWebhooks(event());
      const [, second] = await queued(made.id);
      await db.update(webhookDeliveries).set({ attempts: 6 }).where(eq(webhookDeliveries.id, second!.id));
      await db.update(webhookEndpoints).set({ lastOkAt: later(5000) }).where(eq(webhookEndpoints.id, made.id));
      await Out.deliveriesTick(later(2000), server.deps);
      assert.equal((await queued(made.id))[1]!.status, "failed");
      assert.equal((await endpoint(made.id)).status, "active");
      status = 200;

    });

    await t.test("a paused endpoint's deliveries wait a day, then are dropped with a reason", async () => {
      const made = await out();
      await Out.enqueueWebhooks(event());
      as(w.owner);
      await A.setWebhookPaused(made.id, true);
      const n = server.calls.length;
      await Out.deliveriesTick(later(3600_000), server.deps);
      assert.equal((await queued(made.id))[0]!.status, "queued");
      await Out.deliveriesTick(later(25 * 3600_000), server.deps);
      const [d] = await queued(made.id);
      assert.equal(d!.status, "failed");
      assert.match(d!.error!, /Dropped/);
      assert.equal(server.calls.length, n);

    });

    await t.test("a test call, and one slow address does not hold up another", async () => {
      const a = await out("/slow");
      const b = await out("/fast");
      as(w.owner);
      await A.sendTestWebhook(a.id);
      await A.sendTestWebhook(b.id);
      slow = "/slow";
      const start = Date.now();
      await Out.deliveriesTick(later(1000), server.deps);
      assert.ok(Date.now() - start < 6000);
      assert.equal((await queued(b.id))[0]!.status, "ok");
      assert.equal((await queued(a.id))[0]!.status, "queued");
      await A.sendTestWebhook(b.id);
      await Out.deliveriesTick(later(1000), server.deps);
      assert.equal((await queued(b.id))[1]!.status, "ok", "the next tick serves it while the slow one is still waiting");
      await new Promise((r) => setTimeout(r, 4500));
      assert.equal((await queued(a.id))[0]!.status, "ok");
      slow = null;

    });

    await t.test("at most 50 a minute for one endpoint", async () => {
      const made = await out();
      for (let i = 0; i < 53; i++) await Out.enqueueWebhooks(event());
      const n = server.calls.length;
      const at = new Date(Math.floor(Date.now() / 60_000) * 60_000 + 61_000);
      for (let i = 0; i < 12; i++) await Out.deliveriesTick(at, server.deps);
      assert.equal(server.calls.length - n, 50);
      assert.ok((await queued(made.id)).filter((d) => d.status === "queued").every((d) => d.attempts === 0), "waiting costs no attempt");

    });

    await t.test("incoming: signed, mapped, once", async () => {
      as(w.owner);
      const made = await A.createIncomingWebhook({ name: "ZZ in", tableId: table.id, keyPropId: key.id, fieldMap: { ref: key.id, note: open.id, name: "title" } });
      ids.push(made.id);
      const token = made.url.split("/").at(-1)!;
      assert.match(made.url, /^https:\/\/pbs\.example\.com\/api\/connectors\/webhook\/[\w-]{43}$/);
      assert.ok(!JSON.stringify([await A.listWebhooks(), await endpoint(made.id)]).includes(token), "only its hash is kept");
      const call = (body: string | object, o: { secret?: string; id?: string; at?: Date; header?: string; token?: string } = {}) => {
        const text = typeof body === "string" ? body : JSON.stringify(body);
        const signature = o.header ?? signWebhook(o.secret ?? made.secret, text, o.at);
        return In.receiveWebhook(o.token ?? token, new Request("https://pbs.example.com/x", { method: "POST", body: text, headers: { "polarein-signature": signature, ...(o.id ? { "polarein-event-id": o.id } : {}) } }));
      };
      const body = { ref: "R1", note: "hi", name: "ZZ new", [secretProp.id]: 5, extra: "no" };

      const wrong = await call(body, { secret: "whsec_wrong" });
      const unknown = await call(body, { token: "a".repeat(43) });
      assert.deepEqual([wrong.status, unknown.status], [401, 401]);
      assert.equal(await wrong.text(), await unknown.text(), "the same answer");
      assert.equal((await call(body, { at: new Date(Date.now() - 400_000) })).status, 401);
      assert.equal((await call(body, { header: "" })).status, 401);
      assert.equal((await written()).length, 0);

      const signature = signWebhook(made.secret, JSON.stringify(body));
      const first = await call(body, { id: "evt-1", header: signature });
      assert.equal(first.status, 200);
      const { rowId, created } = (await first.json()) as { rowId: string; created: boolean };
      assert.ok(created);
      const [made1] = await written();
      assert.deepEqual([made1!.id, made1!.title, made1!.createdBy, made1!.props], [rowId, "ZZ new", w.owner.id, { [key.id]: "R1", [open.id]: "hi" }]);

      assert.deepEqual(await (await call(body, { id: "evt-1", header: signature })).json(), { ok: true, duplicate: true });
      assert.deepEqual(await (await call(body, { id: "evt-1", at: new Date(Date.now() + 2000) })).json(), { ok: true, duplicate: true });
      assert.equal((await written()).length, 1, "applied once");
      assert.deepEqual(started.map((s) => [s.rowId, s.eventId]), Array(3).fill([rowId, "id:evt-1"]), "workflows are offered it again, under the same key");

      assert.deepEqual(await (await call(body, { id: "evt-other", header: signature })).json(), { ok: true, duplicate: true }, "the same signed call under a new id");
      assert.equal((await written()).length, 1);
      assert.equal(started.length, 3);
      assert.equal((await lines(made.id)).filter((l) => l.status === "ok").length, 1);

      assert.equal((await call({ ...body, note: "again" }, { id: "evt-2" })).status, 200);
      assert.deepEqual((await written()).map((r) => (r.props as Record<string, unknown>)[open.id]), ["again"], "the same key updates the row");

      assert.equal((await call("not json")).status, 400);
      assert.equal((await call("[1]")).status, 400);
      assert.equal((await call({ note: "no key" })).status, 422);
      assert.equal((await call({ ref: "R9", name: { x: 1 } })).status, 422);
      assert.equal((await call(JSON.stringify({ ref: "x".repeat(70_000) }))).status, 413);
      assert.equal((await written()).length, 1);

      // A value the column can't take (writeRow's RowWriteError): a plain refusal in the answer and the log, and no row.
      await db.update(databaseProps).set({ type: "number" }).where(eq(databaseProps.id, open.id));
      const failed = await call({ ...body, ref: "R2", note: "not a number" }, { id: "evt-3" });
      assert.equal(failed.status, 422);
      const { error } = (await failed.json()) as { error: string };
      assert.match(error, /^Note: /);
      assert.equal((await endpoint(made.id)).lastError, error);
      assert.ok((await lines(made.id)).some((l) => l.status === "failed" && l.summary === error));
      assert.equal((await written()).length, 1);
      await db.update(databaseProps).set({ type: "text" }).where(eq(databaseProps.id, open.id));
      assert.equal((await call({ ...body, ref: "R2" }, { id: "evt-3", at: new Date(Date.now() + 3000) })).status, 200, "a failed call can be sent again");

      // The same for the value rows are matched on.
      await db.update(databaseProps).set({ type: "number" }).where(eq(databaseProps.id, key.id));
      const badKey = await call({ ...body, ref: "abc" }, { id: "evt-key" });
      assert.equal(badKey.status, 422);
      assert.match(((await badKey.json()) as { error: string }).error, /^Ref: /);
      await db.update(databaseProps).set({ type: "text" }).where(eq(databaseProps.id, key.id));

      engineDown = true;
      assert.equal((await call({ ...body, ref: "R3" }, { id: "evt-4" })).status, 500);
      engineDown = false;
      const n = (await written()).length;
      const s = started.length;
      assert.equal((await call({ ...body, ref: "R3" }, { id: "evt-4" })).status, 200);
      assert.deepEqual([(await written()).length, started.length], [n, s + 1], "the retry only starts the workflows");

      as(w.owner);
      await A.setWebhookPaused(made.id, true);
      assert.equal((await call({ ...body, ref: "R5" }, { id: "evt-5" })).status, 409);
      await A.setWebhookPaused(made.id, false);
      const next = await A.rotateWebhookSecret(made.id);
      assert.equal((await call({ ...body, ref: "R6" }, { id: "evt-6" })).status, 401, "the old address is gone");
      assert.equal((await call({ ...body, ref: "R6" }, { id: "evt-6", token: next.url!.split("/").at(-1)!, secret: next.secret })).status, 200);
      const logged = JSON.stringify(await lines(made.id));
      assert.ok(!logged.includes(made.secret) && !logged.includes(token) && !logged.includes("hi\""), "no secret or content in the log");

    });

    /** A backlog of test calls, older than anything queued after it. */
    const fill = (e: { id: string }, n: number, workspaceId = w.A.id) =>
      db.insert(webhookDeliveries).values(Array.from({ length: n }, () => ({ workspaceId, endpointId: e.id, eventId: randomUUID(), event: "test", payload: { id: "zz", event: "test", at: "zz" }, nextAt: new Date(Date.now() - 3600_000), createdAt: new Date(Date.now() - 3600_000) })));
    const nextMinute = (min = 1) => Math.ceil(Date.now() / 60_000) * 60_000 + min * 60_000;
    /** Ticks five seconds apart until this endpoint's delivery is sent; -1 after `max`. */
    const servedAt = async (id: string, base: number, max = 6) => {
      for (let i = 0; i < max; i++) {
        await Out.deliveriesTick(new Date(base + i * 5000), server.deps);
        if ((await queued(id))[0]!.status === "ok") return i;
      }
      return -1;
    };

    await t.test("round 17 H1: a backlog does not block a newer endpoint, of this organisation or another", async () => {
      for (let i = 0; i < 5; i++) await fill(await out(`/busy${i}`), 200);
      const mine = await out("/small");
      await A.sendTestWebhook(mine.id);
      assert.ok((await servedAt(mine.id, nextMinute())) >= 0);

      const [tpl] = await db.select().from(webhookEndpoints).where(eq(webhookEndpoints.id, mine.id));
      const orgs = await db.insert(workspaces).values(Array.from({ length: 5 }, (_, i) => ({ name: `ZZ r17 ${i}` }))).returning();
      try {
        const eps = await db.insert(webhookEndpoints).values(orgs.flatMap((o) => Array.from({ length: o === orgs[4] ? 1 : 5 }, () => ({ ...tpl!, id: undefined, workspaceId: o.id, createdBy: null }))) as never).returning();
        for (const e of eps.slice(0, 20)) await fill(e, 100, e.workspaceId);
        await fill(eps[20]!, 1, eps[20]!.workspaceId);
        await db.update(webhookDeliveries).set({ createdAt: new Date(), nextAt: new Date() }).where(eq(webhookDeliveries.endpointId, eps[20]!.id));
        assert.ok((await servedAt(eps[20]!.id, nextMinute(5))) >= 0, "a sixth organisation behind twenty busy endpoints");
      } finally {
        await db.delete(workspaces).where(inArray(workspaces.id, orgs.map((o) => o.id)));
      }
    });

    await t.test("round 17 H1: addresses that never answer do not starve the sixth endpoint", async () => {
      const dead = [];
      for (let i = 0; i < 5; i++) {
        dead.push(await out("/dead"));
        await fill(dead[i]!, 20);
      }
      const mine = await out("/small");
      await A.sendTestWebhook(mine.id);
      slow = "/dead";
      const start = Date.now();
      while (Date.now() - start < 30_000 && (await queued(mine.id))[0]!.status !== "ok") {
        await Out.deliveriesTick(new Date(), server.deps);
        await new Promise((r) => setTimeout(r, 1000));
      }
      assert.equal((await queued(mine.id))[0]!.status, "ok");
      await db.update(webhookEndpoints).set({ status: "paused" }).where(inArray(webhookEndpoints.id, dead.map((d) => d.id)));
      await new Promise((r) => setTimeout(r, 10_500));
      slow = null;
    });

    await t.test("round 17 H2: when its person is gone the endpoint pauses and says so; a test does not hide trouble", async () => {
      await w.share(table.id, w.admin.id, "full").catch(() => {}); // already shared by an earlier step
      as(w.admin);
      const made = await A.createOutgoingWebhook({ name: "ZZ gone", url: "https://hooks.example.com/g", tableIds: [table.id], events: ["row.updated"] });
      ids.push(made.id);
      as(w.owner);
      await db.update(webhookEndpoints).set({ lastError: "Answered 500." }).where(eq(webhookEndpoints.id, made.id));
      await A.sendTestWebhook(made.id);
      await Out.deliveriesTick(later(1000), server.deps);
      assert.equal((await queued(made.id))[0]!.status, "ok");
      assert.equal((await endpoint(made.id)).lastError, "Answered 500.", "a test that works clears nothing");

      await db.update(users).set({ active: false }).where(eq(users.id, w.admin.id));
      await assert.rejects(A.sendTestWebhook(made.id), /can no longer open/);
      const before = (await db.select().from(notifications).where(eq(notifications.workspaceId, w.A.id))).length;
      await Out.enqueueWebhooks(event());
      const after = await endpoint(made.id);
      assert.equal(after.status, "paused");
      assert.match(after.lastError!, /can no longer open/);
      assert.equal((await db.select().from(notifications).where(eq(notifications.workspaceId, w.A.id))).length, before + 1, "the other admin is told");
      assert.ok((await lines(made.id)).some((l) => l.status === "refused"));
      await db.update(users).set({ active: true }).where(eq(users.id, w.admin.id));
    });

    await t.test("round 17 H4: a row moved out of reach still tells the receiver it left the table", async () => {
      const made = await out();
      await db.update(webhookEndpoints).set({ events: ["row.updated", "row.deleted"] }).where(eq(webhookEndpoints.id, made.id));
      const priv = await w.mk({ kind: "page", title: "ZZ private", ownerId: w.member.id, teamspaceId: null } as never);
      const moved = await w.mk({ kind: "page", parentId: priv.id, title: "ZZ moved", ownerId: w.member.id, teamspaceId: null } as never);
      await Out.enqueueWebhooks(event({ rowId: moved.id, kind: "row.deleted", after: null }));
      assert.equal((await queued(made.id)).length, 1);
      await Out.deliveriesTick(later(1000), server.deps);
      assert.equal((await queued(made.id))[0]!.status, "ok");
      assert.equal((await endpoint(made.id)).lastError, null);
      // Its new values are another matter.
      await Out.enqueueWebhooks(event({ rowId: moved.id }));
      assert.equal((await queued(made.id)).length, 1);
    });

    await t.test("round 17 H7 and H9: a huge 200 is a success; a delivery that died on its last try ends like any failure", async () => {
      const made = await out("/big");
      await A.sendTestWebhook(made.id);
      await Out.deliveriesTick(later(1000), server.deps);
      assert.equal((await queued(made.id))[0]!.status, "ok");

      const lost = await out("/lost");
      await A.sendTestWebhook(lost.id);
      await db.update(webhookDeliveries).set({ attempts: Out.RETRY_MS.length + 1 }).where(eq(webhookDeliveries.endpointId, lost.id));
      const told = (await db.select().from(notifications).where(eq(notifications.workspaceId, w.A.id))).length;
      await Out.deliveriesTick(later(1000), server.deps);
      assert.equal((await queued(lost.id))[0]!.status, "failed");
      assert.equal((await endpoint(lost.id)).status, "paused");
      assert.ok((await db.select().from(notifications).where(eq(notifications.workspaceId, w.A.id))).length > told);
      assert.ok((await lines(lost.id)).some((l) => l.status === "failed"));
    });

    await t.test("round 17 H5: a NUL character is refused in plain words", async () => {
      const stage = await w.prop(table.id, "Stage", "select", { options: [{ id: "o1", name: "Done", color: "gray" }] } as never);
      as(w.owner);
      const made = await A.createIncomingWebhook({ name: "ZZ in17", tableId: table.id, keyPropId: key.id, fieldMap: { ref: key.id, stage: stage.id, note: open.id, name: "title" } });
      ids.push(made.id);
      const call = (body: object) => {
        const text = JSON.stringify(body);
        return In.receiveWebhook(made.url.split("/").at(-1)!, new Request("https://pbs.example.com/x", { method: "POST", body: text, headers: { "polarein-signature": signWebhook(made.secret, text) } }));
      };
      for (const body of [{ ref: "a\u0000b" }, { ref: "S2", note: "x\u0000" }, { ref: "S3", name: "n\u0000" }]) {
        const res = await call(body);
        assert.equal(res.status, 422, JSON.stringify(body));
        assert.match(((await res.json()) as { error: string }).error, /character/);
      }
      assert.equal((await call({ ref: "S4", note: "back\\u0000slash" })).status, 200);
    });

    await t.test("round 17 H3: an option is accepted by its name", async () => {
      const stage = await w.prop(table.id, "Phase", "select", { options: [{ id: "p1", name: "Done", color: "gray" }] } as never);
      as(w.owner);
      const made = await A.createIncomingWebhook({ name: "ZZ in3", tableId: table.id, keyPropId: key.id, fieldMap: { ref: key.id, stage: stage.id } });
      ids.push(made.id);
      const text = JSON.stringify({ ref: "H3", stage: "Done" });
      const res = await In.receiveWebhook(made.url.split("/").at(-1)!, new Request("https://pbs.example.com/x", { method: "POST", body: text, headers: { "polarein-signature": signWebhook(made.secret, text) } }));
      assert.equal(res.status, 200);
    });

    await t.test("an organisation has at most 20", async () => {
      for (let i = 0; i < 20; i++) await out(`/n${i}`);
      as(w.owner);
      await assert.rejects(A.createOutgoingWebhook({ name: "n", url: "https://hooks.example.com/", tableIds: [table.id], events: ["row.updated"] }), /at most 20/);

    });
  } finally {
    await server.close();
    await db.delete(notifications).where(inArray(notifications.workspaceId, [w.A.id, w.B.id]));
    await db.delete(webhookEndpoints).where(and(inArray(webhookEndpoints.workspaceId, [w.A.id, w.B.id])));
    await w.cleanup();
  }
});
