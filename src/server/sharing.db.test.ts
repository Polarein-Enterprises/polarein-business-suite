/*
 * 7.1 Google-style sharing against Postgres (skipped without DATABASE_URL;
 * pnpm exec tsx --env-file=.env --test src/server/sharing.db.test.ts). The permission matrix: role x general access x action,
 * with expiry, the download/copy and editors-can-share settings, transfer ownership, request access and Make a copy.
 * Runs in its own workspace ("ZZ sharing"), deleted at the end (cascade); no email is configured, so nobody is emailed.
 * Server actions read the signed-in person from src/server/session, which is stubbed here to `me`.
 */
import { purgeAuditLog } from "./test-support/purge-audit";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createRequire } from "node:module";
import { eq, inArray } from "drizzle-orm";
import { auditLog, shareLinkRedemptions, notifications, pageAccessRequests, pageShares, pages, shareLinks, users, workspaces } from "./db/schema";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());

const skip = !process.env.DATABASE_URL;
// No import.meta here on purpose: it would make tsx load this file as ESM, where the require cache below is not used.
const req = createRequire(`${process.cwd()}/src/server/x.ts`);
const stub = (id: string, exports: object) => {
  const f = id.startsWith(".") ? `${process.cwd()}/src/server/${id.slice(2)}.ts` : req.resolve(id);
  req.cache[f] = { id: f, filename: f, loaded: true, exports } as never;
};
const load = <T,>(m: string) => req(`${process.cwd()}/src/server/${m}.ts`) as T;
let me: typeof users.$inferSelect;
stub("server-only", {});
stub("next/cache", { revalidatePath: () => {} });
stub("./session", { getCurrentUser: async () => me, getSignedInUser: async () => me });

