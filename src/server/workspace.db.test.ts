/*
 * Workspace home lists (recentlyVisited, getWorkspaceHome's recent pages and favourites) show only pages the person can
 * open, against Postgres (skipped without DATABASE_URL; pnpm tsx --env-file=.env --test src/server/workspace.db.test.ts).
 * The queries read outside any transaction, so this commits its rows in its own workspace and deletes it at the end.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createRequire } from "node:module";
import { eq, inArray } from "drizzle-orm";
import { favorites, pagePersonStats, pageShares, pages, teamspaceMembers, teamspaces, users, workspaces } from "./db/schema";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());

const skip = !process.env.DATABASE_URL;
// server-only throws outside Next's server build; stub it for this file.
const req = createRequire(import.meta.url);
const so = req.resolve("server-only");
req.cache[so] = { id: so, filename: so, loaded: true, exports: {} } as never;

test("against the database: home lists hide restricted, other-teamspace, trashed and unshared pages; guests see their teamspace only", { skip }, async () => {
  const { db } = await import("./db");
  const { getWorkspaceHome, recentlyVisited } = await import("./workspace");
  const [ws] = await db.insert(workspaces).values({ name: "ZZ home" }).returning();
  try {
    const tag = Date.now();
    const person = (name: string, role: "owner" | "member" | "guest") => db.insert(users).values({ workspaceId: ws.id, email: `${name}-${tag}@example.com`, name, role }).returning().then((r) => r[0]);
    const [boss, me, guest] = [await person("boss", "owner"), await person("me", "member"), await person("guest", "guest")];
    const ts = (name: string) => db.insert(teamspaces).values({ workspaceId: ws.id, name, visibility: "closed", createdBy: boss.id }).returning().then((r) => r[0]);
    const [mine, theirs] = [await ts("Mine"), await ts("Theirs")];
    await db.insert(teamspaceMembers).values([
      { teamspaceId: mine.id, userId: boss.id, role: "owner", sidebarPosition: "a0" },
      { teamspaceId: mine.id, userId: me.id, role: "member", sidebarPosition: "a0" },
      { teamspaceId: theirs.id, userId: boss.id, role: "owner", sidebarPosition: "a1" },
      { teamspaceId: mine.id, userId: guest.id, role: "member", sidebarPosition: "a0" },
    ]);
    const base = { workspaceId: ws.id, ownerId: boss.id, createdBy: boss.id, position: "a0", lastEditedAt: new Date(), lastEditedBy: boss.id };
    const page = (title: string, extra: Partial<typeof pages.$inferInsert> = {}) => db.insert(pages).values({ ...base, teamspaceId: mine.id, title, ...extra }).returning().then((r) => r[0]);
    const open = await page("open");
    const restricted = await page("restricted", { accessRestricted: true });
    const underRestricted = await page("child of restricted", { parentId: restricted.id });
    const shared = await page("restricted but shared", { accessRestricted: true });
    const trashed = await page("trashed", { deletedAt: new Date() });
    const elsewhere = await page("other teamspace", { teamspaceId: theirs.id });
    await db.insert(pageShares).values({ pageId: shared.id, userId: me.id, level: "view", createdBy: boss.id });
    const all = [open, restricted, underRestricted, shared, trashed, elsewhere];
    const visit = (u: { id: string }, p: { id: string }, minutesAgo: number) =>
      db.insert(pagePersonStats).values({ pageId: p.id, userId: u.id, views: 1, lastViewedAt: new Date(Date.now() - minutesAgo * 60_000) });
    for (const [i, p] of all.entries()) await visit(me, p, i);
    await visit(guest, open, 0);
    await visit(guest, restricted, 1);
    await db.insert(favorites).values(all.map((p, i) => ({ userId: me.id, pageId: p.id, position: `a${i}` })));

    const titles = (rows: { title: string }[]) => rows.map((r) => r.title).sort();
    const expected = ["open", "restricted but shared"];
    assert.deepEqual(titles(await recentlyVisited(me)), expected);
    const home = await getWorkspaceHome(me);
    assert.deepEqual(titles(home.recent), expected);
    assert.deepEqual(titles(home.favorites), expected);
    // Newest visit first, and the limit counts only what is shown.
    assert.equal((await recentlyVisited(me, 1)).length, 1);
    assert.equal((await recentlyVisited(me))[0].title, "open");
    // A guest in the one teamspace: the open page, not the restricted one.
    assert.deepEqual(titles(await recentlyVisited(guest)), []); // Aman 22 Dec: guest = client, a teamspace gives a guest nothing
  } finally {
    const ids = (await db.select({ id: pages.id }).from(pages).where(eq(pages.workspaceId, ws.id))).map((r) => r.id);
    if (ids.length) {
      await db.delete(favorites).where(inArray(favorites.pageId, ids));
      await db.delete(pageShares).where(inArray(pageShares.pageId, ids));
      await db.delete(pagePersonStats).where(inArray(pagePersonStats.pageId, ids));
      await db.update(pages).set({ parentId: null }).where(eq(pages.workspaceId, ws.id));
      await db.delete(pages).where(eq(pages.workspaceId, ws.id));
    }
    await db.delete(teamspaceMembers).where(inArray(teamspaceMembers.teamspaceId, (await db.select({ id: teamspaces.id }).from(teamspaces).where(eq(teamspaces.workspaceId, ws.id))).map((r) => r.id)));
    await db.delete(teamspaces).where(eq(teamspaces.workspaceId, ws.id));
    await db.delete(users).where(eq(users.workspaceId, ws.id));
    await db.delete(workspaces).where(eq(workspaces.id, ws.id));
  }
});
