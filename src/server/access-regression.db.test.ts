/*
 * 7.6 phase 1: characterization tests. They pin what the access code answers TODAY (7.1 to 7.5), including answers that
 * look odd (marked "PIN:"). Every later 7.6 phase re-runs this file; a failure means a 7.1 to 7.5 answer changed.
 * Skipped without DATABASE_URL; run alone: pnpm exec tsx --env-file=.env --test src/server/access-regression.db.test.ts
 * Uses only tables and columns that exist before the 7.6 schema. Own workspaces "ZZ access-reg A/B", deleted at the end.
 * Stubbing as in sharing.db.test.ts: the signed-in person is `me`.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createRequire } from "node:module";
import { eq, inArray, sql } from "drizzle-orm";
import { auditLog, clientCompanies, notifications, pageAccessRequests, pageShares, pages, shareLinkRedemptions, shareLinks, teamMembers, teams, teamspaceMembers, teamspaces, users, workspaces } from "./db/schema";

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

type Lv = "full" | "edit" | "comment" | "view" | null;
type OrgRole = "owner" | "admin" | "member" | "guest";
type TsRole = "none" | "owner" | "member" | "viewer" | "guest";
const NOT_FOUND = "This page doesn't exist or you can't open it.";
let cases = 0;
const eq_ = (actual: unknown, expected: unknown, what: string) => {
  cases++;
  assert.deepEqual(actual, expected, what);
};

test("access regression: today's answers for pageAccess, pageLevels, requirePage, listsTeamspace, grantableUsers, links, removal, two organisations", { skip, timeout: 180_000 }, async () => {
  const { db } = load<typeof import("./db")>("db/index");
  const P = load<typeof import("./pages")>("pages");
  const { listedTeamspaceIds } = load<typeof import("./teamspace-access")>("teamspace-access");
  const { grantableUsers } = load<typeof import("./share-policy")>("share-policy");
  const { accessGate } = load<typeof import("./access-gate")>("access-gate");
  const { requestAccess } = load<typeof import("./access-actions")>("access-actions");
  const security = (s: object) => db.update(workspaces).set({ settings: { "org.security": s } }).where(eq(workspaces.id, A.id));
  const [A] = await db.insert(workspaces).values({ name: "ZZ access-reg A" }).returning();
  const [B] = await db.insert(workspaces).values({ name: "ZZ access-reg B" }).returning();
  try {
    const tag = Date.now();
    const person = (ws: string, name: string, role: OrgRole = "member", extra: Partial<typeof users.$inferInsert> = {}) =>
      db.insert(users).values({ workspaceId: ws, email: `${name}-${tag}@example.com`, name, role, ...extra }).returning().then((r) => r[0]);
    const tsRow = (ws: string, name: string, visibility: "open" | "closed" | "private", by: string) =>
      db.insert(teamspaces).values({ workspaceId: ws, name: `ZZ ${name} ${tag}`, visibility, createdBy: by }).returning().then((r) => r[0]);
    const join = (t: string, u: string, role: TsRole & ("owner" | "member" | "viewer" | "guest")) => db.insert(teamspaceMembers).values({ teamspaceId: t, userId: u, role, sidebarPosition: "a0" });

    // ---- the world: every org role x every teamspace role -------------------------------------------------------
    const ORG: OrgRole[] = ["owner", "admin", "member", "guest"];
    const TS: TsRole[] = ["none", "owner", "member", "viewer", "guest"];
    const root = await person(A.id, "root", "owner");
    const ts = await tsRow(A.id, "home", "open", root.id);
    const ts2 = await tsRow(A.id, "other", "open", root.id);
    const who = {} as Record<string, typeof root>;
    for (const o of ORG) for (const t of TS) {
      const u = (who[`${o}/${t}`] = await person(A.id, `${o}-${t}`, o));
      if (t !== "none") await join(ts.id, u.id, t);
    }
    const mk = (v: Partial<typeof pages.$inferInsert>) => db.insert(pages).values({ workspaceId: A.id, ownerId: null, createdBy: root.id, position: "a0", title: "ZZ", teamspaceId: ts.id, ...v }).returning().then((r) => r[0]);
    const plain = await mk({ title: "plain" });
    const locked = await mk({ title: "restricted", accessRestricted: true });
    const child = await mk({ title: "child of restricted", parentId: locked.id });
    const table = await mk({ title: "table", kind: "database" });
    const row = await mk({ title: "row", parentId: table.id });
    const row2 = await mk({ title: "row 2", parentId: table.id });
    const mine = await mk({ title: "my page", teamspaceId: null, ownerId: who["member/none"].id });
    const level = async (u: typeof root, p: { id: string }): Promise<Lv> => (await P.pageAccess(u, p.id))?.level ?? null;
    const levelsOf = async (u: typeof root): Promise<Record<string, Lv>> => {
      const all = await db.select({ id: pages.id, parentId: pages.parentId, teamspaceId: pages.teamspaceId, ownerId: pages.ownerId, kind: pages.kind, accessRestricted: pages.accessRestricted }).from(pages).where(eq(pages.workspaceId, A.id));
      const m = await P.pageLevels(u, all);
      return Object.fromEntries(all.map((p) => [p.id, m.get(p.id) ?? null]));
    };

    // ---- 1. org role x teamspace role on a plain page and a restricted page (default clientMaxLevel = comment) -----
    // PIN: an org owner or admin who is not in the teamspace has NO access (org role confers nothing on pages).
    // PIN: a teamspace owner keeps Full on a restricted page; members and viewers lose it; a guest never keeps it.
    const base: Record<TsRole, [Lv, Lv, Lv]> = { none: [null, null, null], owner: ["full", "full", "full"], member: ["edit", null, null], viewer: ["view", null, null], guest: [null, null, null] };
    for (const o of ORG) for (const t of TS) {
      const u = who[`${o}/${t}`];
      let [p, r, c] = base[t];
      if (o === "guest") [p, r, c] = [null, null, null]; // Aman 22 Dec: guest = client: exact shares only, no teamspace level at all
      eq_([await level(u, plain), await level(u, locked), await level(u, child)], [p, r, c], `${o}/${t}: plain, restricted, child of restricted`);
      // A row follows its table; a row can't stop inheriting.
      eq_([await level(u, table), await level(u, row)], [p, p], `${o}/${t}: table and row`);
      // pageLevels (the sidebar) agrees with pageAccess for every page.
      const lv = await levelsOf(u);
      for (const pg of [plain, locked, child, table, row, row2, mine]) eq_(lv[pg.id], await level(u, pg), `${o}/${t}: pageLevels = pageAccess on ${pg.id}`);
    }
    // My pages: Full for the owner, nothing for anyone else (an org admin included).
    eq_([await level(who["member/none"], mine), await level(who["admin/none"], mine), await level(who["owner/owner"], mine)], ["full", null, null], "my page");

    // ---- 2. requirePage: levels and messages ----------------------------------------------------------------------
    const msg: Record<string, string> = {
      comment: "You can view this page but not comment on it. Ask someone with Full access for Can comment.",
      edit: "You can't edit this page. Ask someone with Full access to give you Can edit.",
      full: "Only people with Full access can do this.",
    };
    const outcome = async (u: typeof root, need?: "view" | "comment" | "edit" | "full") => P.requirePage(u, plain.id, need).then(() => "ok", (e: InstanceType<typeof P.AppError>) => `${e.code}: ${e.message}`);
    const v = who["member/viewer"], m = who["member/member"], none = who["member/none"], o = who["member/owner"];
    eq_(await outcome(v, "view"), "ok", "viewer needs view");
    eq_(await outcome(v, "comment"), `FORBIDDEN: ${msg.comment}`, "viewer needs comment");
    eq_(await outcome(v), `FORBIDDEN: ${msg.edit}`, "default need is edit");
    eq_(await outcome(m, "edit"), "ok", "member edit");
    eq_(await outcome(m, "full"), `FORBIDDEN: ${msg.full}`, "member needs full");
    eq_(await outcome(o, "full"), "ok", "owner full");
    // PIN: "no access" and "no such page" read exactly the same.
    eq_(await outcome(none, "view"), `NOT_FOUND: ${NOT_FOUND}`, "no access");
    eq_(await P.requirePage(none, "00000000-0000-4000-8000-000000000000", "view").then(() => "ok", (e) => `${e.code}: ${e.message}`), `NOT_FOUND: ${NOT_FOUND}`, "missing page, same text");

    // ---- 3. shares: user, teamspace, workspace-wide, expired; closest wins; restricted --------------------------
    const m0 = who["member/none"], g0 = who["guest/none"];
    const share = (pageId: string, p: { userId?: string; teamspaceId?: string; workspaceWide?: boolean }, lv: "view" | "comment" | "edit" | "full", expiresAt?: Date) =>
      db.insert(pageShares).values({ pageId, level: lv, createdBy: root.id, expiresAt, ...p }).returning().then((r) => r[0]);
    const unshare = (id: string) => db.delete(pageShares).where(eq(pageShares.id, id));
    const both = async (pg: { id: string }) => [await level(m0, pg), await level(g0, pg)];

    let s = await share(plain.id, { userId: m0.id }, "view");
    eq_(await both(plain), ["view", null], "user share view (member); a guest without a share has nothing");
    await unshare(s.id);
    s = await share(plain.id, { userId: g0.id }, "edit");
    // Aman 22 Dec: guest = client: a guest's direct share is a client share: capped at Comment, and it comments only when the share's "comment" box is ticked.
    eq_(await both(plain), [null, "view"], "Aman 22 Dec: guest = client: user share edit on a guest without the comment box reads as view");
    await unshare(s.id);
    s = await db.insert(pageShares).values({ pageId: plain.id, userId: g0.id, level: "edit", createdBy: root.id, clientActions: ["comment"] }).returning().then((r) => r[0]);
    eq_(await both(plain), [null, "comment"], "Aman 22 Dec: guest = client: user share edit on a guest with the comment box is capped at Comment");
    await unshare(s.id);
    s = await share(plain.id, { teamspaceId: ts2.id }, "comment");
    eq_(await both(plain), [null, null], "teamspace share: nobody in that teamspace yet");
    await join(ts2.id, m0.id, "member");
    await join(ts2.id, g0.id, "member");
    eq_(await both(plain), ["comment", null], "teamspace share reaches its members; Aman 22 Dec: guest = client: a guest gets nothing from a teamspace");
    await unshare(s.id);
    s = await share(plain.id, { workspaceWide: true }, "view");
    eq_(await both(plain), ["view", null], "workspace-wide share: members yes, guests no");
    eq_(await level(who["guest/member"], plain), null, "Aman 22 Dec: guest = client: a guest in the teamspace gets nothing from it under a view workspace share");
    await unshare(s.id);
    s = await share(plain.id, { userId: m0.id }, "edit", new Date(Date.now() - 1000));
    eq_(await both(plain), [null, null], "an expired share is ignored");
    await unshare(s.id);
    await db.delete(teamspaceMembers).where(eq(teamspaceMembers.teamspaceId, ts2.id));

    // Restricted page: its own shares still apply; the teamspace role does not (except teamspace owners).
    s = await share(locked.id, { userId: m0.id }, "edit");
    eq_([await level(m0, locked), await level(m0, child)], ["edit", "edit"], "share on a restricted page applies, and to its child");
    eq_(await level(who["member/member"], locked), null, "restricted still cuts the teamspace member");
    const s2 = await share(child.id, { userId: m0.id }, "view");
    eq_(await level(m0, child), "view", "closest share wins, even when it lowers");
    await unshare(s2.id);
    await unshare(s.id);

    // ---- 4. table rows --------------------------------------------------------------------------------------------
    s = await share(row.id, { userId: m0.id }, "edit");
    eq_([await level(m0, row), await level(m0, row2), await level(m0, table)], ["edit", null, null], "a row share opens that row and nothing else");
    await unshare(s.id);
    s = await share(row.id, { userId: who["member/member"].id }, "view");
    eq_(await level(who["member/member"], row), "edit", "a row share never lowers what the table gives");
    await unshare(s.id);
    await db.update(pages).set({ accessRestricted: true }).where(eq(pages.id, row.id));
    eq_(await level(who["member/member"], row), "edit", "a row can't stop inheriting");
    await db.update(pages).set({ accessRestricted: false }).where(eq(pages.id, row.id));
    s = await share(table.id, { userId: m0.id }, "comment");
    eq_([await level(m0, table), await level(m0, row), await level(m0, row2)], ["comment", "comment", "comment"], "a table share reaches its rows");
    await unshare(s.id);

    // ---- 5. guest/client cap --------------------------------------------------------------------------------------
    for (const max of ["view", "comment", "edit"] as const)
      for (const t of ["member", "owner"] as const) {
        await security({ clientMaxLevel: max });
        eq_(await level(who[`guest/${t}`], plain), null, `Aman 22 Dec: guest = client: guest ${t} in a teamspace gets nothing, clientMaxLevel=${max}`);
      }
    await security({});
    await assert.rejects(P.requireTeamspace(who["guest/member"], ts.id, "edit"), /view this teamspace but not edit/);
    cases++;
    await assert.rejects(P.requireTeamspace(who["guest/member"], ts.id, "view"), /not in this teamspace/, "one role: a member row gives a guest nothing, reading included");

    // ---- 6. share links and their redemption ----------------------------------------------------------------------
    const link = async (pageId: string, lv: "view" | "comment" | "edit", extra: Partial<typeof shareLinks.$inferInsert> = {}) =>
      db.insert(shareLinks).values({ token: `zzreg${tag}${Math.random().toString(36).slice(2, 10)}`, pageId, level: lv, createdBy: root.id, ...extra }).returning().then((r) => r[0]);
    const redeem = (linkId: string, userId: string) => db.insert(shareLinkRedemptions).values({ linkId, userId }).onConflictDoNothing();
    let l = await link(plain.id, "edit");
    eq_(await both(plain), [null, null], "a live link gives nothing until it is opened with its token");
    await redeem(l.id, m0.id);
    await redeem(l.id, g0.id);
    eq_(await both(plain), ["edit", null], "redeemed edit link: member edit; Aman 22 Dec: guest = client: a guest is a client and gets nothing from a link");
    await security({ allowGuests: false });
    eq_(await both(plain), ["edit", null], "guests off: link gives a guest nothing");
    await security({ publicLinks: false });
    eq_(await both(plain), [null, null], "public links off: no link level for anyone");
    await security({});
    await db.update(shareLinks).set({ revokedAt: new Date() }).where(eq(shareLinks.id, l.id));
    eq_(await both(plain), [null, null], "revoked link");
    await db.update(shareLinks).set({ revokedAt: null, expiresAt: new Date(Date.now() - 1000) }).where(eq(shareLinks.id, l.id));
    eq_(await both(plain), [null, null], "expired link");
    await db.delete(shareLinks).where(eq(shareLinks.id, l.id));
    // A link never lowers what a person already has; a table's link opens its rows unless the row is restricted... which a row can't be (pin below).
    l = await link(plain.id, "view");
    await redeem(l.id, who["member/member"].id);
    eq_(await level(who["member/member"], plain), "edit", "a view link does not lower an editor");
    await db.delete(shareLinks).where(eq(shareLinks.id, l.id));
    l = await link(table.id, "view");
    await redeem(l.id, m0.id);
    eq_([await level(m0, table), await level(m0, row)], ["view", "view"], "a table link opens its rows");
    await db.update(pages).set({ accessRestricted: true }).where(eq(pages.id, row.id));
    eq_(await level(m0, row), null, "PIN: a restricted row is not opened by its table's link");
    await db.update(pages).set({ accessRestricted: false }).where(eq(pages.id, row.id));
    await db.delete(shareLinks).where(eq(shareLinks.id, l.id));
    // The link token's page must be live: a trashed page's link gives nothing.
    l = await link(plain.id, "view");
    await redeem(l.id, m0.id);
    await db.update(pages).set({ deletedAt: new Date() }).where(eq(pages.id, plain.id));
    eq_(await level(m0, plain), null, "trashed page: link level dropped");
    await db.update(pages).set({ deletedAt: null }).where(eq(pages.id, plain.id));
    await db.delete(shareLinks).where(eq(shareLinks.id, l.id));

    // ---- 7. listsTeamspace (via listedTeamspaceIds) ------------------------------------------------------------
    const closed = await tsRow(A.id, "closed", "closed", root.id);
    const priv = await tsRow(A.id, "private", "private", root.id);
    await join(closed.id, who["member/member"].id, "member");
    await join(priv.id, who["guest/member"].id, "member");
    await join(closed.id, who["guest/member"].id, "member");
    const listed = async (u: typeof root) => (await listedTeamspaceIds(u)).filter((id) => [ts.id, ts2.id, closed.id, priv.id].includes(id)).sort();
    const sortIds = (...t: { id: string }[]) => t.map((x) => x.id).sort();
    eq_(await listed(who["member/none"]), sortIds(ts, ts2), "a member sees the open teamspaces only");
    eq_(await listed(who["admin/none"]), sortIds(ts, ts2), "PIN: an org admin outside a closed or private teamspace does not see it either");
    eq_(await listed(who["owner/none"]), sortIds(ts, ts2), "PIN: nor an org owner");
    eq_(await listed(who["member/member"]), sortIds(ts, ts2, closed), "a member sees open ones and the closed one they are in");
    eq_(await listed(who["guest/none"]), [], "a guest outside any teamspace sees none, open ones included");
    eq_(await listed(who["guest/member"]), sortIds(ts, closed, priv), "a guest sees exactly the teamspaces they are in");
    // PIN: a closed teamspace's pages are not opened by the open listing: visibility is for lists, not page access.
    const inClosed = await mk({ title: "in closed", teamspaceId: closed.id });
    eq_(await level(who["member/none"], inClosed), null, "listed or not, an open teamspace's non-member has no page access");
    // Two organisations: B sees none of A's teamspaces.
    const bRoot = await person(B.id, "b-root", "owner");
    eq_((await listedTeamspaceIds(bRoot)).filter((id) => [ts.id, ts2.id, closed.id, priv.id].includes(id)), [], "another organisation's owner sees none of them");

    // ---- 8. grantableUsers -------------------------------------------------------------------------------------------
    const gu = (actor: typeof root, ids: string[], lv: "view" | "comment" | "edit" | "full") => grantableUsers(actor, ids, lv).then((r) => `ok:${r.length}`, (e: InstanceType<typeof P.AppError>) => `${e.code}: ${e.message}`);
    const guest = who["guest/none"], member = who["member/none"];
    eq_(await gu(root, [member.id, member.id], "edit"), "ok:1", "duplicates count once");
    eq_(await gu(root, [], "edit"), "ok:0", "nobody");
    eq_(await gu(who["member/member"], [guest.id], "comment"), "ok:1", "a member may share a comment with a guest (default)");
    eq_(await gu(who["member/member"], [guest.id], "edit"), "VALIDATION: Guests can have at most Commenter access in this organisation.", "guest above the client maximum");
    eq_(await gu(who["member/member"], [guest.id], "view"), "ok:1", "guest at view");
    eq_(await gu(who["guest/member"], [guest.id], "view"), "FORBIDDEN: Your organisation doesn't let you share with guests (Settings ▸ Security).", "a guest never shares with a guest");
    await security({ membersShareWithClients: false });
    eq_(await gu(who["member/member"], [guest.id], "view"), "FORBIDDEN: Your organisation doesn't let you share with guests (Settings ▸ Security).", "members may not share with clients when off");
    eq_(await gu(who["admin/member"], [guest.id], "view"), "ok:1", "admins still may");
    await security({ allowGuests: false });
    eq_(await gu(root, [guest.id], "view"), "FORBIDDEN: Your organisation doesn't let you share with guests (Settings ▸ Security).", "guests off for everyone");
    await security({});
    // Two organisations and removed people.
    eq_(await gu(root, [bRoot.id], "view"), "VALIDATION: Someone you picked isn't an active member of this workspace.", "another organisation's person");
    await db.update(users).set({ active: false }).where(eq(users.id, member.id));
    eq_(await gu(root, [member.id], "view"), "VALIDATION: Someone you picked isn't an active member of this workspace.", "deactivated person");
    await db.update(users).set({ active: true, removedAt: new Date() }).where(eq(users.id, member.id));
    eq_(await gu(root, [member.id], "view"), "VALIDATION: Someone you picked isn't an active member of this workspace.", "removed person");
    await db.update(users).set({ active: true, removedAt: null }).where(eq(users.id, member.id));

    // ---- 9. a removed member --------------------------------------------------------------------------------------
    // PIN: pageAccess does not look at users.active or removed_at. Removal is enforced by the session layer
    // (memberships() reads active rows on every request) and by deleting teamspace memberships, which changeMember does.
    const gone = who["member/member"];
    await db.update(users).set({ active: false, removedAt: new Date() }).where(eq(users.id, gone.id));
    eq_(await level({ ...gone, active: false }, plain), "edit", "PIN: with memberships left in place a flagged-removed user still computes edit");
    await db.delete(teamspaceMembers).where(eq(teamspaceMembers.userId, gone.id));
    eq_(await level(gone, plain), null, "removal deletes teamspace memberships: no access");
    s = await share(plain.id, { userId: gone.id }, "view");
    eq_(await level(gone, plain), "view", "PIN: a direct share on a removed person still computes (their sessions are dead, not the share)");
    await unshare(s.id);
    await db.update(users).set({ active: true, removedAt: null }).where(eq(users.id, gone.id));

    // ---- 10. two organisations ------------------------------------------------------------------------------------
    // PIN: same email, one users row per organisation; org A's page is invisible from B whatever B's role.
    const bMember = await person(B.id, "b-member", "member");
    const bPage = await db.insert(pages).values({ workspaceId: B.id, ownerId: bRoot.id, createdBy: bRoot.id, position: "a0", title: "ZZ B page" }).returning().then((r) => r[0]);
    eq_([await level(bRoot, plain), await level(bRoot, mine), await level(bMember, plain)], [null, null, null], "B's owner and member cannot open A's pages");
    eq_([await level(who["owner/owner"], bPage), await level(root, bPage)], [null, null], "A's people cannot open B's page");
    s = await share(plain.id, { userId: bMember.id }, "full");
    eq_(await level(bMember, plain), null, "a share row naming a person of another organisation still gives nothing");
    await unshare(s.id);
    l = await link(plain.id, "view");
    await redeem(l.id, bMember.id);
    eq_(await level(bMember, plain), null, "nor a redeemed link");
    await db.delete(shareLinks).where(eq(shareLinks.id, l.id));
    eq_(await outcome(bMember, "view"), `NOT_FOUND: ${NOT_FOUND}`, "requirePage across organisations is NOT_FOUND");
    const sameEmail = await person(B.id, `o-owner`, "owner", { email: who["owner/owner"].email });
    eq_(await level(sameEmail, plain), null, "the same email in B is a different person with no access to A");
    // 7.6 phase 2: a team principal is read by pageAccess and pageLevels (live team membership).
    const [team] = await db.insert(teams).values({ workspaceId: A.id, name: `ZZ team ${tag}` }).returning();
    await db.insert(teamMembers).values({ teamId: team.id, userId: m0.id });
    const [ts_] = await db.insert(pageShares).values({ pageId: plain.id, teamId: team.id, level: "edit", createdBy: root.id }).returning();
    eq_(await level(m0, plain), "edit", "7.6 phase 2 (was PIN 7, a team share gave nothing): a share to a team gives its members its level");
    await unshare(ts_.id);

    // ---- 11. access gate and Request access: what a person with NO access can learn (PINS, both look like leaks) ----
    // accessGate (the "You need access" screen) and requestAccess answer for any page id in the workspace, a guest included.
    const gate = await accessGate(g0, plain.id);
    eq_(gate, null, "Aman 22 Dec: guest = client: accessGate tells a guest nothing about a page they have no share on");
    const owned = await mk({ title: "owned by root", pageOwnerId: root.id });
    eq_(owned.pageOwnerId, root.id, "setup");
    eq_(await accessGate(g0, owned.id), null, "Aman 22 Dec: guest = client: accessGate gives a guest no owner name");
    eq_(await accessGate(g0, "00000000-0000-4000-8000-000000000000"), null, "accessGate: a missing id is null (so existence is distinguishable)");
    eq_(await accessGate(bMember, owned.id), null, "accessGate: another organisation's page is null");
    await db.update(pages).set({ deletedAt: new Date() }).where(eq(pages.id, owned.id));
    eq_(await accessGate(g0, owned.id), null, "accessGate: a trashed page is null");
    await db.update(pages).set({ deletedAt: null }).where(eq(pages.id, owned.id));
    me = g0;
    const asked = await requestAccess(owned.id, "please");
    eq_(asked.ok, false, "Aman 22 Dec: guest = client: a guest's Request access fails");
    eq_(await requestAccess(owned.id, "again").then((r) => r.ok === false && r.error), "This page doesn't exist.", "Aman 22 Dec: guest = client: and answers as a missing page");
    eq_(await requestAccess("00000000-0000-4000-8000-000000000000", "hi").then((r) => r.ok === false && r.error), "This page doesn't exist.", "a missing id answers the same");
    me = m0;
    eq_(await requestAccess(plain.id, "x").then((r) => r.ok === false && r.error), false, "(a member without access can ask too)");

    // ---- 12. 7.6 phase 2: team shares, teamspace member level, clients (new data only; sections 1 to 11 are untouched) ----
    const sh = (pageId: string, p: Partial<typeof pageShares.$inferInsert>, lv: "view" | "comment" | "edit" | "full", clientActions: ("comment" | "approve" | "forms")[] = []) =>
      db.insert(pageShares).values({ pageId, level: lv, createdBy: root.id, clientActions, ...p }).returning().then((r) => r[0]);
    const agree = async (u: typeof root, pg: { id: string }, want: Lv, what: string) => {
      eq_(await level(u, pg), want, `${what}: pageAccess`);
      eq_((await levelsOf(u))[pg.id], want, `${what}: pageLevels agrees`);
    };
    // team shares
    const tm = who["member/none"], tm2 = who["member/viewer"];
    const [grp] = await db.insert(teams).values({ workspaceId: A.id, name: `ZZ grp ${tag}` }).returning();
    const [grpB] = await db.insert(teams).values({ workspaceId: B.id, name: `ZZ grpB ${tag}` }).returning();
    const ts1 = await sh(plain.id, { teamId: grp.id }, "comment");
    await agree(tm, plain, null, "team share, not a member yet");
    await db.insert(teamMembers).values({ teamId: grp.id, userId: tm.id });
    await agree(tm, plain, "comment", "team share reaches a member");
    eq_(await level(tm2, plain), "view", "a non-member of the team keeps only their own role (viewer)");
    await db.delete(teamMembers).where(eq(teamMembers.userId, tm.id));
    await agree(tm, plain, null, "leaving the team ends the share");
    await db.insert(teamMembers).values({ teamId: grp.id, userId: tm.id });
    const kid = await mk({ title: "team kid", parentId: plain.id });
    await agree(tm, kid, "comment", "a team share is inherited like any share");
    await db.update(pageShares).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(pageShares.id, ts1.id));
    await agree(tm, plain, null, "an expired team share is ignored");
    await db.update(pageShares).set({ expiresAt: null }).where(eq(pageShares.id, ts1.id));
    await db.delete(teams).where(eq(teams.id, grp.id));
    await agree(tm, plain, null, "deleting the team ends the share");
    // another workspace's team gives nothing, even with the user as a member and a share on A's page
    const bm = await person(B.id, "b-team-member", "member");
    await db.insert(teamMembers).values({ teamId: grpB.id, userId: bm.id });
    const tsB = await sh(plain.id, { teamId: grpB.id }, "full");
    // (pageLevels is only ever given the person's own workspace's pages, so this case asks pageAccess, which scopes the page itself.)
    eq_(await level(bm, plain), null, "a team of another workspace gives nothing");
    // and a member of A's team cannot be lifted by a B team: B's team id is not among their A teams
    eq_(await level(tm, plain), null, "a share to B's team does not reach A's people");
    await db.delete(pageShares).where(eq(pageShares.id, tsB.id));

    // teamspace member level (null = today)
    const capTs = await tsRow(A.id, "cap", "open", root.id);
    const capMember = await person(A.id, "cap-member", "member"), capOwner = await person(A.id, "cap-owner", "member"), capViewer = await person(A.id, "cap-viewer", "member");
    await join(capTs.id, capMember.id, "member");
    await join(capTs.id, capOwner.id, "owner");
    await join(capTs.id, capViewer.id, "viewer");
    const inCap = await mk({ title: "in cap", teamspaceId: capTs.id });
    await agree(capMember, inCap, "edit", "member_level null: nothing changes");
    await db.update(teamspaces).set({ memberLevel: "comment" }).where(eq(teamspaces.id, capTs.id));
    await agree(capMember, inCap, "comment", "member_level comment caps a member");
    await agree(capOwner, inCap, "full", "member_level never caps an owner");
    await agree(capViewer, inCap, "view", "member_level never lifts a viewer");
    eq_(await P.requirePage(capMember, inCap.id, "edit").then(() => "ok", (e) => e.code), "FORBIDDEN", "capped member gets FORBIDDEN on an edit");
    eq_(await P.requirePage(capMember, inCap.id, "comment").then(() => "ok", (e) => e.code), "ok", "capped member can comment");
    eq_(await P.requireTeamspace(capMember, capTs.id, "edit").then(() => "ok", (e) => e.code), "FORBIDDEN", "capped member can't create in the teamspace");
    eq_(await P.requireTeamspace(capOwner, capTs.id, "edit").then(() => "ok", (e) => e.code), "ok", "owner still creates");
    await sh(inCap.id, { userId: capMember.id }, "edit");
    await agree(capMember, inCap, "edit", "a direct share still lifts a capped member");
    await db.update(teamspaces).set({ memberLevel: null }).where(eq(teamspaces.id, capTs.id));
    eq_(await P.requireTeamspace(capMember, capTs.id, "edit").then(() => "ok", (e) => e.code), "ok", "cap removed: back to today");

    // clients: a guest with a client company
    const [co] = await db.insert(clientCompanies).values({ workspaceId: A.id, name: `ZZ co ${tag}` }).returning();
    const cl = await person(A.id, "client", "guest", { clientCompanyId: co.id });
    const cl2 = await person(A.id, "client2", "guest", { clientCompanyId: co.id });
    const plainGuest = await person(A.id, "plain-guest", "guest");
    await join(ts.id, cl.id, "member"); // a client in a teamspace gets nothing from it
    await join(ts.id, plainGuest.id, "member");
    await agree(cl, plain, null, "client in a teamspace: no teamspace level");
    await agree(plainGuest, plain, null, "Aman 22 Dec: guest = client: a guest without a company in the same teamspace gets no teamspace level either");
    const cs = await sh(plain.id, { userId: cl.id }, "edit", ["comment"]);
    await agree(cl, plain, "comment", "client's direct share is capped at Comment");
    eq_(await level(cl2, plain), null, "a second client of the company sees nothing");
    await agree(cl, kid, null, "a subpage of a shared page is invisible to a client");
    const kidShare = await sh(kid.id, { userId: cl.id }, "view");
    await agree(cl, kid, "view", "a share on the subpage opens it");
    await agree(cl, plain, "comment", "and does not change the parent");
    await db.delete(pageShares).where(eq(pageShares.id, kidShare.id));
    await security({ clientMaxLevel: "view" });
    await agree(cl, plain, "view", "client maximum below Comment applies");
    await security({});
    const ws_ = await sh(inCap.id, { workspaceWide: true }, "view");
    await agree(cl, inCap, null, "anyone-in-the-workspace share gives a client nothing");
    await db.delete(pageShares).where(eq(pageShares.id, ws_.id));
    // client team (group) share, exact page only
    const [ctm] = await db.insert(teams).values({ workspaceId: A.id, name: `ZZ clients ${tag}`, kind: "clients" }).returning();
    await db.insert(teamMembers).values({ teamId: ctm.id, userId: cl2.id });
    const cts = await sh(locked.id, { teamId: ctm.id }, "view");
    await agree(cl2, locked, "view", "a client team share reaches its client");
    await agree(cl2, child, null, "and not the page's children");
    await db.delete(pageShares).where(eq(pageShares.id, cts.id));
    // tables and rows: never
    const tsh = await sh(table.id, { userId: cl.id }, "view");
    const rsh = await sh(row.id, { userId: cl.id }, "view");
    await agree(cl, table, null, "a table is never open to a client");
    await agree(cl, row, null, "nor a row, even when shared");
    await db.delete(pageShares).where(inArray(pageShares.id, [tsh.id, rsh.id]));
    // link redemption and trash
    const cLink = await link(plain.id, "view");
    await redeem(cLink.id, cl2.id);
    await agree(cl2, plain, null, "a redeemed link gives a client nothing");
    await db.delete(shareLinks).where(eq(shareLinks.id, cLink.id));
    await db.update(pages).set({ deletedAt: new Date() }).where(eq(pages.id, plain.id));
    eq_(await level(cl, plain), null, "a trashed page is closed to a client");
    await db.update(pages).set({ deletedAt: null }).where(eq(pages.id, plain.id));
    eq_(await P.requirePage(cl, kid.id, "view").then(() => "ok", (e) => `${e.code}: ${e.message}`), `NOT_FOUND: ${NOT_FOUND}`, "an unshared page answers a client like a missing one");
    await db.delete(pageShares).where(eq(pageShares.id, cs.id));
    await agree(cl, plain, null, "share removed: nothing");
    // Aman 22 Dec: guest = client: pin 3 changed: a guest without a company is capped like a client
    const pg = await sh(plain.id, { userId: plainGuest.id }, "edit", ["comment"]);
    await agree(plainGuest, plain, "comment", "Aman 22 Dec: guest = client: pin 3: plain guest's direct share is capped at Comment, like a client's");
    await db.delete(pageShares).where(eq(pageShares.id, pg.id));
  } finally {
    const ids = (await db.select({ id: pages.id }).from(pages).where(inArray(pages.workspaceId, [A.id, B.id]))).map((r) => r.id);
    const tsIds = (await db.select({ id: teamspaces.id }).from(teamspaces).where(inArray(teamspaces.workspaceId, [A.id, B.id]))).map((t) => t.id);
    const teamIds = (await db.select({ id: teams.id }).from(teams).where(inArray(teams.workspaceId, [A.id, B.id]))).map((t) => t.id);
    if (ids.length) {
      await db.update(pages).set({ parentId: null }).where(inArray(pages.workspaceId, [A.id, B.id]));
      await db.delete(shareLinks).where(inArray(shareLinks.pageId, ids));
      await db.delete(pageShares).where(inArray(pageShares.pageId, ids));
      await db.delete(pageAccessRequests).where(inArray(pageAccessRequests.pageId, ids));
      await db.delete(notifications).where(inArray(notifications.pageId, ids));
      await db.delete(pages).where(inArray(pages.workspaceId, [A.id, B.id]));
    }
    await db.delete(notifications).where(inArray(notifications.workspaceId, [A.id, B.id]));
    if (teamIds.length) await db.delete(teamMembers).where(inArray(teamMembers.teamId, teamIds));
    if (teamIds.length) await db.delete(teams).where(inArray(teams.id, teamIds));
    if (tsIds.length) await db.delete(teamspaceMembers).where(inArray(teamspaceMembers.teamspaceId, tsIds));
    await db.delete(teamspaces).where(inArray(teamspaces.workspaceId, [A.id, B.id]));
    await db.delete(clientCompanies).where(inArray(clientCompanies.workspaceId, [A.id, B.id]));
    // The 7.6 audit_log trigger refuses deletes unless a workspace purge says so (pbs.purge); harmless before the trigger exists.
    await db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('pbs.purge', 'on', true)`);
      await tx.delete(auditLog).where(inArray(auditLog.workspaceId, [A.id, B.id]));
      await tx.delete(users).where(inArray(users.workspaceId, [A.id, B.id]));
      await tx.delete(workspaces).where(inArray(workspaces.id, [A.id, B.id]));
    });
  }
  console.log(`access-regression: ${cases} pinned cases`);
});
