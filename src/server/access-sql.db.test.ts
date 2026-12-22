/*
 * Close-out: the one SQL access rule (src/server/access-sql.ts, used by collab and the 7.7 delivery code) must give the same answer as
 * pageAccess (src/server/pages.ts) for every person and page in a matrix: member, viewer, outsider in the organisation, team share,
 * teamspace share, workspace-wide share, expired share, restricted page and child, table row, teamspace member-level cap, link
 * redemption, trashed page, guest (client) and another organisation. A guest's level there is "view" or nothing, so guests are
 * compared as "can open". Run alone: pnpm exec tsx --env-file=.env --test src/server/access-sql.db.test.ts
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { inArray } from "drizzle-orm";
import { pageShares, pages, shareLinkRedemptions, shareLinks, teamMembers, teams, teamspaceMembers, teamspaces, users, workspaces } from "./db/schema";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;
const req = createRequire(`${process.cwd()}/src/server/x.ts`);
const stub = (id: string, exports: object) => {
  const f = id.startsWith(".") ? `${process.cwd()}/src/server/${id.slice(2)}.ts` : req.resolve(id);
  req.cache[f] = { id: f, filename: f, loaded: true, exports } as never;
};
stub("server-only", {});
stub("next/cache", { revalidatePath: () => {}, revalidateTag: () => {}, updateTag: () => {}, unstable_cache: <T,>(fn: T) => fn });
stub("./session", { getCurrentUser: async () => null, getSignedInUser: async () => null });

test("access-sql agrees with pageAccess across the matrix", { skip, timeout: 120_000 }, async () => {
  const { db } = req(`${process.cwd()}/src/server/db/index.ts`) as typeof import("./db");
  const { pageAccess } = req(`${process.cwd()}/src/server/pages.ts`) as typeof import("./pages");
  const { accessNow, canOpenLivePage } = await import("./access-sql");
  const sql = db.$client as never as Parameters<typeof accessNow>[0];
  const tag = Date.now();
  const [A] = await db.insert(workspaces).values({ name: "ZZ access-sql A" }).returning();
  const [B] = await db.insert(workspaces).values({ name: "ZZ access-sql B" }).returning();
  const wsIds = [A.id, B.id];
  try {
    const person = (ws: string, name: string, role: "owner" | "member" | "guest" = "member") =>
      db.insert(users).values({ workspaceId: ws, email: `${name}-${tag}@example.com`, name, role }).returning().then((r) => r[0]);
    const root = await person(A.id, "root", "owner");
    const who = {
      owner: root,
      editor: await person(A.id, "editor"),
      viewer: await person(A.id, "viewer"),
      capped: await person(A.id, "capped"),
      outsider: await person(A.id, "outsider"),
      teamed: await person(A.id, "teamed"),
      spaced: await person(A.id, "spaced"),
      linked: await person(A.id, "linked"),
      guest: await person(A.id, "guest", "guest"),
      other: await person(B.id, "other"),
    };
    const tsMk = (name: string, memberLevel: "view" | null = null) => db.insert(teamspaces).values({ workspaceId: A.id, name: `ZZ ${name} ${tag}`, visibility: "private", createdBy: root.id, memberLevel }).returning().then((r) => r[0]);
    const home = await tsMk("home"), capSpace = await tsMk("cap", "view"), elsewhere = await tsMk("elsewhere");
    const join = (t: string, u: string, role: "owner" | "member" | "viewer") => db.insert(teamspaceMembers).values({ teamspaceId: t, userId: u, role, sidebarPosition: "a0" });
    await join(home.id, root.id, "owner"); await join(home.id, who.editor.id, "member"); await join(home.id, who.viewer.id, "viewer");
    await join(capSpace.id, root.id, "owner"); await join(capSpace.id, who.capped.id, "member");
    await join(elsewhere.id, who.spaced.id, "member");
    const [team] = await db.insert(teams).values({ workspaceId: A.id, name: `ZZ team ${tag}` }).returning();
    await db.insert(teamMembers).values({ teamId: team.id, userId: who.teamed.id });

    const mk = (v: Partial<typeof pages.$inferInsert> = {}) => db.insert(pages).values({ workspaceId: A.id, teamspaceId: home.id, ownerId: null, createdBy: root.id, position: "a0", title: "ZZ page", ...v }).returning().then((r) => r[0]);
    const plain = await mk();
    const locked = await mk({ accessRestricted: true });
    const child = await mk({ parentId: locked.id });
    const table = await mk({ kind: "database" });
    const row = await mk({ parentId: table.id });
    const capped = await mk({ teamspaceId: capSpace.id });
    const trashed = await mk({ deletedAt: new Date() });
    const teamPage = await mk();
    const spacePage = await mk();
    const wsPage = await mk();
    const expiredPage = await mk();
    const linkPage = await mk();
    const sharedToGuest = await mk();
    const mine = await mk({ teamspaceId: null, ownerId: who.editor.id });

    const share = (v: Partial<typeof pageShares.$inferInsert> & { pageId: string }) => db.insert(pageShares).values({ createdBy: root.id, level: "view", ...v });
    await share({ pageId: teamPage.id, teamId: team.id, level: "edit" });
    await share({ pageId: spacePage.id, teamspaceId: elsewhere.id, level: "comment" });
    await share({ pageId: wsPage.id, workspaceWide: true, level: "view" });
    await share({ pageId: expiredPage.id, userId: who.outsider.id, expiresAt: new Date(Date.now() - 60_000) });
    await share({ pageId: plain.id, userId: who.outsider.id, level: "comment" });
    await share({ pageId: locked.id, userId: who.viewer.id, level: "view" });
    await share({ pageId: sharedToGuest.id, userId: who.guest.id, level: "view" });
    const [link] = await db.insert(shareLinks).values({ token: `zz-${tag}`, pageId: linkPage.id, level: "edit", createdBy: root.id }).returning();
    await db.insert(shareLinkRedemptions).values({ linkId: link.id, userId: who.linked.id });

    const pagesAll = { plain, locked, child, table, row, capped, trashed, teamPage, spacePage, wsPage, expiredPage, linkPage, sharedToGuest, mine };
    const seen = new Set<string>();
    for (const [pn, p] of Object.entries(pagesAll))
      for (const [un, u] of Object.entries(who)) {
        const want = (await pageAccess(u as never, p.id))?.level ?? null;
        const got = await accessNow(sql, u.id, p.id);
        const what = `${un} on ${pn}`;
        if (u.role === "guest") assert.equal(got.level !== null, want !== null, what);
        else assert.equal(got.level, want, what);
        assert.equal(await canOpenLivePage(sql, u.id, p.id), want !== null && !p.deletedAt, `${what} (live)`);
        if (want) seen.add(want);
      }
    assert.ok(["full", "edit", "comment", "view"].every((l) => seen.has(l)), `matrix reached every level: ${[...seen]}`);

    // a removed person, and a page that doesn't exist
    await db.update(users).set({ active: false }).where(inArray(users.id, [who.editor.id]));
    assert.deepEqual(await accessNow(sql, who.editor.id, plain.id), { personOk: false, pageKnown: false, trashed: false, level: null });
    assert.equal((await accessNow(sql, who.viewer.id, "00000000-0000-4000-8000-000000000000")).pageKnown, false);
  } finally {
    const ids = (await db.select({ id: pages.id }).from(pages).where(inArray(pages.workspaceId, wsIds))).map((r) => r.id);
    if (ids.length) {
      await db.update(pages).set({ parentId: null }).where(inArray(pages.workspaceId, wsIds));
      await db.delete(pageShares).where(inArray(pageShares.pageId, ids));
      await db.delete(shareLinks).where(inArray(shareLinks.pageId, ids));
      await db.delete(pages).where(inArray(pages.workspaceId, wsIds));
    }
    await db.delete(teamMembers).where(inArray(teamMembers.teamId, (await db.select({ id: teams.id }).from(teams).where(inArray(teams.workspaceId, wsIds))).map((t) => t.id)));
    await db.delete(teams).where(inArray(teams.workspaceId, wsIds));
    const tsIds = (await db.select({ id: teamspaces.id }).from(teamspaces).where(inArray(teamspaces.workspaceId, wsIds))).map((t) => t.id);
    if (tsIds.length) await db.delete(teamspaceMembers).where(inArray(teamspaceMembers.teamspaceId, tsIds));
    await db.delete(teamspaces).where(inArray(teamspaces.workspaceId, wsIds));
    await db.delete(users).where(inArray(users.workspaceId, wsIds));
    await db.delete(workspaces).where(inArray(workspaces.id, wsIds));
  }
});
