/*
 * 7.6, Aman's 22 Dec decisions (every guest is a client; comment box; public links; join requests with no pages; settings vs people flags).
 * Skipped without DATABASE_URL; run alone: pnpm exec tsx --env-file=.env --test src/server/guest-decisions.db.test.ts
 * Own workspace "ZZ guest-decisions", deleted at the end.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createRequire } from "node:module";
import { eq } from "drizzle-orm";
import * as Y from "yjs";
import { isClient } from "../lib/access";
import { purgeAuditLog } from "./test-support/purge-audit";
import { notifications, pageDocs, pageShares, pages, shareLinks, teamspaceMembers, teamspaces, users, workspaces } from "./db/schema";

after(async () => {
  await (globalThis as { pbsBlocknote?: { worker: { terminate: () => Promise<number> } } }).pbsBlocknote?.worker.terminate();
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
});
const skip = !process.env.DATABASE_URL;
const req = createRequire(`${process.cwd()}/src/server/x.ts`);
const stub = (id: string, exports: object) => {
  const f = id.startsWith(".") ? `${process.cwd()}/src/server/${id.slice(2)}.ts` : req.resolve(id);
  req.cache[f] = { id: f, filename: f, loaded: true, exports } as never;
};
const load = <T,>(m: string) => req(`${process.cwd()}/src/server/${m}.ts`) as T;
let me: typeof users.$inferSelect;
stub("server-only", {});
stub("next/cache", { revalidatePath: () => {}, revalidateTag: () => {}, updateTag: () => {}, unstable_cache: <T,>(fn: T) => fn });
stub("next/headers", { headers: async () => new Headers({ "x-forwarded-for": "203.0.113.9" }) });
stub("./session", { getCurrentUser: async () => me, getSignedInUser: async () => me });

test("guest decisions (Aman 22 Dec)", { skip, timeout: 120_000 }, async () => {
  const { db } = load<typeof import("./db/index")>("db/index");
  const P = load<typeof import("./pages")>("pages");
  const { grantableUsers } = load<typeof import("./share-policy")>("share-policy");
  const ps = load<typeof import("./public-share")>("public-share");
  const J = load<typeof import("./teamspace-join-actions")>("teamspace-join-actions");
  const E = load<typeof import("./inbox-actions")>("inbox-actions");
  const [ws] = await db.insert(workspaces).values({ name: "ZZ guest-decisions" }).returning();
  try {
    const tag = Date.now();
    const person = (name: string, role: "owner" | "member" | "guest") => db.insert(users).values({ workspaceId: ws.id, email: `${name}-${tag}@example.com`, name, role }).returning().then((r) => r[0]);
    const root = await person("root", "owner");
    const guest = await person("guest", "guest"); // no company
    const member = await person("member", "member");
    const mk = (title: string, extra: Partial<typeof pages.$inferInsert> = {}) => db.insert(pages).values({ workspaceId: ws.id, ownerId: root.id, createdBy: root.id, position: "a0", title, ...extra }).returning().then((r) => r[0]);

    // 1. Every guest is a client, company or not.
    assert.equal(isClient(guest), true);
    assert.equal(isClient(member), false);
    const page = await mk("ZZ shared");
    const kid = await mk("ZZ kid", { parentId: page.id });
    const lvl = async (u: typeof root, p: { id: string }) => (await P.pageAccess(u, p.id))?.level ?? null;
    const share = (userId: string, level: "view" | "comment" | "edit" | "full", clientActions: ("comment" | "approve" | "forms")[] = []) =>
      db.insert(pageShares).values({ pageId: page.id, userId, level, createdBy: root.id, clientActions }).returning().then((r) => r[0]);
    assert.equal(await lvl(guest, page), null);
    // 2 + 4. The cap is Comment, and commenting follows the share's comment box, not its level.
    let s = await share(guest.id, "edit");
    assert.equal(await lvl(guest, page), "view", "edit share without the comment box reads view");
    assert.equal(await lvl(guest, kid), null, "exact shares only: no inheritance");
    await db.delete(pageShares).where(eq(pageShares.id, s.id));
    s = await share(guest.id, "edit", ["comment"]);
    assert.equal(await lvl(guest, page), "comment", "edit share with the box is capped at Comment");
    await db.delete(pageShares).where(eq(pageShares.id, s.id));
    s = await share(guest.id, "view", ["comment"]);
    assert.equal(await lvl(guest, page), "comment", "a view share with the box ticked comments");
    await db.delete(pageShares).where(eq(pageShares.id, s.id));
    s = await share(guest.id, "comment");
    assert.equal(await lvl(guest, page), "view", "a comment share without the box does not comment");
    await db.delete(pageShares).where(eq(pageShares.id, s.id));
    await assert.rejects(grantableUsers(root, [guest.id], "edit"), /at most/);
    assert.equal((await grantableUsers(root, [guest.id], "comment")).length, 1);

    // 3. Public link: client-marked threads only, view only, never a table.
    const doc = new Y.Doc();
    const threads = doc.getMap<unknown>("threads");
    const addThread = (id: string, text: string, client: boolean) => {
      const t = new Y.Map<unknown>();
      const c = new Y.Map<unknown>();
      c.set("id", `c-${id}`);
      c.set("userId", root.id);
      c.set("createdAt", Date.now());
      c.set("body", [{ type: "paragraph", content: [{ type: "text", text }] }]);
      const arr = new Y.Array<Y.Map<unknown>>();
      arr.push([c]);
      t.set("id", id);
      t.set("createdAt", Date.now());
      t.set("comments", arr);
      t.set("metadata", client ? { page: true, client: true } : { page: true });
      threads.set(id, t);
    };
    addThread("t1", "internal note", false);
    addThread("t2", "for the client", true);
    const pub = await mk("ZZ public");
    await db.insert(pageDocs).values({ pageId: pub.id, state: Y.encodeStateAsUpdate(doc) });
    const [link] = await db.insert(shareLinks).values({ token: `zzgd${tag}${"x".repeat(20)}`, pageId: pub.id, level: "edit", createdBy: root.id }).returning();
    const data = await ps.loadPublicPage(link.token);
    assert.deepEqual(data?.threads.map((t) => t.comments[0].text), ["for the client"]);
    assert.equal(data?.level, "view");
    const tbl = await mk("ZZ table", { kind: "database" });
    await mk("ZZ row", { parentId: tbl.id });
    const [tl] = await db.insert(shareLinks).values({ token: `zzgt${tag}${"y".repeat(20)}`, pageId: tbl.id, level: "view", createdBy: root.id }).returning();
    const td = await ps.loadPublicPage(tl.token);
    // Decisions log, "Public links: none on tables or rows": a table link made some other way opens nothing.
    assert.equal(td, null);

    // 5. A join request to a closed teamspace with no pages reaches the owner.
    const owner = await person("tsowner", "member");
    const closed = await db.insert(teamspaces).values({ workspaceId: ws.id, name: `ZZ closed ${tag}`, visibility: "closed", createdBy: root.id }).returning().then((r) => r[0]);
    await db.insert(teamspaceMembers).values({ teamspaceId: closed.id, userId: owner.id, role: "owner", sidebarPosition: "a0" });
    me = member;
    assert.deepEqual(await J.requestTeamspaceAccess(closed.id, "hi"), { ok: true, data: { asked: 1 } });
    me = owner;
    const inbox = (await E.listInbox()).items;
    assert.equal(inbox.length, 1);
    assert.equal(inbox[0].kind, "teamspace_request");
    assert.equal(inbox[0].pageId, "");
    me = guest;
    assert.deepEqual((await E.listInbox()).items, []);

    // 6. The teamspace flags: a teamspace owner manages settings and people.
    me = owner;
    const flags = (await P.getSidebar(owner)).teamspaces.find((t) => t.id === closed.id);
    assert.equal(flags?.canManage, true);
    assert.equal(flags?.canManageSettings, true);
    assert.equal(flags?.canManagePeople, true);
  } finally {
    await db.delete(notifications).where(eq(notifications.workspaceId, ws.id));
    await purgeAuditLog(db, [ws.id]);
    const { inArray } = await import("drizzle-orm");
    const ids = (await db.select({ id: pages.id }).from(pages).where(eq(pages.workspaceId, ws.id))).map((r) => r.id);
    if (ids.length) {
      await db.delete(shareLinks).where(inArray(shareLinks.pageId, ids));
      await db.delete(pageShares).where(inArray(pageShares.pageId, ids));
      await db.update(pages).set({ parentId: null }).where(eq(pages.workspaceId, ws.id));
      await db.delete(pages).where(eq(pages.workspaceId, ws.id));
    }
    const { teamspaceJoinRequests } = await import("./db/schema");
    const tsIds = (await db.select({ id: teamspaces.id }).from(teamspaces).where(eq(teamspaces.workspaceId, ws.id))).map((t) => t.id);
    if (tsIds.length) {
      await db.delete(teamspaceJoinRequests).where(inArray(teamspaceJoinRequests.teamspaceId, tsIds));
      await db.delete(teamspaceMembers).where(inArray(teamspaceMembers.teamspaceId, tsIds));
    }
    await db.delete(teamspaces).where(eq(teamspaces.workspaceId, ws.id));
    await db.transaction(async (tx) => {
      const { sql } = await import("drizzle-orm");
      await tx.execute(sql`select set_config('pbs.purge', 'on', true)`);
      await tx.delete(users).where(eq(users.workspaceId, ws.id));
      await tx.delete(workspaces).where(eq(workspaces.id, ws.id));
    });
  }
});
