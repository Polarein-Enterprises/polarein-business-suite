/*
 * 7.6 audit fixes, held against Postgres: one access rule for meetings and recurring rows (client rule, member-level
 * cap), no workspace lists for guests, clients teams, public links, session lengths, Admin log in the change's own
 * transaction, restore and move-pages on removal, "What this client can see".
 * Run alone: pnpm exec tsx --env-file=.env --test src/server/access-audit.db.test.ts
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { and, eq, inArray, sql } from "drizzle-orm";
import { purgeAuditLog } from "./test-support/purge-audit";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;
process.env.NEXT_PUBLIC_COLLAB_URL = "ws://127.0.0.1:9";
process.env.COLLAB_APPEND_TIMEOUT_MS = "500";
process.env.COLLAB_SECRET ??= "y".repeat(40);
const req = createRequire(`${process.cwd()}/src/server/x.ts`);
const stub = (id: string, exports: object) => {
  const f = id.startsWith(".") ? `${process.cwd()}/src/server/${id.slice(2)}.ts` : req.resolve(id);
  req.cache[f] = { id: f, filename: f, loaded: true, exports } as never;
};
let me: unknown = null;
let token: string | undefined;
stub("server-only", {});
stub("next/cache", { revalidatePath: () => {}, revalidateTag: () => {}, updateTag: () => {}, unstable_cache: <T,>(fn: T) => fn });
stub("next/headers", { cookies: async () => ({ get: () => (token ? { value: token } : undefined), set: () => {}, delete: () => {} }), headers: async () => new Headers() });
stub("./session", { getCurrentUser: async () => me, getSignedInUser: async () => me, getBaseUser: async () => me, getSignedInEmail: async () => null });

const load = <T,>(p: string) => req(`${process.cwd()}/${p}`) as T;

test("7.6 audit fixes", { skip, timeout: 180_000 }, async (t) => {
  const { db, schema } = load<typeof import("./db")>("src/server/db/index.ts");
  const { pages, users, workspaces, teamspaces, teamspaceMembers, teams, teamMembers, pageShares, shareLinks, auditLog } = schema;
  const tag = `zz-audit-${Date.now()}`;
  const [ws] = await db.insert(workspaces).values({ name: `ZZ ${tag}` }).returning();
  const person = async (name: string, role: "owner" | "member" | "guest") =>
    (await db.insert(users).values({ workspaceId: ws.id, email: `${name}-${tag}@example.com`, name, role }).returning())[0];
  const emails: string[] = [];
  try {
    const owner = await person("own", "owner");
    const capped = await person("capped", "member");
    const guest = await person("guest", "guest");
    const leaver = await person("leaver", "member");
    emails.push(owner.email, guest.email);
    const [ts] = await db.insert(teamspaces).values({ workspaceId: ws.id, name: `ZZ ${tag}`, createdBy: owner.id, memberLevel: "view" }).returning();
    await db.insert(teamspaceMembers).values([owner, capped, guest].map((u, i) => ({ teamspaceId: ts.id, userId: u.id, role: i ? ("member" as const) : ("owner" as const), sidebarPosition: "a0" })));
    const page = async (v: Partial<typeof pages.$inferInsert>) => (await db.insert(pages).values({ workspaceId: ws.id, teamspaceId: ts.id, createdBy: owner.id, position: "a0", title: "ZZ", ...v }).returning())[0];
    const table = await page({ kind: "database" });
    const doc = await page({ title: "ZZ doc" });

    type Id = { id: string };
    let team: Id, row: Id, ct: Id & { kind: string };
    const data = <T,>(r: { ok: boolean; data?: T; error?: string }) => (assert.ok(r.ok, r.error), r.data as T);
    const core = load<typeof import("./meetings/core")>("src/server/meetings/core.ts");
    const org = () => load<typeof import("./org-actions")>("src/server/org-actions.ts");
    const share = () => load<typeof import("./share-actions")>("src/server/share-actions.ts");

    await t.test("1. Meetings and recurring rows use the one access rule.", async () => {
      assert.equal((await core.pageLevel(capped, table.id))?.level, "view", "member_level caps meetings' page level");
      assert.equal((await core.pageLevel(guest, table.id))?.level, null, "a guest has no teamspace level");
      [team] = await db.insert(teams).values({ workspaceId: ws.id, name: `ZZ t ${tag}` }).returning();
      await db.insert(teamMembers).values({ teamId: team.id, userId: capped.id });
      await db.insert(pageShares).values({ pageId: doc.id, teamId: team.id, level: "edit", createdBy: owner.id });
      assert.equal((await core.pageLevel(capped, doc.id))?.level, "edit", "team shares count");
      const summary = load<typeof import("./meetings/summary")>("src/server/meetings/summary.ts");
      await assert.rejects(summary.tableFields(guest, table.id), /doesn't exist/);
      await assert.rejects(summary.saveTaskTarget(capped, { name: "ZZ", tableId: table.id, fieldMap: { title: "title" } }), /can't add/);
      const { contextGrant } = load<typeof import("../lib/meetings/access")>("src/lib/meetings/access.ts");
      assert.equal(contextGrant({ type: "teamspace", access: "follow", guest: false, teamspaceRole: "member", memberLevel: "view" })?.level, "view");

      [row] = await db.insert(pages).values({ workspaceId: ws.id, teamspaceId: ts.id, createdBy: owner.id, position: "a0", parentId: table.id }).returning();
      const [rec] = await db.insert(schema.recurrences).values({ workspaceId: ws.id, databasePageId: table.id, rowId: row.id, ownerId: capped.id, schedule: {}, nextDate: "2999-01-01" }).returning();
      await load<typeof import("../../server/recurrence")>("server/recurrence.ts").recurrenceTick();
      const [after1] = await db.select().from(schema.recurrences).where(eq(schema.recurrences.id, rec.id));
      assert.match(after1.pausedReason ?? "", /can no longer edit/, "a view-capped owner's schedule pauses");
    });

    await t.test("2. A guest gets no workspace lists and cannot write into them.", async () => {
      me = guest;
      const comp = load<typeof import("./component-actions")>("src/server/component-actions.ts");
      const dbx = load<typeof import("./database-actions")>("src/server/database-actions.ts");
      const meet = load<typeof import("./meeting-actions")>("src/server/meeting-actions.ts");
      const members = load<typeof import("./member-actions")>("src/server/member-actions.ts");
      await db.insert(schema.savedComponents).values({ workspaceId: ws.id, name: "ZZ secret", blocks: [], createdBy: owner.id });
      assert.deepEqual(data(await comp.listSavedComponents()), []);
      assert.equal((await comp.saveComponent({ name: "ZZ", blocks: [{}] })).ok, false);
      assert.deepEqual(await dbx.listDbTemplates(), []);
      assert.deepEqual(data(await meet.listMeetingTemplates()), []);
      assert.deepEqual(data(await meet.getPickerData()).people, []);
      assert.deepEqual(data(await meet.getShareTargets()).groups, []);
      assert.deepEqual(data(await comp.loadPeople(null)).people, []);
      assert.deepEqual(data(await comp.loadPeople(ts.id)).people, []);
      assert.equal((await members.setTeamspaceMember(ts.id, capped.id, { title: "ZZ" })).ok, false);
      await assert.rejects(load<typeof import("./pages")>("src/server/pages.ts").getTeamspaceOverview(guest as never, ts.id), /not in this teamspace/);
    });

    await t.test("3. Clients teams can be made, hold only guests, and only admins change them.", async () => {
      me = owner;
      assert.equal((await org().saveTeam({ name: "ZZ clients", kind: "clients", memberIds: [capped.id] })).ok, false);
      const made = await org().saveTeam({ name: "ZZ clients", kind: "clients", memberIds: [guest.id] });
      assert.ok(made.ok, (made as { error?: string }).error);
      [ct] = (await db.select().from(teams).where(and(eq(teams.workspaceId, ws.id), eq(teams.name, "ZZ clients")))) as (typeof ct)[];
      assert.equal(ct.kind, "clients");
    });

    await t.test("4. What this client can see: group shares included, teamspace pages not.", async () => {
      await db.insert(pageShares).values({ pageId: doc.id, teamId: ct.id, level: "view", createdBy: owner.id });
      const company = load<typeof import("./client-company-actions")>("src/server/client-company-actions.ts");
      assert.deepEqual(data(await company.getClientAccessReport(guest.id)).pages.map((p) => p.id), [doc.id]);
    });

    await t.test("5. Public links: never a table or a row, and nothing changes when refused.", async () => {
      assert.equal((await share().setGeneral(table.id, { mode: "link", level: "view" })).ok, false);
      assert.equal((await share().setGeneral(row.id, { mode: "link", level: "view" })).ok, false);
      assert.equal((await db.select().from(shareLinks).where(inArray(shareLinks.pageId, [table.id, row.id]))).length, 0);
      assert.equal(load<typeof import("./public-share")>("src/server/public-share.ts").PUBLIC_RATE.perIp, 60);
    });

    await t.test("6. A sharing change and its Admin log line stand or fall together.", async () => {
      await db.execute(sql.raw(`create or replace function zz_no_log() returns trigger language plpgsql as $$ begin if new.page_id = '${doc.id}' then raise exception 'zz'; end if; return new; end $$`));
      await db.execute(sql`create trigger zz_no_log before insert on audit_log for each row execute function zz_no_log()`);
      try {
        const [s] = await db.select().from(pageShares).where(and(eq(pageShares.pageId, doc.id), eq(pageShares.teamId, team.id)));
        await assert.rejects(share().setShare(doc.id, s.id, null));
        assert.equal((await db.select().from(pageShares).where(eq(pageShares.id, s.id))).length, 1, "share kept when the log line fails");
        await assert.rejects(share().setGeneral(doc.id, { mode: "link", level: "view" }));
        assert.equal((await db.select().from(shareLinks).where(eq(shareLinks.pageId, doc.id))).length, 0);
      } finally {
        await db.execute(sql`drop trigger zz_no_log on audit_log`);
        await db.execute(sql`drop function zz_no_log()`);
      }
    });

    await t.test("7. Removal moves My pages; Restore brings the person back.", async () => {
      const mine = await page({ teamspaceId: null, ownerId: leaver.id, createdBy: leaver.id });
      const child = await page({ teamspaceId: null, ownerId: leaver.id, createdBy: leaver.id, parentId: mine.id });
      assert.ok((await org().removeMember(leaver.id, ts.id)).ok);
      for (const p of await db.select().from(pages).where(inArray(pages.id, [mine.id, child.id]))) assert.deepEqual([p.teamspaceId, p.ownerId], [ts.id, null]);
      assert.ok((await org().restoreMember(leaver.id)).ok);
      const [back] = await db.select().from(users).where(eq(users.id, leaver.id));
      assert.deepEqual([back.active, back.removedAt], [true, null]);
    });

    await t.test("8. Session lengths: an unused or too-old session ends.", async () => {
      const { hashToken, newToken } = load<typeof import("../lib/auth")>("src/lib/auth.ts");
      token = newToken();
      const ago = (days: number) => new Date(Date.now() - days * 86400_000);
      const session = (lastSeen: Date) => db.insert(schema.sessions).values({ id: hashToken(token!), email: guest.email, lastSeen, createdAt: lastSeen, expiresAt: new Date(Date.now() + 86400_000) });
      await session(ago(6));
      assert.equal(await load<typeof import("./auth")>("src/server/auth.ts").sessionEmail(), guest.email);
      await db.delete(schema.sessions).where(eq(schema.sessions.email, guest.email));
      await session(ago(8)); // guests: 7 days unused
      assert.equal(await load<typeof import("./auth")>("src/server/auth.ts").sessionEmail(), null);
    });

    await t.test("10. A meeting shared with a clients group reaches its guests; a members group gives a guest nothing.", async () => {
      const [ct2] = await db.insert(teams).values({ workspaceId: ws.id, name: "ZZ cg", kind: "clients" }).returning();
      const [mt] = await db.insert(teams).values({ workspaceId: ws.id, name: "ZZ mg" }).returning();
      const other = await person("guest2", "guest");
      await db.insert(teamMembers).values([{ teamId: ct2.id, userId: guest.id }, { teamId: mt.id, userId: other.id }]);
      const meeting = async () => {
        const p = await page({ title: "ZZ meet", kind: "meeting", teamspaceId: null, ownerId: owner.id });
        await db.insert(schema.meetings).values({ id: p.id, workspaceId: ws.id, ownerUserId: owner.id, mode: "online", language: "en", heldAt: new Date(), status: "scheduled" }).catch((e) => { throw new Error(String(e.cause)); });
        return p.id;
      };
      const [forClients, forMembers] = [await meeting(), await meeting()];
      const sharing = load<typeof import("./meetings/sharing")>("src/server/meetings/sharing.ts");
      await sharing.shareMeeting(owner, forClients, { principals: [{ kind: "team", id: ct2.id }] });
      await sharing.shareMeeting(owner, forMembers, { principals: [{ kind: "team", id: mt.id }] });
      await assert.rejects(sharing.shareMeeting(owner, forClients, { principals: [{ kind: "team", id: ct2.id }], level: "edit" }), /at most/);

      assert.equal((await core.meetingAccess(guest, forClients))?.level, "view");
      assert.deepEqual(await core.filterVisibleMeetings(guest, [forClients, forMembers]), [forClients]);
      assert.equal(await core.meetingAccess(other, forMembers), null);
      assert.deepEqual(await core.filterVisibleMeetings(other, [forClients, forMembers]), []);
      const [sc] = await db.select().from(schema.meetingShareScopes).where(eq(schema.meetingShareScopes.meetingId, forClients));
      assert.equal(sc.isGuest, true, "a clients group gets the guest scope");
      const told = await db.select().from(schema.notifications).where(and(eq(schema.notifications.pageId, forClients), eq(schema.notifications.userId, guest.id)));
      assert.equal(told.length, 1);
      const view = await sharing.getSharing(owner, forClients);
      assert.deepEqual([view.shares[0].guest, view.shares[0].members], [true, 1]);
      // A raised organisation cap still binds: stored level above it is capped on read.
      await db.update(pageShares).set({ level: "edit" }).where(eq(pageShares.pageId, forClients));
      assert.equal((await core.meetingAccess(guest, forClients))?.level, "comment");

      const svc = load<typeof import("./meetings/service")>("src/server/meetings/service.ts");
      const list = JSON.stringify(await svc.listMeetings(guest, {}));
      assert.ok(list.includes(forClients) && !list.includes(forMembers), "Meetings list");
    });

    await t.test("9. Team shares: a duplicate keeps them, and two different teams are not the same audience.", async () => {
      me = owner;
      const src = await page({ title: "ZZ dup", teamspaceId: null, ownerId: owner.id });
      const [a, b] = await db.insert(teams).values([{ workspaceId: ws.id, name: "ZZ dup a" }, { workspaceId: ws.id, name: "ZZ dup b" }]).returning();
      await db.insert(pageShares).values({ pageId: src.id, teamId: a.id, level: "view", createdBy: owner.id });
      const r = await load<typeof import("./copy-actions")>("src/server/copy-actions.ts").makeCopy(src.id, { title: "ZZ copy", destination: { parentId: null, teamspaceId: null }, includeSubpages: false, includeComments: false, shareWithSame: true });
      assert.ok(r.ok, (r as { error?: string }).error);
      const copy = (r as { data: string }).data;
      assert.deepEqual((await db.select().from(pageShares).where(eq(pageShares.pageId, copy))).map((x) => x.teamId), [a.id]);
      const host = await page({ kind: "database" });
      const target = await page({ kind: "database" });
      await db.insert(pageShares).values([{ pageId: host.id, teamId: a.id, level: "view" as const, createdBy: owner.id }, { pageId: target.id, teamId: b.id, level: "view" as const, createdBy: owner.id }]);
      const { narrowerAccess } = load<typeof import("./table-engine")>("src/server/table-engine.ts");
      assert.equal(await db.transaction((tx) => narrowerAccess(tx, host.id, target.id)), true);
    });

    /* Senior review, round 3 (A1 to A12). */
    const signIn = (email: string, daysIdle = 0) => {
      token = newToken();
      const at = new Date(Date.now() - daysIdle * 86400_000);
      return db.insert(schema.sessions).values({ id: hashToken(token), email, lastSeen: at, createdAt: at, expiresAt: new Date(Date.now() + 86400_000) });
    };
    const { hashToken, newToken } = load<typeof import("../lib/auth")>("src/lib/auth.ts");
    const P = load<typeof import("./pages")>("src/server/pages.ts");
    const security = (v: object) => db.update(workspaces).set({ settings: { "org.security": v } }).where(eq(workspaces.id, ws.id));
    const auth = () => load<typeof import("./auth")>("src/server/auth.ts");
    const newTeam = async (kind: "members" | "clients", userId: string) => {
      const [t] = await db.insert(teams).values({ workspaceId: ws.id, name: `ZZ ${kind} ${Math.random()}`, kind }).returning();
      await db.insert(teamMembers).values({ teamId: t.id, userId });
      return t;
    };

    await t.test("A1. Moving a leaver's My pages leaves their meetings private.", async () => {
      me = owner;
      const who = await person("leaver2", "member");
      const own = await page({ teamspaceId: null, ownerId: who.id });
      const meet = await page({ teamspaceId: null, ownerId: who.id, kind: "meeting" });
      const inside = await page({ teamspaceId: null, ownerId: who.id, parentId: own.id, kind: "meeting" });
      assert.ok((await org().removeMember(who.id, ts.id)).ok);
      for (const p of await db.select().from(pages).where(inArray(pages.id, [meet.id, inside.id]))) assert.deepEqual([p.teamspaceId, p.ownerId], [null, who.id]);
    });

    await t.test("A11. The Admin log says where a removed person's pages went, and how many.", async () => {
      me = owner;
      const who = await person("leaver3", "member");
      await page({ teamspaceId: null, ownerId: who.id });
      await page({ teamspaceId: null, ownerId: who.id });
      assert.ok((await org().removeMember(who.id, ts.id)).ok);
      const [log] = await db.select().from(auditLog).where(and(eq(auditLog.action, "user.removed"), eq(auditLog.targetId, who.id)));
      assert.deepEqual(log.detail, { movedPagesTo: ts.id, pages: 2 });
    });

    await t.test("A2. Coming back across the guest line leaves the teams of the other kind, and a members team never reaches a guest.", async () => {
      me = owner;
      const who = await person("back", "member");
      const staff = await newTeam("members", who.id);
      const shared = await page({ title: "ZZ staff only" });
      await db.insert(pageShares).values({ pageId: shared.id, teamId: staff.id, level: "view", createdBy: owner.id });
      const invite = (role: "guest" | "member") => db.transaction((tx) => load<typeof import("./org")>("src/server/org.ts").inviteInto(owner as never, { emails: [who.email], role, teamIds: [], teamspaceIds: [] }, tx));
      await db.update(users).set({ active: false }).where(eq(users.id, who.id));
      await invite("guest");
      assert.equal((await db.select().from(teamMembers).where(eq(teamMembers.userId, who.id))).length, 0);
      // The second lock: even a membership row left behind gives a guest nothing.
      await db.insert(teamMembers).values({ teamId: staff.id, userId: who.id });
      const [asGuest] = await db.select().from(users).where(eq(users.id, who.id));
      assert.equal((await P.pageAccess(asGuest, shared.id))?.level ?? null, null);
      const { accessNow } = load<typeof import("./access-sql")>("src/server/access-sql.ts");
      assert.equal((await accessNow(db.$client, who.id, shared.id)).level, null);
      await db.delete(teamMembers).where(eq(teamMembers.userId, who.id));
      await newTeam("clients", who.id);
      await db.update(users).set({ active: false }).where(eq(users.id, who.id));
      await invite("member");
      assert.equal((await db.select().from(teamMembers).where(eq(teamMembers.userId, who.id))).length, 0);
    });

    await t.test("A3. The Move to list names only pages the person can open.", async () => {
      const hidden = await page({ title: "ZZ redundancy plan", accessRestricted: true });
      const move = load<typeof import("./page-data")>("src/server/page-data.ts").moveTargets;
      await db.update(teamspaces).set({ memberLevel: null }).where(eq(teamspaces.id, ts.id));
      const seen = (await move(capped)).pages.map((p) => p.id);
      assert.ok(seen.includes(doc.id) && !seen.includes(hidden.id));
      assert.deepEqual(await move(guest), { teamspaces: [], pages: [] });
    });

    await t.test("A4. A client is given only the people they already meet.", async () => {
      me = guest;
      const stranger = await person("stranger", "member");
      const other = await person("otherclient", "guest");
      const dir = await load<typeof import("./editor-actions")>("src/server/editor-actions.ts").getEditorDirectory();
      const names = dir.people.map((p) => p.id);
      assert.ok(!names.includes(stranger.id) && !names.includes(other.id), "no staff list, no other clients");
      assert.equal(await load<typeof import("./member-actions")>("src/server/member-actions.ts").getPerson(stranger.id), null);
      await db.insert(schema.pageTemplates).values({ workspaceId: ws.id, name: "ZZ internal template", content: [], createdBy: owner.id });
      assert.deepEqual(await load<typeof import("./page-tools")>("src/server/page-tools.ts").listPageTemplates(), [], "no organisation templates");
    });

    await t.test("A5. A guest in a teamspace reads and writes nothing through it, even at Can edit.", async () => {
      me = guest;
      await security({ clientMaxLevel: "edit" });
      for (const need of ["view", "edit"] as const) await assert.rejects(P.requireTeamspace(guest, ts.id, need));
      const comp = load<typeof import("./component-actions")>("src/server/component-actions.ts");
      const org_ = org();
      const search = load<typeof import("./search-actions")>("src/server/search-actions.ts");
      const out = JSON.stringify([await comp.listComponentSources(), await comp.loadReckon({ teamspaceId: ts.id, project: "" }), await org_.getInviteOptions(), await search.searchFilterOptions()]);
      assert.ok(!out.includes(ts.name), "no teamspace names");
      await security({});
    });

    await t.test("A12. A guest cannot make a page they could never open.", async () => {
      me = guest;
      assert.equal((await load<typeof import("./actions")>("src/server/actions.ts").createPage({ title: "ZZ orphan" })).ok, false);
      assert.equal((await load<typeof import("./dashboard-actions")>("src/server/dashboard-actions.ts").createDashboard({ title: "ZZ orphan" })).ok, false);
    });

    await t.test("A6. Another organisation's unaccepted invitation does not shorten a session.", async () => {
      const [other] = await db.insert(workspaces).values({ name: "ZZ other org", settings: { "org.security": { clientIdleDays: 1, clientMaxDays: 1 } } }).returning();
      try {
        const [theirs] = await db.insert(users).values({ workspaceId: other.id, email: capped.email, name: "x", role: "guest" }).returning();
        await db.insert(schema.invitations).values({ workspaceId: other.id, userId: theirs.id, email: capped.email, role: "guest", invitedBy: theirs.id, tokenHash: `zz${tag}`, expiresAt: new Date(Date.now() + 86400_000) }).catch((e) => { throw new Error(String(e.cause)); });
        await signIn(capped.email, 2);
        assert.equal(await auth().sessionEmail(), capped.email);
      } finally {
        await db.delete(schema.sessions).where(eq(schema.sessions.email, capped.email));
        await purgeAuditLog(db, [other.id]);
        await db.delete(schema.invitations).where(eq(schema.invitations.workspaceId, other.id));
        await db.delete(users).where(eq(users.workspaceId, other.id));
        await db.delete(workspaces).where(eq(workspaces.id, other.id));
      }
    });

    await t.test("A7. An ended session stays ended when the limit is raised.", async () => {
      await signIn(capped.email, 20);
      assert.equal(await auth().sessionEmail(), null);
      assert.equal((await db.select().from(schema.sessions).where(eq(schema.sessions.email, capped.email))).length, 0);
    });

    await t.test("A8. A public link never serves a table row.", async () => {
      const home = await page({ title: "ZZ linked" });
      const linkToken = `zz${tag}`.padEnd(43, "x");
      await db.insert(shareLinks).values({ token: linkToken, pageId: home.id, level: "view", createdBy: owner.id });
      const { liveLink } = load<typeof import("./org-security")>("src/server/org-security.ts");
      assert.ok(await liveLink(null, linkToken));
      await db.update(pages).set({ parentId: table.id }).where(eq(pages.id, home.id));
      assert.equal(await liveLink(null, linkToken), null);
    });

    await t.test("A9. What this client can see does not name an admin's unopenable pages.", async () => {
      me = owner;
      const secret = await page({ title: "ZZ capped's private note", teamspaceId: null, ownerId: capped.id });
      await db.insert(pageShares).values({ pageId: secret.id, userId: guest.id, level: "view", createdBy: capped.id });
      const r = await load<typeof import("./client-company-actions")>("src/server/client-company-actions.ts").getClientAccessReport(guest.id);
      assert.ok(r.ok);
      assert.ok(!JSON.stringify(r).includes("private note"));
      assert.ok((r as { data: { pages: { id: string; private: boolean }[] } }).data.pages.some((p) => p.id === secret.id && p.private));
    });

    await t.test("A10. A removed or deactivated guest is not brought back while guests are off.", async () => {
      me = owner;
      const who = await person("goneguest", "guest");
      await db.update(users).set({ active: false, removedAt: new Date() }).where(eq(users.id, who.id));
      await security({ allowGuests: false });
      assert.equal((await org().restoreMember(who.id)).ok, false);
      await db.update(users).set({ removedAt: null }).where(eq(users.id, who.id));
      assert.equal((await org().setMemberActive(who.id, true)).ok, false);
      await security({});
    });
  } finally {
    await db.delete(schema.sessions).where(inArray(schema.sessions.email, emails));
    await purgeAuditLog(db, [ws.id]);
    await db.delete(schema.recurrences).where(eq(schema.recurrences.workspaceId, ws.id));
    await db.delete(schema.meetings).where(eq(schema.meetings.workspaceId, ws.id));
    await db.delete(schema.invitations).where(eq(schema.invitations.workspaceId, ws.id));
    for (const t of [schema.savedComponents, schema.meetingTaskTargets, schema.teams, schema.pageTemplates, schema.clientCompanies, schema.notifications] as const) await db.delete(t).where(eq(t.workspaceId, ws.id));
    await db.delete(pages).where(eq(pages.workspaceId, ws.id));
    await db.delete(teamspaces).where(eq(teamspaces.workspaceId, ws.id));
    await db.delete(users).where(eq(users.workspaceId, ws.id));
    await db.delete(workspaces).where(eq(workspaces.id, ws.id));
  }
});
