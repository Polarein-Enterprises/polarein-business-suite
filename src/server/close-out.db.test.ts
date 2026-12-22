/*
 * 7.6 close-out fixes against Postgres (skipped without DATABASE_URL; run alone:
 * pnpm exec tsx --env-file=.env --test src/server/close-out.db.test.ts). Own workspace "ZZ close-out", deleted at the end.
 *  1. a member saving a shared view keeps the rules on columns hidden from them;
 *  2. a client read ignores view sorts on columns the client can't see;
 *  3. a guest can't be newly added to a members team (people already in it stay);
 *  4. the UI flags follow the capabilities: built-in roles as before, a custom role adds.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createRequire } from "node:module";
import { eq, inArray, sql } from "drizzle-orm";
import { auditLog, clientCompanies, databaseProps, databaseViews, orgRoles, pages, teamMembers, teams, teamspaceMembers, teamspaces, users, workspaces } from "./db/schema";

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
stub("next/cache", { revalidatePath: () => {}, revalidateTag: () => {}, updateTag: () => {}, unstable_cache: <T,>(fn: T) => fn });
stub("./session", { getCurrentUser: async () => me, getSignedInUser: async () => me });

test("close-out: hidden rules survive a save, client sorts, guest in a members team, UI flags", { skip, timeout: 120_000 }, async () => {
  const { db } = load<typeof import("./db/index")>("db/index");
  const { updateView } = load<typeof import("./view-actions")>("view-actions");
  const { readViewSpec } = load<typeof import("../lib/views/spec")>("../lib/views/spec");
  const V = load<typeof import("./client-views")>("client-views");
  const { saveTeam } = load<typeof import("./org-actions")>("org-actions");
  const { getOrgPeople, inviteInto } = load<typeof import("./org")>("org");
  const { getSidebar, getTeamspaceOverview } = load<typeof import("./pages")>("pages");
  const { getProps } = load<typeof import("./databases")>("databases");
  const [ws] = await db.insert(workspaces).values({ name: "ZZ close-out" }).returning();
  try {
    const tag = Date.now();
    const person = (name: string, role: "owner" | "admin" | "member" | "guest", extra: Partial<typeof users.$inferInsert> = {}) =>
      db.insert(users).values({ workspaceId: ws.id, email: `${name}-${tag}@example.com`, name, role, ...extra }).returning().then((r) => r[0]);
    const owner = await person("owner", "owner");
    const admin = await person("admin", "admin");
    const member = await person("member", "member");
    const [ts] = await db.insert(teamspaces).values({ workspaceId: ws.id, name: `ZZ co ${tag}`, visibility: "open", createdBy: owner.id }).returning();
    await db.insert(teamspaceMembers).values([owner, admin, member].map((u) => ({ teamspaceId: ts.id, userId: u.id, role: u === owner ? ("owner" as const) : ("member" as const), sidebarPosition: "a0" })));
    const mk = (v: Partial<typeof pages.$inferInsert>) => db.insert(pages).values({ workspaceId: ws.id, ownerId: null, createdBy: owner.id, position: "a0", title: "ZZ", teamspaceId: ts.id, ...v }).returning().then((r) => r[0]);
    const table = await mk({ kind: "database", title: "ZZ T" });
    let n = 0;
    const prop = (name: string, type: string, extra: Partial<typeof databaseProps.$inferInsert> = {}) =>
      db.insert(databaseProps).values({ databasePageId: table.id, name, type: type as never, position: `a${++n}`, ...extra }).returning().then((r) => r[0]);
    const title = await prop("Name", "title");
    const vis = await prop("Visible", "text");
    const secret = await prop("Secret", "text", { hiddenFrom: ["member", "guest"] });

    // 1. A member saves a shared view: the stored rules on the hidden column stay; the visible ones change as sent.
    const stored = {
      type: "table",
      filter: { op: "and", children: [{ propId: secret.id, op: "contains", value: "x" }, { propId: vis.id, op: "contains", value: "old" }] },
      sorts: [{ propId: secret.id, dir: "desc" }, { propId: vis.id, dir: "asc" }],
      group: { propId: secret.id },
      calcs: { [secret.id]: "count_all" },
      colorRules: [{ filter: { op: "and", children: [{ propId: secret.id, op: "is", value: "x" }] }, color: "red", target: "row" }],
    };
    const [view] = await db.insert(databaseViews).values({ databasePageId: table.id, name: "Shared", spec: stored, position: "a0", createdBy: owner.id }).returning();
    const props = await getProps(table.id);
    const asSeen = readViewSpec(stored, props.filter((p) => p.id !== secret.id)); // what the member's screen held
    assert.equal(asSeen.filter.children.length, 1);
    me = member;
    const sent = { ...asSeen, filter: { op: "and", children: [{ propId: vis.id, op: "contains", value: "new" }] } };
    assert.equal((await updateView(table.id, view.id, { spec: sent })).ok, true);
    const [after1] = await db.select().from(databaseViews).where(eq(databaseViews.id, view.id));
    const kept = readViewSpec(after1.spec, props);
    assert.deepEqual(kept.filter.children.map((c) => (c as { propId: string; value: unknown }).value).sort(), ["new", "x"], "hidden filter kept, visible one replaced");
    assert.deepEqual(kept.sorts.map((s) => s.propId).sort(), [secret.id, vis.id].sort());
    assert.equal(kept.group?.propId, secret.id);
    assert.deepEqual(Object.keys(kept.calcs), [secret.id]);
    assert.equal(kept.colorRules.length, 1);
    // An admin sees every column: the save is exactly what they send (nothing merged back).
    me = admin;
    const adminSent = { ...kept, filter: { op: "and", children: [] }, sorts: [], group: null, calcs: {}, colorRules: [] };
    assert.equal((await updateView(table.id, view.id, { spec: adminSent })).ok, true);
    const [after2] = await db.select().from(databaseViews).where(eq(databaseViews.id, view.id));
    const done = readViewSpec(after2.spec, props);
    assert.deepEqual([done.filter.children.length, done.sorts.length, done.group, Object.keys(done.calcs).length, done.colorRules.length], [0, 0, null, 0, 0]);

    // 2. A client read: a view sort on a column the client can't see is dropped (it would show the order of the hidden values).
    const [co] = await db.insert(clientCompanies).values({ workspaceId: ws.id, name: "Acme", createdBy: owner.id }).returning();
    const client = await person("client", "guest", { clientCompanyId: co.id });
    const t2 = await mk({ kind: "database", title: "ZZ T2" });
    const p2 = async (name: string, type: string) => db.insert(databaseProps).values({ databasePageId: t2.id, name, type: type as never, position: `b${++n}` }).returning().then((r) => r[0]);
    const [tt, sec2] = [await p2("Name", "title"), await p2("Secret", "text")];
    for (const [i, s] of [[0, "c"], [1, "b"], [2, "a"]] as const) await mk({ parentId: t2.id, title: `R${i}`, position: `a${i}`, props: { [sec2.id]: s } });
    const [v2] = await db.insert(databaseViews).values({ databasePageId: t2.id, name: "Shared", spec: { type: "table", filter: { op: "and", children: [] }, sorts: [{ propId: sec2.id, dir: "asc" }] }, position: "a0", createdBy: owner.id }).returning();
    const share = await V.shareViewWithClient(owner, v2.id, { userId: client.id }, { extraFilter: { op: "and", children: [] }, fieldIds: [tt.id], companyMode: false, allowRowPeek: false, allowExport: false, allowApproveProp: null });
    const read = await V.readClientView(client, share);
    assert.deepEqual(read.fields.map((f) => f.name), ["Name"]);
    assert.deepEqual(read.rows.map((r) => r.cells[tt.id]), ["R0", "R1", "R2"], "stored order, not the hidden column's order (a,b,c would give R2,R1,R0)");

    // 3. Guests in teams. A members team refuses a new guest; people already in it stay when the team is saved; a clients team takes guests.
    me = admin;
    const [old] = await db.insert(teams).values({ workspaceId: ws.id, name: "ZZ old members" }).returning();
    await db.insert(teamMembers).values([{ teamId: old.id, userId: client.id }, { teamId: old.id, userId: member.id }]); // a guest already there
    const gone = await saveTeam({ id: old.id, name: "ZZ old members", memberIds: [client.id, member.id, admin.id] });
    assert.equal(gone.ok, true, "an existing guest stays and a member is added");
    const guest2 = await person("guest2", "guest");
    const refused = await saveTeam({ id: old.id, name: "ZZ old members", memberIds: [client.id, member.id, guest2.id] });
    assert.equal(refused.ok, false);
    assert.match((refused as { error: string }).error, /clients group/);
    assert.equal((await saveTeam({ name: "ZZ new members", memberIds: [guest2.id] })).ok, false, "a new members team");
    const [cteam] = await db.insert(teams).values({ workspaceId: ws.id, name: "ZZ clients", kind: "clients" }).returning();
    assert.equal((await saveTeam({ id: cteam.id, name: "ZZ clients", memberIds: [guest2.id, client.id] })).ok, true, "a clients team takes guests");
    await assert.rejects(
      db.transaction((tx) => inviteInto(admin as never, { emails: [`new-${tag}@example.com`], role: "guest", teamIds: [old.id], teamspaceIds: [] }, tx)),
      /clients group/,
      "an invited guest can't go into a members team",
    );

    // 4. UI flags: built-in roles unchanged; a Member with a custom role gets them.
    const flags = async (u: typeof owner) => ({
      teams: (await getOrgPeople(u as never)).canManageTeams,
      sidebar: (await getSidebar(u as never)).teamspaces.find((t) => t.id === ts.id)?.canManageSettings, // Aman 22 Dec: settings flag (capability or owner)
      overview: (await getTeamspaceOverview(u as never, ts.id)).canManageSettings,
    });
    assert.deepEqual(await flags(owner), { teams: true, sidebar: true, overview: true });
    assert.deepEqual(await flags(admin), { teams: true, sidebar: true, overview: true });
    assert.deepEqual(await flags(member), { teams: false, sidebar: false, overview: false }, "a plain member");
    await db.update(teamspaceMembers).set({ role: "owner" }).where(eq(teamspaceMembers.userId, member.id));
    assert.deepEqual(await flags(member), { teams: false, sidebar: true, overview: true }, "a teamspace owner manages their own teamspace only");
    await db.update(teamspaceMembers).set({ role: "member" }).where(eq(teamspaceMembers.userId, member.id));
    const [role] = await db.insert(orgRoles).values({ workspaceId: ws.id, name: "Ops", capabilities: ["manage_teams", "manage_teamspace_settings"] }).returning();
    await db.update(users).set({ customRoleId: role.id }).where(eq(users.id, member.id));
    assert.deepEqual(await flags({ ...member }), { teams: true, sidebar: true, overview: true }, "custom role adds both");
    // Aman 22 Dec: the capability never opens the people controls (the server refuses it there), so canManage / canManagePeople stay false.
    assert.equal((await getTeamspaceOverview({ ...member } as never, ts.id)).canManagePeople, false);
    assert.equal((await getTeamspaceOverview({ ...member } as never, ts.id)).canManage, false);
    const guest = await flags(client).catch(() => null);
    if (guest) assert.deepEqual([guest.teams, guest.sidebar], [false, false]);
  } finally {
    const teamIds = (await db.select({ id: teams.id }).from(teams).where(eq(teams.workspaceId, ws.id))).map((r) => r.id);
    const tsIds = (await db.select({ id: teamspaces.id }).from(teamspaces).where(eq(teamspaces.workspaceId, ws.id))).map((r) => r.id);
    await db.update(pages).set({ parentId: null }).where(eq(pages.workspaceId, ws.id));
    await db.delete(pages).where(eq(pages.workspaceId, ws.id));
    if (teamIds.length) await db.delete(teamMembers).where(inArray(teamMembers.teamId, teamIds));
    await db.delete(teams).where(eq(teams.workspaceId, ws.id));
    if (tsIds.length) await db.delete(teamspaceMembers).where(inArray(teamspaceMembers.teamspaceId, tsIds));
    await db.delete(teamspaces).where(eq(teamspaces.workspaceId, ws.id));
    await db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('pbs.purge', 'on', true)`);
      await tx.update(users).set({ clientCompanyId: null, customRoleId: null }).where(eq(users.workspaceId, ws.id));
      await tx.delete(clientCompanies).where(eq(clientCompanies.workspaceId, ws.id));
      await tx.delete(orgRoles).where(eq(orgRoles.workspaceId, ws.id));
      await tx.delete(auditLog).where(eq(auditLog.workspaceId, ws.id));
      await tx.delete(users).where(eq(users.workspaceId, ws.id));
      await tx.delete(workspaces).where(eq(workspaces.id, ws.id));
    });
  }
});
