/*
 * Access-control hardening against Postgres (skipped without DATABASE_URL; run with
 * pnpm exec tsx --env-file=.env --test src/server/authz-hardening.db.test.ts). Own workspaces "ZZ authz", deleted at the end.
 * Each block is an attack that used to work and the legitimate path beside it. Same stubbing as sharing-review.db.test.ts.
 */
import { purgeAuditLog } from "./test-support/purge-audit";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createRequire } from "node:module";
import { eq, inArray } from "drizzle-orm";
import { auditLog, databaseProps, files, notifications, pageShares, pageTemplates, pages, shareLinkRedemptions, shareLinks, teamspaceMembers, teamspaces, users, workspaces } from "./db/schema";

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

test("authz hardening: guests in teamspaces, removed people, restricted titles, home layout, page-less files, send, link levels, templates", { skip, timeout: 120_000 }, async () => {
  const { db } = load<typeof import("./db")>("db/index");
  const pagesMod = load<typeof import("./pages")>("pages");
  const [ws] = await db.insert(workspaces).values({ name: "ZZ authz", settings: { "org.security": { clientMaxLevel: "comment" } } }).returning();
  try {
    const tag = Date.now();
    const person = (name: string, role = "member", extra: Partial<typeof users.$inferInsert> = {}) =>
      db.insert(users).values({ workspaceId: ws.id, email: `${name}-${tag}@example.com`, name, role: role as "member", ...extra }).returning().then((r) => r[0]);
    const [owner, member, guest, admin, outsider] = [await person("owner", "owner"), await person("member"), await person("guest", "guest"), await person("admin", "admin"), await person("outsider")];
    const [ts] = await db.insert(teamspaces).values({ workspaceId: ws.id, name: `ZZ ${tag}`, createdBy: owner.id }).returning();
    const join = (u: typeof owner, role: "owner" | "member" | "viewer" | "guest") => db.insert(teamspaceMembers).values({ teamspaceId: ts.id, userId: u.id, role, sidebarPosition: "a0" });
    await join(owner, "owner");
    await join(member, "member");
    const mk = (v: Partial<typeof pages.$inferInsert>) => db.insert(pages).values({ workspaceId: ws.id, ownerId: owner.id, createdBy: owner.id, position: "a0", title: "ZZ", ...v }).returning().then((r) => r[0]);
    const open = await mk({ title: "open page", teamspaceId: ts.id, ownerId: null, lastEditedBy: owner.id, lastEditedAt: new Date() });
    const secret = await mk({ title: "restricted secret", teamspaceId: ts.id, ownerId: null, accessRestricted: true, lastEditedBy: owner.id, lastEditedAt: new Date() });

    // F3: a guest put in a teamspace never gets more than the client maximum, and never Full.
    await join(guest, "member");
    me = guest;
    assert.equal((await pagesMod.pageAccess(guest, open.id))?.level ?? null, null, "Aman 22 Dec: guest = client: a teamspace gives a guest nothing (was: capped at Can comment)");
    await db.update(teamspaceMembers).set({ role: "owner" }).where(eq(teamspaceMembers.userId, guest.id));
    assert.equal((await pagesMod.pageAccess(guest, open.id))?.level ?? null, null, "Aman 22 Dec: guest = client: an owner row gives nothing either");
    assert.equal((await pagesMod.pageAccess(guest, secret.id))?.level ?? null, null, "and Full no longer keeps restricted pages open");
    await assert.rejects(pagesMod.requireTeamspace(guest, ts.id, "edit"), /view this teamspace but not edit/);
    await db.update(workspaces).set({ settings: { "org.security": { clientMaxLevel: "edit" } } }).where(eq(workspaces.id, ws.id));
    assert.equal((await pagesMod.pageAccess(guest, open.id))?.level ?? null, null, "Aman 22 Dec: guest = client: even with the client maximum at edit, a teamspace gives a guest nothing");
    await db.update(workspaces).set({ settings: { "org.security": { clientMaxLevel: "comment", membersShareWithClients: false } } }).where(eq(workspaces.id, ws.id));
    await db.update(teamspaceMembers).set({ role: "member" }).where(eq(teamspaceMembers.userId, guest.id));
    const actions = load<typeof import("./actions")>("actions");
    const members = load<typeof import("./member-actions")>("member-actions");
    await db.delete(teamspaceMembers).where(eq(teamspaceMembers.userId, guest.id));
    me = member;
    await db.update(teamspaceMembers).set({ role: "owner" }).where(eq(teamspaceMembers.userId, member.id)); // a teamspace owner, not an org admin
    await join(admin, "member"); // setTeamspaceMember needs the caller in the teamspace; manage rights come from the org role
    const refused = await actions.addTeamspaceMember(ts.id, guest.id);
    assert.equal(refused.ok, false, "members can't add guests when only admins may share with clients");
    me = admin;
    assert.equal((await actions.addTeamspaceMember(ts.id, guest.id)).ok, true, "an admin can");
    const ownerTry = await members.setTeamspaceMember(ts.id, guest.id, { role: "owner" });
    assert.deepEqual([ownerTry.ok, (ownerTry as { error?: string }).error], [false, "Guests can't be teamspace owners."]);
    await db.update(teamspaceMembers).set({ role: "member" }).where(eq(teamspaceMembers.userId, member.id));
    await db.delete(teamspaceMembers).where(eq(teamspaceMembers.userId, guest.id));
    await db.update(workspaces).set({ settings: {} }).where(eq(workspaces.id, ws.id));

    // F4: a removed person comes back only through an admin.
    const org = load<typeof import("./org")>("org");
    const gone = await person("gone", "member", { active: false, removedAt: new Date() });
    const input = { emails: [gone.email], role: "member" as const, teamIds: [], teamspaceIds: [] };
    await db.update(workspaces).set({ settings: { "org.security": { invite: "members" } } }).where(eq(workspaces.id, ws.id));
    assert.equal((await org.inviteInto(member, input, db))[0].status, "deactivated", "a member can't bring back a removed person");
    assert.equal((await db.select().from(users).where(eq(users.id, gone.id)))[0].active, false);
    assert.equal((await org.inviteInto(admin, input, db))[0].status, "invited", "an admin can");
    const ownerGone = await person("owner-gone", "owner", { active: false, removedAt: new Date() });
    assert.equal((await org.inviteInto(admin, { ...input, emails: [ownerGone.email] }, db))[0].status, "deactivated", "an owner row only by an owner");
    await db.update(workspaces).set({ settings: {} }).where(eq(workspaces.id, ws.id));

    // F5: restricted titles stay out of the teamspace overview, a person's recent pages and Trash.
    const titles = (rows: { title: string }[]) => rows.map((r) => r.title);
    const ov = await pagesMod.getTeamspaceOverview(member, ts.id);
    assert.ok(titles(ov.pages).includes("open page"));
    assert.ok(!titles(ov.pages).includes("restricted secret") && !titles(ov.recent).includes("restricted secret"));
    const sharedOv = await pagesMod.getTeamspaceOverview(owner, ts.id);
    assert.ok(titles(sharedOv.pages).includes("restricted secret"), "the owner (Full access) still sees it");
    const prof = await pagesMod.getPersonProfile(member, owner.id);
    assert.ok(titles(prof!.recent).includes("open page") && !titles(prof!.recent).includes("restricted secret"));
    await db.update(pages).set({ deletedAt: new Date(), deletedBy: owner.id }).where(eq(pages.id, secret.id));
    await db.update(pages).set({ trashRootId: secret.id }).where(eq(pages.id, secret.id));
    assert.ok(!titles(await pagesMod.listTrash(member)).includes("restricted secret"));
    assert.ok(titles(await pagesMod.listTrash(owner)).includes("restricted secret"));

    // F6: only admins set the workspace home layout.
    const home = load<typeof import("./home-actions")>("home-actions");
    me = member;
    assert.equal((await home.saveWorkspaceHomeLayout(null)).ok, false);
    me = admin;
    assert.equal((await home.saveWorkspaceHomeLayout(null)).ok, true);

    // F7: a page-less file is its uploader's, unless something everyone sees shows it.
    const filesMod = load<typeof import("./files")>("files");
    const file = (createdBy: string) => db.insert(files).values({ workspaceId: ws.id, pageId: null, name: "a.png", mime: "image/png", size: 1, storageKey: `zz/${tag}/${createdBy}`, createdBy }).returning().then((r) => r[0]);
    const f1 = await file(owner.id);
    await assert.rejects(filesMod.requireFile(member, f1.id), /can't open it/);
    assert.equal((await filesMod.requireFile(owner, f1.id)).id, f1.id);
    await db.update(users).set({ settings: { avatarUrl: `/api/files/${f1.id}` } }).where(eq(users.id, owner.id));
    assert.equal((await filesMod.requireFile(member, f1.id)).id, f1.id, "a colleague's profile photo");
    const f2 = await file(owner.id);
    await assert.rejects(filesMod.requireFile(member, f2.id), /can't open it/);
    await db.update(teamspaces).set({ iconUrl: `/api/files/${f2.id}` }).where(eq(teamspaces.id, ts.id));
    assert.equal((await filesMod.requireFile(member, f2.id)).id, f2.id, "an open teamspace's icon");
    await db.update(teamspaces).set({ iconUrl: null }).where(eq(teamspaces.id, ts.id));
    await assert.rejects(filesMod.requireFile(outsider, f2.id), /can't open it/);
    const f3 = await file(owner.id);
    await db.update(workspaces).set({ settings: { org: { logoUrl: `/api/files/${f3.id}` } } }).where(eq(workspaces.id, ws.id));
    assert.equal((await filesMod.requireFile(outsider, f3.id)).id, f3.id, "the organisation logo");
    const f4 = await file(owner.id);
    const cover = await mk({ title: "covered", teamspaceId: ts.id, ownerId: null, coverUrl: `/api/files/${f4.id}`, accessRestricted: true });
    await assert.rejects(filesMod.requireFile(member, f4.id), /can't open it/, "a cover on a page they can't open");
    await db.update(pages).set({ accessRestricted: false }).where(eq(pages.id, cover.id));
    assert.equal((await filesMod.requireFile(member, f4.id)).id, f4.id, "a cover on a page they can open");

    // F8: send needs download rights; guests don't send outside or see emails; the people list needs share rights.
    const send = load<typeof import("./send-actions")>("send-actions");
    const share = load<typeof import("./share-actions")>("share-actions");
    const page = await mk({ title: "sendable", teamspaceId: ts.id, ownerId: null });
    me = member;
    assert.equal((await send.getSendContext({ pageId: page.id })).ok, true);
    await db.update(pages).set({ viewersCanDownload: false }).where(eq(pages.id, page.id));
    await db.insert(pageShares).values({ pageId: page.id, userId: outsider.id, level: "view", createdBy: owner.id });
    me = outsider;
    const noDl = await send.getSendContext({ pageId: page.id });
    assert.equal(noDl.ok, false, "a viewer can't send when download is off");
    me = member;
    assert.equal((await send.getSendContext({ pageId: page.id })).ok, true, "an editor still can");
    await db.update(pages).set({ viewersCanDownload: true }).where(eq(pages.id, page.id));
    await db.update(workspaces).set({ settings: { "org.security": { allowGuests: true, clientMaxLevel: "edit" } } }).where(eq(workspaces.id, ws.id));
    await join(guest, "member");
    me = guest;
    const gctx = await send.getSendContext({ pageId: page.id });
    // Aman 22 Dec: guest = client. A guest in a teamspace can't open its pages, and a client sends nothing at all (was: names, not emails).
    assert.equal(gctx.ok, false, "a guest sends nothing");
    const out = await send.sendItem({ target: { pageId: page.id }, to: ["somebody@elsewhere.example"], access: "link", via: "mail" });
    assert.equal(out.ok, false);
    const st = await share.getShareState(page.id);
    assert.ok(!st.ok || (st.data.people.length === 0 && st.data.teamspaces.length === 0), "Aman 22 Dec: someone who can't share (a guest with no share) doesn't get the directory");
    me = owner;
    const stOwner = await share.getShareState(page.id);
    assert.ok(stOwner.ok && stOwner.data.people.length > 0 && stOwner.data.teamspaces.length > 0);
    await db.delete(teamspaceMembers).where(eq(teamspaceMembers.userId, guest.id));
    await db.update(workspaces).set({ settings: {} }).where(eq(workspaces.id, ws.id));

    // F13: raising a link's level drops past openers; lowering keeps them.
    me = owner;
    const linked = await mk({ title: "linked", teamspaceId: ts.id, ownerId: null });
    assert.equal((await share.setGeneralAccess(linked.id, { level: "view", expiresOn: null })).ok, true);
    const [link] = await db.select().from(shareLinks).where(eq(shareLinks.pageId, linked.id));
    await db.insert(shareLinkRedemptions).values({ linkId: link.id, userId: outsider.id });
    const redeemed = async () => (await db.select().from(shareLinkRedemptions).where(eq(shareLinkRedemptions.linkId, link.id))).length;
    await share.setGeneralAccess(linked.id, { level: "view", expiresOn: null });
    assert.equal(await redeemed(), 1, "same level keeps them");
    await share.setGeneralAccess(linked.id, { level: "edit", expiresOn: null });
    assert.equal(await redeemed(), 0, "raised: they must re-open the link");
    await db.insert(shareLinkRedemptions).values({ linkId: link.id, userId: outsider.id });
    await share.setGeneralAccess(linked.id, { level: "comment", expiresOn: null });
    assert.equal(await redeemed(), 1, "lowered: they keep their (now lower) access");

    // F9: copying an inline table needs download rights on it, not just view.
    const linkedView = load<typeof import("./linked-view-actions")>("linked-view-actions");
    const host = await mk({ title: "host", teamspaceId: null });
    const src = await mk({ title: "inline src", kind: "database", teamspaceId: null, props: { inline: true, block: "orig" }, viewersCanDownload: false });
    await db.insert(databaseProps).values({ databasePageId: src.id, name: "Name", type: "title", position: "a0" });
    await db.insert(pageShares).values([{ pageId: host.id, userId: outsider.id, level: "edit", createdBy: owner.id }, { pageId: src.id, userId: outsider.id, level: "view", createdBy: owner.id }]);
    me = outsider;
    const claim = () => linkedView.claimInlineDatabase({ databaseId: src.id, hostPageId: host.id, blockId: "copy", original: true });
    assert.equal((await claim()).ok, false, "view-only with download off can't copy");
    await db.update(pages).set({ viewersCanDownload: true }).where(eq(pages.id, src.id));
    assert.equal((await claim()).ok, true, "with download on it still works");

    // F14: templates are renamed by their maker or an admin; activity hides who submitted it.
    const tools = load<typeof import("./page-tools")>("page-tools");
    const [tpl] = await db.insert(pageTemplates).values({ workspaceId: ws.id, name: "ZZ tpl", content: [], createdBy: owner.id }).returning();
    me = member;
    assert.equal((await tools.renamePageTemplate(tpl.id, "Hijack")).ok, false);
    me = owner;
    assert.equal((await tools.renamePageTemplate(tpl.id, "Mine")).ok, true);
    me = admin;
    assert.equal((await tools.renamePageTemplate(tpl.id, "Admin")).ok, true);
    assert.equal((await db.select().from(pageTemplates).where(eq(pageTemplates.id, tpl.id)))[0].name, "Admin");

    await db.insert(auditLog).values({ workspaceId: ws.id, pageId: page.id, action: "form.submit", detail: { ipHash: "abc", userAgent: "UA", formTitle: "F" } });
    const analytics = load<typeof import("./analytics")>("analytics");
    const memberView = await analytics.pageActivity(member, page.id, {});
    const hit = (r: typeof memberView) => r.events.find((e) => e.detail.formTitle === "F")!;
    assert.deepEqual([hit(memberView).detail.ipHash, hit(memberView).detail.userAgent], [undefined, undefined]);
    assert.equal(hit(await analytics.pageActivity(admin, page.id, {})).detail.ipHash, "abc");

    // F14: a pasted Reckon project is only read if one of this organisation's teamspaces is linked to it.
    const components = load<typeof import("./component-actions")>("component-actions");
    me = member;
    const stranger = await components.loadReckon({ teamspaceId: null, project: "11111111-1111-4111-8111-111111111111" });
    assert.deepEqual([stranger.ok, (stranger as { error?: string }).error], [false, "Reckon has no such project."]);

    // F14: a relation can only pair with a relation column of the related table.
    const dbActions = load<typeof import("./database-actions")>("database-actions");
    me = owner;
    const table = (title: string) => mk({ title, kind: "database", teamspaceId: null });
    const [t1, t2, t3] = [await table("t1"), await table("t2"), await table("t3")];
    for (const t of [t1, t2, t3]) await db.insert(databaseProps).values({ databasePageId: t.id, name: "Name", type: "title", position: "a0" });
    const [foreign] = await db.insert(databaseProps).values({ databasePageId: t3.id, name: "Foreign", type: "relation", config: { relation: { databaseId: t3.id, pairedPropId: null } }, position: "a1" }).returning();
    const bad = await dbActions.addProp(t1.id, { name: "Rel", type: "relation", config: { relation: { databaseId: t2.id, pairedPropId: foreign.id, limit: null } } });
    assert.deepEqual([bad.ok, (bad as { error?: string }).error], [false, "That paired column isn't in the related table."], "a paired column of an unrelated table is refused");
    assert.equal(((await db.select().from(databaseProps).where(eq(databaseProps.id, foreign.id)))[0].config as { relation?: { databaseId?: string } })?.relation?.databaseId, t3.id, "and left untouched");
    const good = await dbActions.addProp(t1.id, { name: "Rel", type: "relation", config: { relation: { databaseId: t2.id, pairedPropId: "auto", limit: null } } });
    assert.equal(good.ok, true, JSON.stringify(good));
  } finally {
    const ids = (await db.select({ id: pages.id }).from(pages).where(eq(pages.workspaceId, ws.id))).map((r) => r.id);
    const tsIds = (await db.select({ id: teamspaces.id }).from(teamspaces).where(eq(teamspaces.workspaceId, ws.id))).map((t) => t.id);
    if (ids.length) {
      await db.update(pages).set({ parentId: null }).where(eq(pages.workspaceId, ws.id));
      await db.delete(shareLinks).where(inArray(shareLinks.pageId, ids));
      await db.delete(pageShares).where(inArray(pageShares.pageId, ids));
      await db.delete(databaseProps).where(inArray(databaseProps.databasePageId, ids));
      await db.delete(pages).where(eq(pages.workspaceId, ws.id));
    }
    await db.delete(notifications).where(eq(notifications.workspaceId, ws.id));
    await purgeAuditLog(db, [ws.id]);
    await db.delete(files).where(eq(files.workspaceId, ws.id));
    await db.delete(pageTemplates).where(eq(pageTemplates.workspaceId, ws.id));
    if (tsIds.length) await db.delete(teamspaceMembers).where(inArray(teamspaceMembers.teamspaceId, tsIds));
    await db.delete(teamspaces).where(eq(teamspaces.workspaceId, ws.id));
    await db.delete(users).where(eq(users.workspaceId, ws.id));
    await db.delete(workspaces).where(eq(workspaces.id, ws.id));
  }
});
