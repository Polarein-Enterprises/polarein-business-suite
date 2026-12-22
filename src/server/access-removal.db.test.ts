/*
 * 7.6 phase 7 (AC-15): a removed person's open sockets are closed by the recheck, a lost share or teamspace seat closes or downgrades
 * one, their Google connection is revoked (fake Google fetch), and the nightly sweep deletes only old rows. Hocuspocus is a plain
 * object here, not a running server. Run alone: pnpm exec tsx --env-file=.env --test src/server/access-removal.db.test.ts
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createRequire } from "node:module";
import { eq } from "drizzle-orm";
import postgres from "postgres";
import { purgeAuditLog } from "./test-support/purge-audit";

const skip = !process.env.DATABASE_URL;
const req = createRequire(`${process.cwd()}/src/server/x.ts`);
req.cache[req.resolve("server-only")] = { id: "server-only", filename: "server-only", loaded: true, exports: {} } as never;
const sql = skip ? (null as never) : postgres(process.env.DATABASE_URL!, { max: 2 });
after(async () => {
  await sql?.end();
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
});

test("removal: sockets closed by the recheck, downgrade on a lost level, Google revoked, sweep keeps recent rows", { skip, timeout: 60_000 }, async () => {
  const { db, schema } = req(`${process.cwd()}/src/server/db/index.ts`) as typeof import("./db");
  const { seal } = req(`${process.cwd()}/src/server/secret-box.ts`) as typeof import("./secret-box");
  const { handleUserRemoved } = req(`${process.cwd()}/src/server/user-removed.ts`) as typeof import("./user-removed");
  const { recheckHocuspocus } = await import("../../server/access-recheck");
  const { sweepAccess } = await import("../../server/access-sweep");
  const tag = `zz-p7-${Date.now()}`;
  const [ws] = await db.insert(schema.workspaces).values({ name: `ZZ ${tag}` }).returning();
  try {
    const mk = (n: string, role: "owner" | "member" = "member") => db.insert(schema.users).values({ workspaceId: ws.id, email: `${n}-${tag}@example.com`, name: n, role }).returning().then((r) => r[0]);
    const [boss, ann, bob, cy] = [await mk("boss", "owner"), await mk("ann"), await mk("bob"), await mk("cy")];
    const [ts] = await db.insert(schema.teamspaces).values({ workspaceId: ws.id, name: `ZZ ${tag}`, visibility: "open", createdBy: boss.id }).returning();
    await db.insert(schema.teamspaceMembers).values([{ teamspaceId: ts.id, userId: ann.id, role: "member", sidebarPosition: "a0" }, { teamspaceId: ts.id, userId: bob.id, role: "member", sidebarPosition: "a1" }]);
    const [page] = await db.insert(schema.pages).values({ workspaceId: ws.id, ownerId: null, createdBy: boss.id, position: "a0", title: "ZZ p", teamspaceId: ts.id }).returning();
    const [share] = await db.insert(schema.pageShares).values({ pageId: page.id, userId: cy.id, level: "edit", createdBy: boss.id } as never).returning();

    const conn = (userId: string, level: "edit" | "view") => ({ context: { userId, level, service: null as string | null }, readOnly: false, closed: null as null | { code: number }, close(e?: { code: number; reason: string }) { this.closed = e ?? { code: 1000 }; } });
    const [cAnn, cBob, cCy, cSvc] = [conn(ann.id, "edit"), conn(bob.id, "edit"), conn(cy.id, "edit"), conn("service", "edit")];
    cSvc.context.service = "comments";
    const hp = { documents: new Map([[page.id, { connections: new Map([[cAnn, 1], [cBob, 1], [cCy, 1], [cSvc, 1]]) }]]) };

    assert.deepEqual(await recheckHocuspocus(sql, hp as never), { closed: 0, readonly: 0 }); // everyone still has their level

    // Ann is removed (as changeMember does): she is closed at once, the others untouched.
    await db.update(schema.users).set({ active: false, removedAt: new Date() }).where(eq(schema.users.id, ann.id));
    assert.deepEqual(await recheckHocuspocus(sql, hp as never, ann.id), { closed: 1, readonly: 0 });
    assert.equal(cAnn.closed?.code, 4403);
    hp.documents.get(page.id)!.connections.delete(cAnn); // the real server drops a closed connection
    assert.equal(cBob.closed, null);

    // Bob is made a viewer of the teamspace: still in, read-only. Cy loses the share: closed. The service client is never touched.
    await db.update(schema.teamspaceMembers).set({ role: "viewer" }).where(eq(schema.teamspaceMembers.userId, bob.id));
    await db.delete(schema.pageShares).where(eq(schema.pageShares.id, share.id));
    assert.deepEqual(await recheckHocuspocus(sql, hp as never), { closed: 1, readonly: 1 });
    assert.equal(cBob.readOnly, true);
    assert.equal(cBob.closed, null);
    assert.equal(cCy.closed?.code, 4403);
    assert.equal(cSvc.closed, null);

    // Google: revoked at Google (fake fetch), connection deleted, and the person's row is the only one touched.
    await db.insert(schema.userConnections).values({ workspaceId: ws.id, userId: ann.id, provider: "google", accountEmail: ann.email, scopes: ["openid"], accessSealed: seal("at"), refreshSealed: seal("rt-ann"), expiresAt: new Date(Date.now() + 3600_000), status: "connected" });
    const seen: string[] = [];
    const f = (async (url: string, init?: RequestInit) => (seen.push(`${url} ${new URLSearchParams(String(init?.body)).get("token")}`), new Response("{}"))) as unknown as typeof fetch;
    await handleUserRemoved(ws.id, ann.id, f);
    assert.deepEqual(seen, ["https://oauth2.googleapis.com/revoke rt-ann"]);
    assert.equal((await db.select().from(schema.userConnections).where(eq(schema.userConnections.workspaceId, ws.id))).length, 0);

    // Sweep: a share expired 40 days ago goes, one expired yesterday stays.
    await db.insert(schema.pageShares).values([{ pageId: page.id, userId: bob.id, level: "view", createdBy: boss.id, expiresAt: new Date(Date.now() - 40 * 86400_000) }, { pageId: page.id, userId: boss.id, level: "view", createdBy: boss.id, expiresAt: new Date(Date.now() - 86400_000) }] as never);
    assert.equal((await sweepAccess(sql)).shares >= 1, true);
    const left = await db.select().from(schema.pageShares).where(eq(schema.pageShares.pageId, page.id));
    assert.deepEqual(left.map((s) => s.userId), [boss.id]);
  } finally {
    await db.delete(schema.pageShares).where(eq(schema.pageShares.createdBy, (await db.select().from(schema.users).where(eq(schema.users.workspaceId, ws.id)))[0]?.id ?? ws.id));
    await db.delete(schema.userConnections).where(eq(schema.userConnections.workspaceId, ws.id));
    await db.delete(schema.pages).where(eq(schema.pages.workspaceId, ws.id));
    await db.delete(schema.teamspaceMembers).where(eq(schema.teamspaceMembers.teamspaceId, (await db.select().from(schema.teamspaces).where(eq(schema.teamspaces.workspaceId, ws.id)))[0]?.id ?? ws.id));
    await db.delete(schema.teamspaces).where(eq(schema.teamspaces.workspaceId, ws.id));
    await purgeAuditLog(db, [ws.id]);
    await db.delete(schema.users).where(eq(schema.users.workspaceId, ws.id));
    await db.delete(schema.workspaces).where(eq(schema.workspaces.id, ws.id));
  }
});
