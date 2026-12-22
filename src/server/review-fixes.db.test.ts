/*
 * 7.6 security review fixes against Postgres (skipped without DATABASE_URL; run alone:
 * pnpm exec tsx --env-file=.env --test src/server/review-fixes.db.test.ts). Own workspace "ZZ review fixes", deleted at the end.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createRequire } from "node:module";
import { and, eq } from "drizzle-orm";
import { hasUnsafeLink } from "../lib/safe-url";
import { purgeAuditLog } from "./test-support/purge-audit";
import { clientCompanies, databaseViews, notifications, orgRoles, pageShares, pages, teamMembers, teams, teamspaceMembers, teamspaces, users, workspaces } from "./db/schema";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());

const skip = !process.env.DATABASE_URL;
const req = createRequire(`${process.cwd()}/src/server/x.ts`);
const stub = (id: string, exports: object) => {
  const f = id.startsWith(".") ? `${process.cwd()}/src/server/${id.slice(2)}.ts` : req.resolve(id);
  req.cache[f] = { id: f, filename: f, loaded: true, exports } as never;
};
const load = <T,>(m: string) => req(`${process.cwd()}/src/server/${m}.ts`) as T;
let me: typeof users.$inferSelect;
stub("server-only", {});
stub("next/cache", { revalidatePath: () => {}, revalidateTag: () => {}, unstable_cache: (f: unknown) => f, cache: (f: unknown) => f });
stub("./session", { getCurrentUser: async () => me, getSignedInUser: async () => me });

test("comment links: any href that fails safeHref is refused", () => {
  assert.equal(hasUnsafeLink([{ type: "link", href: "javascript:alert(1)", content: [{ type: "text", text: "x" }] }]), true);
  assert.equal(hasUnsafeLink([{ type: "paragraph", content: [{ type: "link", href: " JaVa\nscript:1", content: [] }] }]), true);
  assert.equal(hasUnsafeLink([{ type: "link", href: "https://example.com/a", content: [] }, { type: "text", text: "hi" }]), false);
});

test("security review fixes", { skip, timeout: 120_000 }, async () => {
  const { db } = load<typeof import("./db/index")>("db/index");
  const { manageTeamspaceError } = load<typeof import("./teamspace-access")>("teamspace-access");
  const { addTeamspaceMember } = load<typeof import("./actions")>("actions");
  const { saveTeam, setMemberRole } = load<typeof import("./org-actions")>("org-actions");
  const { searchObjects } = load<typeof import("./object-links")>("object-links");
  const { getPersonProfile } = load<typeof import("./pages")>("pages");
  const { listAllTemplates, previewTemplate } = load<typeof import("./templates")>("templates");
  const { shareViewWithClient } = load<typeof import("./client-views")>("client-views");
  const { deleteClientCompany } = load<typeof import("./client-company-actions")>("client-company-actions");
  const { listNotifications } = load<typeof import("./editor-actions")>("editor-actions");
  const { clientPeople } = load<typeof import("./client-shell")>("client-shell");
  const { recheck } = await import("../../server/access-recheck");
  const { GET: exportPage } = req(`${process.cwd()}/src/app/api/pages/[id]/export/route.ts`) as typeof import("@/app/api/pages/[id]/export/route");
  const { sql } = globalThis as unknown as { sql: Parameters<typeof recheck>[0] };

  const [ws] = await db.insert(workspaces).values({ name: "ZZ review fixes" }).returning();
  const tag = Date.now();
  const person = (name: string, role: "owner" | "admin" | "member" | "guest" = "member", extra: object = {}) =>
    db.insert(users).values({ workspaceId: ws.id, email: `${name}-${tag}@example.com`, name, role, ...extra }).returning().then((r) => r[0]);
  try {
    const admin = await person("admin", "admin");
    const cust = await person("cust");
    const plain = await person("plain");
    const guest = await person("guest", "guest");
    const [company] = await db.insert(clientCompanies).values({ workspaceId: ws.id, name: "ZZ Co" }).returning();
    const client = await person("client", "guest", { clientCompanyId: company.id });
    const [role] = await db.insert(orgRoles).values({ workspaceId: ws.id, name: "Ops", capabilities: ["manage_teams", "manage_teamspace_settings"] }).returning();
    await db.update(users).set({ customRoleId: role.id }).where(eq(users.id, cust.id));
    cust.customRoleId = role.id;
    const [ts] = await db.insert(teamspaces).values({ workspaceId: ws.id, name: "ZZ private", visibility: "private", createdBy: admin.id }).returning();
    await db.insert(teamspaceMembers).values({ teamspaceId: ts.id, userId: admin.id, role: "owner", sidebarPosition: "a0" });

    // 1. A custom role changes settings, never people.
    assert.equal(await manageTeamspaceError(cust, ts.id), null, "settings are allowed");
    assert.ok(await manageTeamspaceError(cust, ts.id, undefined, true), "people are refused");
    assert.equal(await manageTeamspaceError(admin, ts.id, undefined, true), null);
    me = cust;
    assert.equal((await addTeamspaceMember(ts.id, cust.id)).ok, false);
    assert.equal((await db.select().from(teamspaceMembers).where(eq(teamspaceMembers.userId, cust.id))).length, 0, "cust did not join");
    // ...and manage_teams can't put the holder into a team that carries page access.
    const [team] = await db.insert(teams).values({ workspaceId: ws.id, name: "ZZ Team" }).returning();
    const [plainTeam] = await db.insert(teams).values({ workspaceId: ws.id, name: "ZZ Plain Team" }).returning();
    const [page] = await db.insert(pages).values({ workspaceId: ws.id, ownerId: null, teamspaceId: ts.id, createdBy: admin.id, position: "a0", title: "ZZ secret" }).returning();
    await db.insert(pageShares).values({ pageId: page.id, teamId: team.id, level: "edit", createdBy: admin.id } as never);
    assert.equal((await saveTeam({ id: team.id, name: "ZZ Team", memberIds: [cust.id] })).ok, false);
    assert.equal((await db.select().from(teamMembers).where(eq(teamMembers.teamId, team.id))).length, 0);
    assert.equal((await saveTeam({ id: team.id, name: "ZZ Team renamed", memberIds: [] })).ok, true, "a rename with the same members is fine");
    assert.equal((await saveTeam({ id: plainTeam.id, name: "ZZ Plain Team", memberIds: [cust.id] })).ok, true, "a team with no shares stays open to manage_teams");
    me = admin;
    assert.equal((await saveTeam({ id: team.id, name: "ZZ Team renamed", memberIds: [plain.id] })).ok, true, "an admin may");

    // 2. Emails: guests get names only; clients never see people or teamspaces.
    me = plain;
    assert.ok((await searchObjects(plain, ["person"], "plain")).items.some((i) => i.hint?.includes("@")));
    assert.ok((await searchObjects(guest, ["person"], "plain")).items.every((i) => !i.hint));
    assert.equal((await searchObjects(guest, ["person"], `plain-${tag}`)).items.length, 0, "a guest can't find a person by email");
    assert.deepEqual((await searchObjects(client, ["person", "teamspace"], "")).items, []);

    // 7. Profiles: a guest or client gets a name only.
    await db.update(users).set({ jobTitle: "Secret job" }).where(eq(users.id, plain.id));
    const prof = await getPersonProfile(client, plain.id);
    assert.equal(prof?.person.name, "plain");
    assert.equal(prof?.person.jobTitle, null);
    assert.equal(prof?.person.email, null);
    assert.deepEqual([prof?.teamspaces, prof?.recent], [[], []]);
    assert.equal((await getPersonProfile(plain, plain.id))?.person.jobTitle, "Secret job");

    // 4. Templates: none for a client.
    me = client;
    assert.deepEqual(await listAllTemplates(), []);
    assert.equal(await previewTemplate("page", crypto.randomUUID()), null);

    // 5. View sharing follows the clients policy.
    await db.update(workspaces).set({ settings: { "org.security": { membersShareWithClients: false } } }).where(eq(workspaces.id, ws.id));
    const [table] = await db.insert(pages).values({ workspaceId: ws.id, ownerId: null, teamspaceId: ts.id, createdBy: admin.id, position: "a2", title: "ZZ table", kind: "database" }).returning();
    const [view] = await db.insert(databaseViews).values({ databasePageId: table.id, name: "V", spec: {}, position: "a0", createdBy: admin.id }).returning();
    await db.insert(pageShares).values({ pageId: table.id, userId: plain.id, level: "full", createdBy: admin.id } as never);
    await assert.rejects(shareViewWithClient(plain, view.id, { userId: client.id }, {} as never), /share with guests/);
    await db.update(workspaces).set({ settings: {} }).where(eq(workspaces.id, ws.id));

    // 3. A client can't export a page.
    me = client;
    const res = await exportPage(new Request("http://x/api/pages/x/export"), { params: Promise.resolve({ id: page.id }) });
    assert.equal(res.status, 403);

    // 6. A new guest leaves every members team, with an audit line.
    me = admin;
    await db.insert(teamMembers).values([{ teamId: team.id, userId: cust.id }]).onConflictDoNothing();
    assert.equal((await setMemberRole(cust.id, "guest")).ok, true);
    assert.equal((await db.select().from(teamMembers).where(eq(teamMembers.userId, cust.id))).length, 0);

    // 9. Inbox: a client keeps only items whose page they can still open.
    const [shared] = await db.insert(pages).values({ workspaceId: ws.id, ownerId: null, teamspaceId: ts.id, createdBy: admin.id, position: "a1", title: "ZZ shared" }).returning();
    await db.insert(pageShares).values({ pageId: shared.id, userId: client.id, level: "view", createdBy: admin.id } as never);
    await db.insert(notifications).values([page, shared].map((p) => ({ workspaceId: ws.id, userId: client.id, pageId: p.id, kind: "mention" as const, sourceId: p.id })));
    me = client;
    assert.deepEqual((await listNotifications()).map((n) => n.pageId), [shared.id]);

    // 12. A client's people list: themselves and whoever shared with them, not the staff.
    const names = (await clientPeople(client)).map((p) => p.name).sort();
    assert.deepEqual(names, ["admin", "client"]);

    // 11. A company that has only removed clients can't be deleted.
    me = admin;
    await db.update(users).set({ active: false, removedAt: new Date() }).where(eq(users.id, client.id));
    assert.equal((await deleteClientCompany(company.id)).ok, false);
    assert.equal((await db.select().from(clientCompanies).where(eq(clientCompanies.id, company.id))).length, 1);

    // 14. A member document socket closes once its person is a client.
    const [m2] = [await person("later")];
    await db.insert(pageShares).values({ pageId: page.id, userId: m2.id, level: "edit", createdBy: admin.id } as never);
    const conn = { userId: m2.id, pageId: page.id, claim: "edit" as const };
    assert.equal((await recheck(sql, [conn])).get(conn), "keep");
    await db.update(users).set({ role: "guest", clientCompanyId: company.id }).where(eq(users.id, m2.id));
    assert.equal((await recheck(sql, [conn])).get(conn), "close");
  } finally {
    await db.delete(notifications).where(eq(notifications.workspaceId, ws.id));
    for (const p of await db.select({ id: pages.id }).from(pages).where(eq(pages.workspaceId, ws.id))) await db.delete(pageShares).where(eq(pageShares.pageId, p.id));
    await db.delete(pages).where(eq(pages.workspaceId, ws.id));
    for (const t of await db.select({ id: teams.id }).from(teams).where(eq(teams.workspaceId, ws.id))) await db.delete(teamMembers).where(eq(teamMembers.teamId, t.id));
    await db.delete(teams).where(eq(teams.workspaceId, ws.id));
    for (const t of await db.select({ id: teamspaces.id }).from(teamspaces).where(eq(teamspaces.workspaceId, ws.id))) await db.delete(teamspaceMembers).where(eq(teamspaceMembers.teamspaceId, t.id));
    await db.delete(teamspaces).where(eq(teamspaces.workspaceId, ws.id));
    await purgeAuditLog(db, [ws.id]);
    await db.update(users).set({ customRoleId: null, clientCompanyId: null }).where(eq(users.workspaceId, ws.id));
    await db.delete(clientCompanies).where(eq(clientCompanies.workspaceId, ws.id));
    await db.delete(orgRoles).where(eq(orgRoles.workspaceId, ws.id));
    await db.delete(users).where(eq(users.workspaceId, ws.id));
    await db.delete(workspaces).where(eq(workspaces.id, ws.id));
  }
});
