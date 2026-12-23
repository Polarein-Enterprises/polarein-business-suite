/*
 * 7.9 AU-7 Tally and AU-8 GitHub, against local fakes (no real call). writeRow is the real one. Skipped without DATABASE_URL;
 * run alone: pnpm exec tsx --env-file=.env --test src/server/connectors-github-tally.db.test.ts
 */
import assert from "node:assert/strict";
import { createHmac, createVerify, generateKeyPairSync, randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { and, asc, eq, inArray } from "drizzle-orm";
import { auditLog, connectionSecrets, connections, connectorEvents, databaseProps, notifications, pages, rowChangeLog, users } from "./db/schema";
import { as, load, makeWorld } from "./search/test-world";
import { fakeHttp } from "./test-support/fake-http";

const keys = generateKeyPairSync("rsa", { modulusLength: 2048, publicKeyEncoding: { type: "spki", format: "pem" }, privateKeyEncoding: { type: "pkcs8", format: "pem" } });
Object.assign(process.env, {
  APP_URL: "https://pbs.example.com", GITHUB_APP_ID: "4242", GITHUB_APP_SLUG: "zz-app", GITHUB_APP_PRIVATE_KEY: keys.privateKey.replace(/\n/g, "\\n"),
  GITHUB_APP_CLIENT_ID: "Iv1.zz", GITHUB_APP_CLIENT_SECRET: "zz-client-secret", GITHUB_APP_WEBHOOK_SECRET: "zz-hook-secret",
});
after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;

const signed = (body: string, secret = "zz-hook-secret") => `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

test("7.9 GitHub", { skip, timeout: 120_000 }, async (t) => {
  const w = await makeWorld();
  const { db } = w;
  const G = load<typeof import("./connectors/github")>("connectors/github");
  const A = load<typeof import("./github-actions")>("github-actions");
  const { outbound } = load<typeof import("./connectors/inbound")>("connectors/inbound");
  const { disconnect } = load<typeof import("./connectors/connections")>("connectors/connections");

  let membership: { status?: number; body: unknown } = { body: { state: "active", role: "admin" } };
  let access: { status?: number; body: unknown } = { body: { permission: "write" } };
  const hub = await fakeHttp((got) => {
    if (got.path === "/login/oauth/access_token") return { body: { access_token: "ghu_zz_user_token" } };
    if (got.path.startsWith("/user/installations"))
      return { body: { total_count: 3, installations: [
        { id: 7001, account: { id: 500, login: "zz-firm", type: "Organization" } },
        { id: 7002, account: { id: 600, login: "zz-someone", type: "User" } },
        { id: 7003, account: { id: 42, login: "zz-me", type: "User" } },
      ] } };
    if (got.path === "/user/memberships/orgs/zz-firm") return membership;
    if (got.path === "/user") return { body: { id: 42, login: "zz-me" } };
    if (got.path === "/app/installations/7001/access_tokens") return { status: 201, body: { token: "ghs_zz_short_lived" } };
    if (got.path === "/repos/zz-firm/app/collaborators/zz-dev/permission") return access;
    if (got.method === "DELETE") return { status: 204, body: "" };
    return { status: 404 };
  });
  Object.assign(outbound, hub.deps);
  // Never the real GitHub: the registry imports github-app as a second copy under tsx, so its revoke is pointed at the fake too.
  const { CONNECTORS } = load<typeof import("./connectors/registry")>("connectors/registry");
  const app = load<typeof import("./connectors/github-app")>("connectors/github-app");
  CONNECTORS.github.revoke = (id) => app.revokeGithub(id, hub.deps);

  const table = await w.mk({ kind: "database", title: "ZZ tasks" });
  const status = await w.prop(table.id, "Status", "status", { options: [{ id: "todo", name: "To do", color: "gray", group: "todo" }, { id: "done", name: "Done", color: "green", group: "complete" }] } as never);
  const link = await w.prop(table.id, "PR", "url");
  await w.prop(table.id, "ID", "unique_id", { config: { uniqueId: { prefix: "PAY" } } });
  const note = await w.prop(table.id, "Note", "text");
  const task = async (number: number, props: Record<string, unknown> = {}) => {
    const row = await w.mk({ kind: "page", parentId: table.id, title: `ZZ task ${number}`, props: { [status.id]: "todo", ...props } });
    await db.update(pages).set({ rowNumber: number }).where(eq(pages.id, row.id));
    return row.id;
  };
  const statusOf = async (id: string) => ((await db.select().from(pages).where(eq(pages.id, id)))[0]!.props as Record<string, unknown>)[status.id];
  const byId = await task(1);
  const byLink = await task(2, { [link.id]: "https://github.com/ZZ-Firm/app/pull/5/files" });
  const byTitle = await task(3);
  const other = await task(12, { [link.id]: "https://github.com/zz-firm/app/pull/55" });

  const pr = (over: Record<string, unknown> = {}, more: Record<string, unknown> = {}) => ({
    action: "closed", installation: { id: 7001 }, repository: { id: 99, full_name: "zz-firm/app" },
    pull_request: { user: { login: "zz-dev" }, number: 5, merged: true, title: "Fix pay-3, not PAY-30 or XPAY-12", html_url: "https://github.com/zz-firm/app/pull/5", head: { ref: "feature/PAY-1-rounding" }, ...over },
    ...more,
  });
  const hook = (payload: unknown, o: { event?: string; signature?: string | null; body?: string } = {}) => {
    const body = o.body ?? JSON.stringify(payload);
    const headers: Record<string, string> = { "x-github-event": o.event ?? "pull_request", "x-github-delivery": randomUUID() };
    if (o.signature !== null) headers["x-hub-signature-256"] = o.signature ?? signed(body);
    return G.receiveGithub(new Request("https://pbs.example.com/api/connectors/github/webhook", { method: "POST", body, headers }));
  };
  const conn = async (ws = w.A.id) => (await db.select().from(connections).where(and(eq(connections.workspaceId, ws), eq(connections.connectorKey, "github"))).orderBy(asc(connections.createdAt))).at(-1)!;
  const grant = (code: string, installationId: string) => ({ code, installationId, redirectUri: "https://pbs.example.com/cb" });
  const logged = async () => db.select().from(connectorEvents).where(eq(connectorEvents.workspaceId, w.A.id));

  try {
    await t.test("only someone who administers the GitHub account can claim it", async () => {
      as(w.bOwner);
      // A member of the company, an invited one, and an app without the Members permission: none may claim the company.
      for (const reply of [{ body: { state: "active", role: "member" } }, { body: { state: "pending", role: "admin" } }, { status: 403, body: {} }, { status: 404, body: {} }]) {
        membership = reply;
        assert.equal(await G.saveGithubInstall(w.bOwner, grant("x", "7001")), "not_admin");
      }
      // Somebody else's personal account, reachable only as a collaborator.
      assert.equal(await G.saveGithubInstall(w.bOwner, grant("x", "7002")), "not_admin");
      assert.equal(await conn(w.B.id), undefined);
      assert.equal(await G.saveGithubInstall(w.bOwner, grant("x", "7003")), "ok", "one's own account");
      await disconnect({ id: w.bOwner.id, workspaceId: w.B.id }, (await conn(w.B.id)).id);
      membership = { body: { state: "active", role: "admin" } };
    });

    await t.test("an installation is claimed only after the person's own token lists it, and by one organisation", async () => {
      as(w.owner);
      assert.equal(await G.saveGithubInstall(w.owner, grant("c1", "999")), "not_yours");
      assert.equal(await G.saveGithubInstall(w.owner, grant("c2", "7001")), "ok");
      const mine = await conn();
      assert.deepEqual([mine.externalId, mine.name, mine.status], ["7001", "zz-firm", "active"]);
      assert.equal((await db.select().from(connectionSecrets).where(eq(connectionSecrets.connectionId, mine.id))).length, 0, "no token is kept");
      assert.equal(await G.saveGithubInstall(w.bOwner, grant("c3", "7001")), "taken");
      assert.notEqual((await conn(w.B.id)).status, "active");
      assert.equal(await G.saveGithubInstall(w.owner, grant("c4", "7001")), "ok");
      assert.equal((await db.select().from(connections).where(eq(connections.workspaceId, w.A.id))).length, 1, "still one connection");
      assert.equal(hub.calls.find((c) => c.path.startsWith("/user/installations"))!.headers.authorization, "Bearer ghu_zz_user_token");
    });

    await t.test("only an admin with full access picks the table, status column and value", async () => {
      const id = (await conn()).id;
      const rule = { tableId: table.id, statusPropId: status.id, mergedValue: "done" };
      as(w.member);
      await assert.rejects(A.saveGithubTables({ connectionId: id, tables: [rule] }), /owners and admins/);
      as(w.admin);
      await assert.rejects(A.saveGithubTables({ connectionId: id, tables: [rule] }), /full access|no longer|not found/i);
      as(w.bOwner);
      await assert.rejects(A.saveGithubTables({ connectionId: id, tables: [rule] }));
      as(w.owner);
      await assert.rejects(A.saveGithubTables({ connectionId: id, tables: [{ ...rule, mergedValue: "nope" }] }), /column/i);
      await assert.rejects(A.saveGithubTables({ connectionId: id, tables: [{ ...rule, statusPropId: note.id }] }), /column/i);
    });

    await t.test("nothing moves without a table, a signature or a merge", async () => {
      assert.equal((await hook(pr())).status, 200);
      assert.equal(await statusOf(byId), "todo", "no table chosen yet: the connector reaches nothing");
      as(w.owner);
      await A.saveGithubTables({ connectionId: (await conn()).id, tables: [{ tableId: table.id, statusPropId: status.id, mergedValue: "done" }] });
      assert.equal((await hook(pr(), { signature: null })).status, 401);
      assert.equal((await hook(pr(), { signature: signed(JSON.stringify(pr()), "wrong") })).status, 401);
      assert.equal((await hook(pr(), { signature: "sha256=00" })).status, 401);
      assert.equal((await hook(null, { body: "x".repeat(2_100_000) })).status, 413);
      await hook(pr({ merged: false }));
      await hook(pr({}, { action: "opened" }));
      assert.equal((await hook(pr({}, { installation: { id: 31337 } }))).status, 202);
      assert.equal(await statusOf(byId), "todo");
    });

    await t.test("a merge moves the rows named by ID or by address, once, with the connector in history", async () => {
      assert.equal((await hook(pr())).status, 200);
      assert.deepEqual([await statusOf(byId), await statusOf(byLink), await statusOf(byTitle), await statusOf(other)], ["done", "done", "done", "todo"]);
      const changes = await db.select().from(rowChangeLog).where(eq(rowChangeLog.pageId, byId));
      assert.deepEqual(changes.map((c) => [c.label, c.propIds]), [["GitHub", [status.id]]]);
      // Someone moves a task back; the same merge delivered again leaves it.
      await db.update(pages).set({ props: { [status.id]: "todo" } }).where(eq(pages.id, byId));
      assert.equal((await hook(pr())).status, 200);
      assert.equal(await statusOf(byId), "todo");
      assert.equal((await logged()).filter((l) => l.rowIds.includes(byId)).length, 1);
    });

    await t.test("the person it runs as is checked at the merge", async () => {
      await db.update(users).set({ role: "member" }).where(eq(users.id, w.owner.id));
      const row = await task(20);
      await hook(pr({ number: 20, title: "PAY-20" }));
      assert.equal(await statusOf(row), "todo");
      assert.ok((await conn()).lastError);
      await db.update(users).set({ role: "owner" }).where(eq(users.id, w.owner.id));
    });

    await t.test("a retyped column is a plain failed line, never a raw error", async () => {
      await db.update(databaseProps).set({ type: "number" }).where(eq(databaseProps.id, status.id));
      const row = await task(21);
      assert.equal((await hook(pr({ number: 21, title: "PAY-21" }))).status, 200);
      assert.ok((await logged()).some((l) => l.status === "failed" && /Status/.test(l.summary)));
      await db.update(databaseProps).set({ type: "status" }).where(eq(databaseProps.id, status.id));
      assert.equal(await statusOf(row), "todo");
    });

    await t.test("a branch or title counts only from someone who can write; a pasted address always; five rows at most", async () => {
      const reset = async () => {
        for (const r of await db.select().from(pages).where(eq(pages.parentId, table.id))) await db.update(pages).set({ props: { ...(r.props as object), [status.id]: "todo" } }).where(eq(pages.id, r.id));
      };
      const many: string[] = [];
      for (const n of [121, 122, 123, 124, 125, 126, 127]) many.push(await task(n));
      const linked = await task(130, { [link.id]: "https://github.com/zz-firm/app/pull/8" });
      const merge = () => hook(pr({ number: 8, title: "PAY-121 PAY-122 PAY-123 PAY-124 PAY-125 PAY-126 PAY-127", head: { ref: "x" }, html_url: "https://github.com/zz-firm/app/pull/8" }));
      const moved = async () => (await Promise.all(many.map(statusOf))).filter((s) => s === "done").length;
      for (const reply of [{ body: { permission: "read" } }, { body: { permission: "none" } }, { status: 404, body: {} }]) {
        access = reply;
        await reset();
        await db.delete(connectorEvents).where(eq(connectorEvents.workspaceId, w.A.id));
        assert.equal((await merge()).status, 200);
        assert.equal(await moved(), 0);
        assert.equal(await statusOf(linked), "done", "its own link in PBS names it");
        assert.ok((await logged()).some((l) => l.status === "refused"));
      }
      // GitHub can't be asked: not a "no". The delivery fails, so it can be sent again.
      access = { status: 500, body: {} };
      await reset();
      await db.delete(connectorEvents).where(eq(connectorEvents.workspaceId, w.A.id));
      assert.equal((await merge()).status, 500);
      assert.equal(await moved(), 0);
      assert.equal(await statusOf(linked), "done");
      assert.ok(!(await logged()).some((l) => l.status === "refused"));
      access = { body: { permission: "write" } };
      await reset();
      await db.delete(connectorEvents).where(eq(connectorEvents.workspaceId, w.A.id));
      await merge();
      assert.equal((await moved()) + Number((await statusOf(linked)) === "done"), 5);
      assert.ok(!JSON.stringify(await logged()).includes("ghs_zz"));
    });

    await t.test("ignored events don't use up the minute's allowance, and one good table doesn't hide a stuck one", async () => {
      for (let i = 0; i < 305; i++) await hook(pr({}, { action: "opened" }));
      const fresh = await task(140);
      // A second table that is stuck: a good merge elsewhere must not say all is well.
      const second = await w.mk({ kind: "database", title: "ZZ other tasks" });
      const state = await w.prop(second.id, "State", "status", { options: [{ id: "d", name: "Done", color: "green", group: "complete" }] } as never);
      as(w.owner);
      const id = (await conn()).id;
      await A.saveGithubTables({ connectionId: id, tables: [{ tableId: table.id, statusPropId: status.id, mergedValue: "done" }, { tableId: second.id, statusPropId: state.id, mergedValue: "d" }] });
      await db.update(databaseProps).set({ type: "text" }).where(eq(databaseProps.id, state.id));
      await db.update(connections).set({ status: "needs_attention" }).where(eq(connections.id, id));
      assert.equal((await hook(pr({ number: 9, title: "PAY-140", head: { ref: "x" } }))).status, 200);
      assert.equal(await statusOf(fresh), "done");
      assert.equal((await conn()).status, "needs_attention");
      await db.update(connections).set({ status: "active" }).where(eq(connections.id, id));
    });

    await t.test("removal at GitHub is shown; disconnect removes the installation, signed as the app", async () => {
      const notices = async () => (await db.select().from(notifications).where(and(eq(notifications.workspaceId, w.A.id), eq(notifications.kind, "connector_attention")))).filter((n) => JSON.stringify(n.detail).includes("suspended"));
      await hook({ action: "unsuspend", installation: { id: 7001 } }, { event: "installation" });
      await hook({ action: "suspend", installation: { id: 7001 } }, { event: "installation" });
      await hook({ action: "suspend", installation: { id: 7001 } }, { event: "installation" });
      assert.equal((await conn()).status, "needs_attention");
      const told = await notices();
      assert.deepEqual(told.map((n) => n.userId).sort(), [w.owner.id, w.admin.id].sort(), "each admin once");
      assert.equal((told[0]!.detail as { href: string }).href, "/settings/organisation/connectors");
      await hook({ action: "unsuspend", installation: { id: 7001 } }, { event: "installation" });
      assert.equal((await conn()).status, "active");
      as(w.owner);
      await disconnect({ id: w.owner.id, workspaceId: w.A.id }, (await conn()).id);
      const del = hub.calls.findLast((c) => c.method === "DELETE")!;
      assert.equal(del.path, "/app/installations/7001");
      const [head, claims, sig] = del.headers.authorization!.replace("Bearer ", "").split(".");
      assert.ok(createVerify("RSA-SHA256").update(`${head}.${claims}`).verify(keys.publicKey, sig!, "base64url"));
      const c = JSON.parse(Buffer.from(claims!, "base64url").toString()) as { iat: number; exp: number; iss: string };
      assert.ok(c.exp - c.iat <= 600 && c.iss === "4242");
      const n = hub.calls.length;
      await db.update(pages).set({ props: { [status.id]: "todo" } }).where(eq(pages.id, byLink));
      assert.equal((await hook(pr({}, { repository: { id: 100, full_name: "zz-firm/app" } }))).status, 202);
      assert.equal(await statusOf(byLink), "todo");
      assert.equal(hub.calls.length, n);
      const audit = await db.select().from(auditLog).where(eq(auditLog.workspaceId, w.A.id));
      for (const action of ["connector.connected", "connector.tables_changed", "connector.disconnected"]) assert.ok(audit.some((a) => a.action === action), action);
      assert.ok(!JSON.stringify([audit, await logged()]).match(/zz-hook-secret|zz-client-secret|ghu_zz|PRIVATE KEY/));

      // Installed again: the table rules come back with it.
      const rules = (await conn()).config;
      assert.ok((rules as { tables: unknown[] }).tables.length);
      assert.equal(await G.saveGithubInstall(w.owner, grant("c9", "7001")), "ok");
      const again = (await db.select().from(connections).where(and(eq(connections.workspaceId, w.A.id), eq(connections.connectorKey, "github"), eq(connections.status, "active"))))[0]!;
      assert.deepEqual(again.config, rules);
    });
  } finally {
    await hub.close();
    await db.delete(connections).where(inArray(connections.workspaceId, [w.A.id, w.B.id]));
    await w.cleanup();
  }
});

test("7.9 Tally", { skip, timeout: 120_000 }, async (t) => {
  const w = await makeWorld();
  const { db } = w;
  const T = load<typeof import("./connectors/tally")>("connectors/tally");
  const A = load<typeof import("./tally-actions")>("tally-actions");

  const mk = async (title: string, columns: [string, string][]) => {
    const table = await w.mk({ kind: "database", title });
    const p: Record<string, string> = {};
    for (const [name, type] of columns) p[name] = (await w.prop(table.id, name, type as never)).id;
    return { id: table.id, p };
  };
  const bills = await mk("ZZ bills", [["key", "text"], ["party", "text"], ["ref", "text"], ["date", "date"], ["due", "date"], ["amount", "number"], ["mine", "text"]]);
  const ledgers = await mk("ZZ ledgers", [["key", "text"], ["group", "text"], ["balance", "number"]]);
  const elsewhere = await mk("ZZ elsewhere", [["key", "text"]]);
  const input = {
    company: "ZZ Traders", everyMinutes: 60, groups: ["Sundry Debtors", "Sundry Creditors", "North"],
    tables: {
      bills: { tableId: bills.id, keyPropId: bills.p.key!, fields: { party: bills.p.party!, ref: bills.p.ref!, date: bills.p.date!, dueDate: bills.p.due!, amount: bills.p.amount! } },
      ledgers: { tableId: ledgers.id, keyPropId: ledgers.p.key!, fields: { group: ledgers.p.group!, balance: ledgers.p.balance! } },
    },
  };
  const rows = async (id: string) => (await db.select().from(pages).where(eq(pages.parentId, id)).orderBy(asc(pages.title))).map((r) => ({ id: r.id, title: r.title, props: r.props as Record<string, unknown>, editedAt: r.lastEditedAt?.getTime() }));
  let token = "";
  const call = async (body: unknown, o: { token?: string; method?: string } = {}) => {
    const method = o.method ?? "POST";
    const res = await T.receiveTally(new Request("https://pbs.example.com/api/connectors/tally/ingest", { method, headers: { authorization: `Bearer ${o.token ?? token}` }, ...(method === "POST" ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}) }));
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  };
  const bill = (ref: string, amount: number, party = "ZZ Buyer") => ({ id: `${party}|${ref}`, party, ref, date: "2026-04-01", dueDate: "2026-05-01", amount });
  const send = (records: unknown[], more: Record<string, unknown> = {}) => call({ company: "ZZ Traders", kind: "bills", records, ...more });

  try {
    await t.test("setting up: admins with full access, columns of the right type; the token is shown once and only its hash kept", async () => {
      as(w.member);
      await assert.rejects(A.connectTally(input), /owners and admins/);
      as(w.admin);
      await assert.rejects(A.connectTally(input), /full access|no longer|not found/i);
      as(w.owner);
      await assert.rejects(A.connectTally({ ...input, tables: { bills: { ...input.tables.bills, fields: { amount: bills.p.party! } } } }), /column/i);
      await assert.rejects(A.connectTally({ ...input, tables: { bills: { ...input.tables.bills, keyPropId: elsewhere.p.key! } } }), /column/i);
      await assert.rejects(A.connectTally({ ...input, tables: {} }));
      const made = await A.connectTally(input);
      token = made.token;
      assert.match(token, /^[\w-]{43}$/);
      assert.equal(made.url, "https://pbs.example.com");
      const stored = JSON.stringify([await A.tallySettings(), await db.select().from(connections).where(eq(connections.workspaceId, w.A.id))]);
      assert.ok(!stored.includes(token));
      await assert.rejects(A.connectTally(input), /Disconnect the current/);
    });

    await t.test("the token reaches the ingest route only, and a wrong one learns nothing", async () => {
      assert.equal((await call({}, { token: "a".repeat(43) })).status, 401);
      assert.equal((await call({}, { token: "" })).status, 401);
      assert.deepEqual((await call(undefined, { method: "GET" })).json, { ok: true, company: "ZZ Traders", kinds: ["ledgers", "bills"], everyMinutes: 60, agentVersion: 1, groups: ["Sundry Debtors", "Sundry Creditors", "North"] });
      assert.equal((await call("x".repeat(1_100_000))).status, 413);
      assert.equal((await call("not json")).status, 400);
      assert.equal((await call({ company: "ZZ Other", kind: "bills", records: [bill("B1", 1)] })).status, 409);
      assert.equal((await call({ company: "ZZ Other", kind: "bills", records: [bill("B1", 1)] })).status, 409);
      // Typed in another case in Settings, it is the same company.
      assert.equal((await call({ company: " zz TRADERS ", kind: "bills", records: [] })).status, 200);
      assert.equal((await db.select().from(notifications).where(and(eq(notifications.workspaceId, w.A.id), eq(notifications.kind, "connector_attention")))).length, 2, "owner and admin, once");
      assert.equal((await call({ company: "ZZ Traders", kind: "receipts", records: [] })).status, 409, "no table was chosen for receipts");
      assert.equal((await rows(bills.id)).length, 0);
    });

    await t.test("bills land in the chosen table, again without duplicates, and only changes are written", async () => {
      const first = await send([bill("B1", 100.5), bill("B2", 200)]);
      assert.deepEqual([first.status, first.json.written, first.json.unchanged], [200, 2, 0]);
      const [one] = await rows(bills.id);
      assert.deepEqual([one!.title, one!.props[bills.p.party!], one!.props[bills.p.amount!], one!.props[bills.p.key!]], ["ZZ Buyer · B1", "ZZ Buyer", 100.5, "bill:ZZ Buyer|B1"]);
      await db.update(pages).set({ props: { ...one!.props, [bills.p.mine!]: "chased" } }).where(eq(pages.id, one!.id));
      const before = await rows(bills.id);
      const again = await send([bill("B1", 100.5), bill("B2", 200)]);
      assert.deepEqual([again.json.written, again.json.unchanged], [0, 2]);
      assert.deepEqual((await rows(bills.id)).map((r) => r.editedAt), before.map((r) => r.editedAt));
      await send([bill("B1", 50)]);
      const now = await rows(bills.id);
      assert.deepEqual([now.length, now[0]!.props[bills.p.amount!], now[0]!.props[bills.p.mine!]], [2, 50, "chased"], "unmapped columns are left alone");
    });

    await t.test("a bill no longer outstanding goes to 0, only for the parties the answer covers", async () => {
      await send([], { open: [], parties: [] });
      await send([], { open: [] });
      await send([], { open: [], parties: ["ZZ Other party"] });
      assert.equal((await rows(bills.id))[1]!.props[bills.p.amount!], 200);
      const res = await send([], { open: ["ZZ Buyer|B1"], parties: ["ZZ Buyer"] });
      assert.equal(res.json.settled, 1);
      assert.deepEqual((await rows(bills.id)).map((r) => r.props[bills.p.amount!]), [50, 0]);
    });

    await t.test("more than half the open bills paid at once is held back until an admin confirms it", async () => {
      await send(Array.from({ length: 12 }, (_, i) => bill(`H${i}`, 10)));
      const open = async () => (await rows(bills.id)).filter((r) => r.props[bills.p.amount!] !== 0).length;
      const before = await open();
      const settle = () => send([], { open: [], parties: ["ZZ Buyer"] });
      const held = await settle();
      assert.deepEqual([held.status, await open()], [409, before]);
      await send([bill("H0", 11)]);
      assert.equal((await db.select().from(connections).where(and(eq(connections.workspaceId, w.A.id), eq(connections.connectorKey, "tally"))))[0]!.status, "needs_attention", "a later good batch does not hide it");
      // In parts it adds up over the day, too.
      assert.equal((await send([], { open: Array.from({ length: 8 }, (_, i) => `ZZ Buyer|H${i}`), parties: ["ZZ Buyer"] })).status, 200);
      assert.equal((await settle()).status, 409);
      as(w.owner);
      const tally = async () => (await A.tallySettings()).connection!;
      const waiting = (await tally()).config.held;
      assert.ok(waiting! > 0);
      // Any other save (the interval, say) opens nothing and leaves it flagged.
      await A.updateTally((await tally()).id, { ...input, everyMinutes: 30 });
      assert.deepEqual([(await tally()).config.held, (await tally()).status], [waiting, "needs_attention"]);
      assert.equal((await settle()).status, 409);
      await A.updateTally((await tally()).id, { ...input, confirmHeld: true });
      assert.deepEqual([(await tally()).config.held, (await tally()).status], [undefined, "active"]);
      assert.equal((await settle()).status, 200);
      assert.equal(await open(), 0);
    });

    await t.test("zeros sent as records count towards the same hold; a cancelled receipt goes to 0; a removed ledger is only logged", async () => {
      const receipts = await mk("ZZ receipts", [["key", "text"], ["party", "text"], ["amount", "number"]]);
      as(w.owner);
      const connectionId = (await A.tallySettings()).connection!.id;
      await A.updateTally(connectionId, { ...input, tables: { ...input.tables, receipts: { tableId: receipts.id, keyPropId: receipts.p.key!, fields: { party: receipts.p.party!, amount: receipts.p.amount! } } } });
      // As a day after the admin saved: nothing is let through any more.
      const [saved] = await db.select().from(connections).where(eq(connections.id, connectionId));
      await db.update(connections).set({ config: { ...(saved!.config as object), allowSettleUntil: undefined }, status: "active" }).where(eq(connections.id, connectionId));
      const post = (kind: string, records: unknown[], more: Record<string, unknown> = {}) => call({ company: "ZZ Traders", kind, records, ...more });
      const amounts = async () => (await rows(receipts.id)).map((r) => r.props[receipts.p.amount!]);
      const paid = Array.from({ length: 8 }, (_, i) => ({ id: `R${i}`, party: "ZZ Buyer", amount: 100 }));
      await post("receipts", paid);
      const zeroed = await post("receipts", paid.map((r) => ({ ...r, amount: 0 })));
      assert.deepEqual([zeroed.status, zeroed.json.held, (await amounts()).filter((n) => n === 100).length], [200, 8, 8]);
      assert.equal((await db.select().from(connections).where(eq(connections.id, connectionId)))[0]!.status, "needs_attention");
      const one = await post("receipts", [], { cancelled: ["R0", "never-sent"] });
      assert.deepEqual([one.status, one.json.settled, (await amounts()).filter((n) => n === 0).length], [200, 1, 1]);
      assert.equal((await post("receipts", [], { cancelled: paid.map((r) => r.id) })).json.held, 7);
      assert.equal((await db.select().from(connections).where(eq(connections.id, connectionId)))[0]!.status, "needs_attention", "a good batch does not hide it");

      await send(Array.from({ length: 12 }, (_, i) => bill(`Z${i}`, 10)));
      const before = (await rows(bills.id)).filter((r) => r.props[bills.p.amount!] === 10).length;
      assert.equal((await send(Array.from({ length: 12 }, (_, i) => bill(`Z${i}`, 0)))).json.held, 12);
      assert.equal((await rows(bills.id)).filter((r) => r.props[bills.p.amount!] === 10).length, before);

      assert.equal((await post("ledgers", [], { removed: 2 })).status, 200);
      const log = JSON.stringify(await db.select().from(connectorEvents).where(eq(connectorEvents.connectionId, connectionId)));
      assert.match(log, /1 cancelled or deleted receipt/);
      assert.match(log, /2 ledgers are no longer/);
      as(w.owner);
      await A.updateTally(connectionId, input);
      for (const r of await rows(bills.id)) if (r.title.includes(" · Z")) await db.update(pages).set({ deletedAt: new Date() }).where(eq(pages.id, r.id));
    });

    await t.test("salary and staff ledgers are refused; only the ticked groups are taken", async () => {
      const res = await call({ company: "ZZ Traders", kind: "ledgers", unreadable: 3, records: [
        { id: "g1", name: "ZZ Buyer", group: "North", primaryGroup: "Sundry Debtors", balance: 10 },
        { id: "g2", name: "ZZ Salary Payable", group: "Sundry Creditors", primaryGroup: "Sundry Creditors", balance: 90000 },
        { id: "g3", name: "ZZ Person", group: "Wages", primaryGroup: "Sundry Creditors", balance: 90000 },
        { id: "g4", name: "ZZ Rent", group: "Indirect Expenses", primaryGroup: "Indirect Expenses", balance: 5 },
      ] });
      assert.deepEqual([res.json.written, res.json.skipped], [1, 3]);
      assert.deepEqual((await rows(ledgers.id)).map((r) => r.title), ["ZZ Buyer"]);
      assert.equal((await send([bill("S1", 5, "ZZ Salary Payable")])).json.skipped, 1);
      const log = JSON.stringify(await db.select().from(connectorEvents).where(eq(connectorEvents.workspaceId, w.A.id)));
      assert.ok(!/ZZ Salary|ZZ Person|90000|ZZ Buyer/.test(log), "no names or amounts in the log");
      assert.match(log, /3 amounts could not be read/);
    });

    await t.test("access is read at every run; rotating the token stops the old one", async () => {
      await db.update(users).set({ role: "member" }).where(eq(users.id, w.owner.id));
      assert.equal((await send([bill("B9", 1)])).status, 409);
      const count = (await rows(bills.id)).length;
      await db.update(users).set({ role: "owner" }).where(eq(users.id, w.owner.id));
      await db.update(databaseProps).set({ type: "date" }).where(eq(databaseProps.id, bills.p.amount!));
      const bad = await send([bill("B9", 1)]);
      assert.deepEqual([bad.status, bad.json.failed], [200, 1]);
      await db.update(databaseProps).set({ type: "number" }).where(eq(databaseProps.id, bills.p.amount!));
      assert.equal((await rows(bills.id)).length, count);
      as(w.owner);
      const id = (await A.tallySettings()).connection!.id;
      const old = token;
      token = (await A.rotateTallyToken(id)).token;
      assert.equal((await call({}, { token: old })).status, 401);
      assert.equal((await send([])).status, 200);
      assert.ok((await db.select().from(auditLog).where(eq(auditLog.workspaceId, w.A.id))).some((a) => a.action === "connector.token_rotated"));
    });
  } finally {
    await db.delete(connections).where(inArray(connections.workspaceId, [w.A.id, w.B.id]));
    await w.cleanup();
  }
});
