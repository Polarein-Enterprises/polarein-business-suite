/*
 * 7.6 phase 3: listPageOwners, getPageAudienceSummary, explainAccess (AC-16, AC-22). Skipped without DATABASE_URL; run alone:
 * pnpm exec tsx --env-file=.env --test src/server/access-summary.db.test.ts. Own workspaces "ZZ audience A/B", deleted at the end.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createRequire } from "node:module";
import { eq, inArray, sql } from "drizzle-orm";
import { auditLog, clientCompanies, pageShares, pages, shareLinks, teamMembers, teams, teamspaceMembers, teamspaces, users, workspaces } from "./db/schema";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;
const req = createRequire(`${process.cwd()}/src/server/x.ts`);
const stub = (id: string, exports: object) => {
  const f = id.startsWith(".") ? `${process.cwd()}/src/server/${id.slice(2)}.ts` : req.resolve(id);
  req.cache[f] = { id: f, filename: f, loaded: true, exports } as never;
};
const load = <T,>(m: string) => req(`${process.cwd()}/src/server/${m}.ts`) as T;
stub("server-only", {});
stub("next/cache", { revalidatePath: () => {}, revalidateTag: () => {}, updateTag: () => {}, unstable_cache: <T,>(fn: T) => fn });
stub("./session", { getCurrentUser: async () => null, getSignedInUser: async () => null });

test("audience summary, page owners and why-can-they-see", { skip, timeout: 120_000 }, async () => {
  const { db } = load<typeof import("./db/index")>("db/index");
  const S = load<typeof import("./access-summary")>("access-summary");
  const [A] = await db.insert(workspaces).values({ name: "ZZ audience A" }).returning();
  const [B] = await db.insert(workspaces).values({ name: "ZZ audience B" }).returning();
  try {
    const tag = Date.now();
    const person = (ws: string, name: string, role: "owner" | "admin" | "member" | "guest" = "member", extra: Partial<typeof users.$inferInsert> = {}) =>
      db.insert(users).values({ workspaceId: ws, email: `${name}-${tag}@example.com`, name, role, ...extra }).returning().then((r) => r[0]);
    const root = await person(A.id, "root", "owner");
    const [ts] = await db.insert(teamspaces).values({ workspaceId: A.id, name: `ZZ home ${tag}`, visibility: "open", createdBy: root.id }).returning();
    const member = await person(A.id, "member");
    const full = await person(A.id, "fullholder");
    const admin = await person(A.id, "admin", "admin");
    const outsider = await person(B.id, "outsider");
    const left = await person(A.id, "left", "member", { active: false });
    const ended = await person(A.id, "ended", "guest");
    for (const u of [root, member, full]) await db.insert(teamspaceMembers).values({ teamspaceId: ts.id, userId: u.id, role: u === root ? "owner" : "member", sidebarPosition: "a0" });
    const [co] = await db.insert(clientCompanies).values({ workspaceId: A.id, name: "Vareeka Jewels", createdBy: root.id }).returning();
    const c1 = await person(A.id, "client1", "guest", { clientCompanyId: co.id });
    const c2 = await person(A.id, "client2", "guest", { clientCompanyId: co.id });
    const mk = (v: Partial<typeof pages.$inferInsert>) => db.insert(pages).values({ workspaceId: A.id, ownerId: null, createdBy: root.id, position: "a0", title: "ZZ", teamspaceId: ts.id, ...v }).returning().then((r) => r[0]);
    const page = await mk({ title: "audience page", pageOwnerId: member.id });
    const quiet = await mk({ title: "quiet" });
    const parent = await mk({ title: "secret parent" });
    const kid = await mk({ parentId: parent.id, title: "kid" });
    const share = (pageId: string, extra: Partial<typeof pageShares.$inferInsert>) => db.insert(pageShares).values({ pageId, level: "view", createdBy: root.id, ...extra });

    // Nothing outside: no line data.
    assert.deepEqual(await S.getPageAudienceSummary(member, quiet.id), { clients: [], groups: 0, publicLink: false });

    // Two clients of one company (one direct, one through a clients team), a members team, a public link.
    const [ct] = await db.insert(teams).values({ workspaceId: A.id, name: "ZZ clients", kind: "clients" }).returning();
    const [mt] = await db.insert(teams).values({ workspaceId: A.id, name: "ZZ members" }).returning();
    await db.insert(teamMembers).values({ teamId: ct.id, userId: c2.id });
    await share(page.id, { userId: c1.id, level: "comment" });
    await share(page.id, { teamId: ct.id });
    await share(page.id, { teamId: mt.id });
    await db.update(users).set({ clientCompanyId: co.id }).where(eq(users.id, ended.id));
    await share(page.id, { userId: ended.id, expiresAt: new Date(Date.now() - 1000) }); // ended: not counted
    await db.insert(shareLinks).values({ token: `zz${tag}`, pageId: page.id, level: "view", createdBy: root.id });
    const sum = await S.getPageAudienceSummary(member, page.id);
    assert.deepEqual(sum, { clients: [{ company: "Vareeka Jewels", count: 2 }], groups: 1, publicLink: true });
    // No emails and no person names anywhere in it.
    const text = JSON.stringify(sum);
    for (const u of [c1, c2, member, root]) assert.ok(!text.includes(u.email) && !text.includes(u.name));
    // Clients get nothing, not even for a page shared with them.
    assert.equal(await S.getPageAudienceSummary(c1, page.id), null);
    // A person who can't open the page, and one from another organisation, are refused the same way.
    const refusal = "This page doesn't exist or you can't open it.";
    await assert.rejects(() => S.getPageAudienceSummary(outsider, page.id), { message: refusal });
    await assert.rejects(() => S.getPageAudienceSummary(member, "00000000-0000-4000-8000-000000000000"), { message: refusal });
    await assert.rejects(() => S.listPageOwners(outsider, page.id), { message: refusal });

    // Owners: the linker first, then the page owner, then Full holders, then teamspace owners; inactive people skipped; at most five.
    await share(page.id, { userId: full.id, level: "full" });
    await share(page.id, { userId: left.id, level: "full" });
    const names = (r: { name: string }[]) => r.map((x) => x.name);
    assert.deepEqual(names(await S.listPageOwners(member, page.id)), ["member", "fullholder", "root"]);
    assert.deepEqual(names(await S.listPageOwners(member, page.id, { first: full.id })), ["fullholder", "member", "root"]);
    assert.deepEqual(names(await S.listPageOwners(member, page.id, { first: c1.id })), ["member", "fullholder", "root"]); // a client never qualifies
    for (const o of await S.listPageOwners(member, page.id)) assert.deepEqual(Object.keys(o).sort(), ["id", "name"]);

    // Why: owner, teamspace, direct, inherited (parent named only if the asker can open it), no access.
    assert.match(await S.explainAccess(full, page.id, member.id), /owns this page/);
    assert.match(await S.explainAccess(full, page.id, full.id), /shared directly with fullholder: fullholder has Full access/);
    assert.match(await S.explainAccess(root, quiet.id, member.id), /is in ZZ home .*, so member has Can edit/);
    assert.match(await S.explainAccess(full, page.id, outsider.id).catch((e) => e.message), /doesn't exist/); // another organisation: not found
    await share(parent.id, { userId: c1.id });
    await db.update(pages).set({ accessRestricted: false }).where(eq(pages.id, kid.id));
    await db.update(users).set({ role: "member", clientCompanyId: null }).where(eq(users.id, c1.id)); // a member now, to test inheritance
    await db.update(pages).set({ teamspaceId: null, ownerId: root.id }).where(eq(pages.id, parent.id)); // parent in My pages: only its owner opens it
    await db.update(pages).set({ teamspaceId: null, ownerId: root.id }).where(eq(pages.id, kid.id));
    await share(kid.id, { userId: full.id, level: "full" });
    const viaParent = await S.explainAccess(full, kid.id, c1.id);
    assert.match(viaParent, /parent page you can't open/);
    assert.ok(!viaParent.includes("secret parent"));
    await share(parent.id, { userId: full.id, level: "full" });
    assert.match(await S.explainAccess(full, kid.id, c1.id), /parent page "secret parent" is shared directly with client1/);
    assert.match(await S.explainAccess(root, quiet.id, left.id), /can't open this page/);
    // Only Full access or an organisation admin may ask; a plain editor and a client are refused.
    await assert.rejects(() => S.explainAccess(member, quiet.id, full.id), { message: /Only people with Full access/ });
    await assert.rejects(() => S.explainAccess(admin, quiet.id, member.id), { message: refusal }); // an admin who can't open the page is told nothing
    await assert.rejects(() => S.explainAccess(c2, page.id, full.id), { message: refusal });
  } finally {
    const ws = [A.id, B.id];
    const ids = (await db.select({ id: pages.id }).from(pages).where(inArray(pages.workspaceId, ws))).map((r) => r.id);
    const teamIds = (await db.select({ id: teams.id }).from(teams).where(inArray(teams.workspaceId, ws))).map((r) => r.id);
    const tsIds = (await db.select({ id: teamspaces.id }).from(teamspaces).where(inArray(teamspaces.workspaceId, ws))).map((r) => r.id);
    if (ids.length) {
      await db.update(pages).set({ parentId: null }).where(inArray(pages.workspaceId, ws));
      await db.delete(shareLinks).where(inArray(shareLinks.pageId, ids));
      await db.delete(pageShares).where(inArray(pageShares.pageId, ids));
      await db.delete(pages).where(inArray(pages.workspaceId, ws));
    }
    if (teamIds.length) await db.delete(teamMembers).where(inArray(teamMembers.teamId, teamIds));
    if (teamIds.length) await db.delete(teams).where(inArray(teams.id, teamIds));
    if (tsIds.length) await db.delete(teamspaceMembers).where(inArray(teamspaceMembers.teamspaceId, tsIds));
    await db.delete(teamspaces).where(inArray(teamspaces.workspaceId, ws));
    await db.delete(clientCompanies).where(inArray(clientCompanies.workspaceId, ws));
    await db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('pbs.purge', 'on', true)`);
      await tx.delete(auditLog).where(inArray(auditLog.workspaceId, ws));
      await tx.delete(users).where(inArray(users.workspaceId, ws));
      await tx.delete(workspaces).where(inArray(workspaces.id, ws));
    });
  }
});