test("against the database: role x general access x action, expiry, settings, transfer, request access, copy", { skip }, async () => {
  const { db, schema } = load<typeof import("./db")>("db/index");
  const { pageAccess, requireDownload, requireSharer } = load<typeof import("./pages")>("pages");
  const { invite, setShare, setGeneral } = load<typeof import("./share-actions")>("share-actions");
  const { setShareSettings, transferOwnership, requestAccess, resolveRequest } = load<typeof import("./access-actions")>("access-actions");
  const { makeCopy } = load<typeof import("./copy-actions")>("copy-actions");
  const [ws] = await db.insert(workspaces).values({ name: "ZZ sharing" }).returning();
  try {
    const tag = Date.now();
    const person = (name: string, role = "member") => db.insert(users).values({ workspaceId: ws.id, email: `${name}-${tag}@example.com`, name, role: role as "member" }).returning().then((r) => r[0]);
    const [owner, editor, commenter, viewer, stranger, guest, expiring] = [await person("owner"), await person("editor"), await person("commenter"), await person("viewer"), await person("stranger"), await person("guest", "guest"), await person("expiring")];
    const [page] = await db.insert(pages).values({ workspaceId: ws.id, ownerId: owner.id, createdBy: owner.id, title: "ZZ shared", position: "a0" }).returning();
    const level = async (u: typeof owner) => (await pageAccess(u, page.id))?.level ?? null;

    // Restricted: only the owner.
    assert.deepEqual([await level(owner), await level(stranger), await level(guest)], ["full", null, null]);

    // Roles per person, shared by the owner.
    me = owner;
    for (const [u, l] of [[editor, "edit"], [commenter, "comment"], [viewer, "view"]] as const) assert.equal((await invite(page.id, { principals: [{ kind: "user", id: u.id }], level: l })).ok, true);
    assert.deepEqual([await level(editor), await level(commenter), await level(viewer)], ["edit", "comment", "view"]);

    // Editors can't share until the page allows it; commenters and viewers never can.
    const sharer = async (u: typeof owner) => requireSharer(u, page.id).then(() => true, () => false);
    assert.deepEqual([await sharer(owner), await sharer(editor), await sharer(commenter), await sharer(viewer)], [true, false, false, false]);
    assert.equal((await setShareSettings(page.id, { editorsCanShare: true })).ok, true);
    assert.equal(await sharer(editor), true);
    me = editor;
    assert.equal((await invite(page.id, { principals: [{ kind: "user", id: stranger.id }], level: "view" })).ok, true);
    assert.equal(await level(stranger), "view");
    // An editor who may share can't hand out Full access, change the editor-can-share setting, or touch the owner.
    assert.equal((await invite(page.id, { principals: [{ kind: "user", id: stranger.id }], level: "full" })).ok, false);
    assert.equal((await setShareSettings(page.id, { editorsCanShare: false })).ok, false);
    assert.equal((await invite(page.id, { principals: [{ kind: "user", id: owner.id }], level: "view" })).ok, false);
    me = owner;
    assert.equal((await setShareSettings(page.id, { editorsCanShare: false })).ok, true);
    assert.equal(await sharer(editor), false);

    // Expiry: Viewer and Commenter shares end by themselves; Editors never expire (and can't be given an end date).
    const [ex] = await db.insert(pageShares).values({ pageId: page.id, userId: expiring.id, level: "view", createdBy: owner.id, expiresAt: new Date(Date.now() + 3_600_000) }).returning();
    assert.equal(await level(expiring), "view");
    await db.update(pageShares).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(pageShares.id, ex.id));
    assert.equal(await level(expiring), null);
    assert.equal((await invite(page.id, { principals: [{ kind: "user", id: expiring.id }], level: "edit", expiresOn: "2999-01-01" })).ok, false);
    assert.equal((await invite(page.id, { principals: [{ kind: "user", id: expiring.id }], level: "comment", expiresOn: "2000-01-01" })).ok, false);

    // General access: anyone in the workspace (not guests), each at its own role; Restricted takes it away.
    const fresh = (await db.insert(users).values({ workspaceId: ws.id, email: `fresh-${tag}@example.com`, name: "fresh", role: "member" }).returning())[0];
    assert.equal((await setGeneral(page.id, { mode: "workspace", level: "comment" })).ok, true);
    assert.deepEqual([await level(fresh), await level(guest), await level(viewer)], ["comment", null, "comment"]); // a person gets the highest of what they have: the viewer is lifted, nobody is lowered
    assert.equal(await level(editor), "edit");
    await setGeneral(page.id, { mode: "restricted" });
    assert.equal(await level(fresh), null);

    // Anyone with the link: signed-in members get the link's level on the page, Editor included; revoked or ended links give nothing.
    assert.equal((await setGeneral(page.id, { mode: "link", level: "edit" })).ok, true);
    // The link lifts only people who opened it with its token (/s/<token> records that); the page id alone gives nothing.
    assert.deepEqual([await level(fresh), await level(guest)], [null, null]);
    const [live] = await db.select().from(shareLinks).where(eq(shareLinks.pageId, page.id));
    await db.insert(shareLinkRedemptions).values([{ linkId: live.id, userId: fresh.id }, { linkId: live.id, userId: guest.id }]);
    const guestLevel = await level(guest);
    assert.equal(await level(fresh), "edit");
    assert.equal(guestLevel === null || guestLevel === "view" || guestLevel === "comment", true); // a guest never gets more than the client maximum
    await db.update(shareLinks).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(shareLinks.pageId, page.id));
    assert.equal(await level(fresh), null);
    await setGeneral(page.id, { mode: "link", level: "view" });
    assert.equal(await level(fresh), null); // a new link needs its own redemption
    const [live2] = (await db.select().from(shareLinks).where(eq(shareLinks.pageId, page.id))).filter((l) => !l.revokedAt && l.id !== live.id);
    await db.insert(shareLinkRedemptions).values({ linkId: live2.id, userId: fresh.id });
    assert.equal(await level(fresh), "view");
    await setGeneral(page.id, { mode: "restricted" });
    assert.equal(await level(fresh), null);
    assert.equal((await db.select().from(shareLinks).where(eq(shareLinks.pageId, page.id))).filter((l) => !l.revokedAt && (!l.expiresAt || l.expiresAt > new Date())).length, 0);

    // Download, print and copy: Editors always; Viewers and Commenters only while the page allows it.
    const dl = async (u: typeof owner) => requireDownload(u, page.id).then(() => true, () => false);
    assert.deepEqual([await dl(editor), await dl(commenter), await dl(viewer), await dl(stranger)], [true, true, true, true]);
    await setShareSettings(page.id, { viewersCanDownload: false });
    assert.deepEqual([await dl(owner), await dl(editor), await dl(commenter), await dl(viewer)], [true, true, false, false]);
    me = viewer;
    assert.equal((await makeCopy(page.id, { title: "Copy of x", destination: { parentId: null, teamspaceId: null }, includeSubpages: true, includeComments: true, shareWithSame: false })).ok, false);
    me = owner;
    await setShareSettings(page.id, { viewersCanDownload: true });

    // Make a copy: the copier owns it, no sharing unless asked, "same people" carries roles over.
    me = viewer;
    const mine = await makeCopy(page.id, { title: "Copy of ZZ shared", destination: { parentId: null, teamspaceId: null }, includeSubpages: false, includeComments: false, shareWithSame: false });
    assert.equal(mine.ok, true);
    const copyId = (mine as { data: string }).data;
    const [copy] = await db.select().from(pages).where(eq(pages.id, copyId));
    assert.deepEqual([copy.title, copy.ownerId, copy.createdBy], ["Copy of ZZ shared", viewer.id, viewer.id]);
    assert.equal((await db.select().from(pageShares).where(eq(pageShares.pageId, copyId))).length, 0);
    assert.equal(await level(owner), "full"); // the original is untouched
    me = owner;
    const same = await makeCopy(page.id, { title: "Same people", destination: { parentId: null, teamspaceId: null }, includeSubpages: true, includeComments: true, shareWithSame: true });
    const sameShares = await db.select().from(pageShares).where(eq(pageShares.pageId, (same as { data: string }).data));
    assert.deepEqual(sameShares.map((s) => s.level).sort(), ["comment", "edit", "view", "view"]); // editor, commenter, viewer, stranger (the owner owns the copy; the ended share stays behind)

    // Transfer ownership: only the owner; the new owner gets Full access, the old owner stays Editor.
    me = editor;
    assert.equal((await transferOwnership(page.id, editor.id)).ok, false);
    me = owner;
    assert.equal((await transferOwnership(page.id, guest.id)).ok, false);
    assert.equal((await transferOwnership(page.id, editor.id)).ok, true);
    const [moved] = await db.select().from(pages).where(eq(pages.id, page.id));
    assert.equal(moved.ownerId, editor.id);
    assert.deepEqual([await level(editor), await level(owner)], ["full", "edit"]);
    me = owner;
    assert.equal((await transferOwnership(page.id, owner.id)).ok, false); // no longer the owner

    // Request access: someone with no access asks; the owner gets an Inbox request; approving as Commenter creates the share.
    const lost = await person("lost");
    me = lost;
    assert.equal(await level(lost), null);
    assert.equal((await requestAccess(page.id, "please")).ok, true);
    assert.equal((await requestAccess(page.id, "again")).ok, false);
    const asks = await db.select().from(notifications).where(eq(notifications.kind, "access_request"));
    const mineAsk = asks.filter((n) => n.pageId === page.id);
    assert.equal(mineAsk.some((n) => n.userId === editor.id), true); // the new owner
    me = viewer;
    const [pending] = await db.select().from(pageAccessRequests).where(eq(pageAccessRequests.userId, lost.id));
    assert.equal((await resolveRequest(pending.id, "comment")).ok, false); // a viewer can't answer it
    me = editor;
    assert.equal((await resolveRequest(pending.id, "comment")).ok, true);
    assert.equal(await level(lost), "comment");
    assert.equal((await resolveRequest(pending.id, "view")).ok, false); // already answered

    // Removing access: the person is out at once.
    me = editor;
    const [vShare] = await db.select().from(pageShares).where(eq(pageShares.userId, viewer.id));
    assert.equal((await setShare(page.id, vShare.id, null)).ok, true);
    assert.equal(await level(viewer), null);
  } finally {
    const ids = (await db.select({ id: pages.id }).from(pages).where(eq(pages.workspaceId, ws.id))).map((r) => r.id);
    if (ids.length) {
      await db.update(pages).set({ parentId: null }).where(eq(pages.workspaceId, ws.id));
      await db.delete(pageShares).where(inArray(pageShares.pageId, ids));
      await db.delete(schema.pageAccessRequests).where(inArray(schema.pageAccessRequests.pageId, ids));
      await db.delete(notifications).where(inArray(notifications.pageId, ids));
      await db.delete(pages).where(eq(pages.workspaceId, ws.id));
    }
    await purgeAuditLog(db, [ws.id]);
    await db.delete(users).where(eq(users.workspaceId, ws.id));
    await db.delete(workspaces).where(eq(workspaces.id, ws.id));
  }
});
