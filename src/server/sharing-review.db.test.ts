/*
 * 7.1 security-review fixes against Postgres (skipped without DATABASE_URL;
 * pnpm exec tsx --env-file=.env --test src/server/sharing-review.db.test.ts). Own workspace "ZZ sharing review", deleted at the end.
 * Same stubbing as sharing.db.test.ts (no import.meta, so tsx loads this as CJS and the require cache stubs hold).
 */
import { purgeAuditLog } from "./test-support/purge-audit";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createRequire } from "node:module";
import { eq, inArray } from "drizzle-orm";
import { auditLog, databaseProps, notifications, pageAccessRequests, pageShares, pages, teamspaceMembers, teamspaces, users, workspaces } from "./db/schema";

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
stub("next/cache", { revalidatePath: () => {} });
stub("./session", { getCurrentUser: async () => me, getSignedInUser: async () => me });

test("security review fixes: copy and export prune what the copier can't open, row copies need table edit, transfer needs Full, grant policy, one general-access mode", { skip }, async () => {
  const { db } = load<typeof import("./db")>("db/index");
  const { pageAccess } = load<typeof import("./pages")>("pages");
  const { invite, setGeneral, setGeneralAccess } = load<typeof import("./share-actions")>("share-actions");
  const { setShareSettings, transferOwnership, requestAccess, resolveRequest } = load<typeof import("./access-actions")>("access-actions");
  const { makeCopy } = load<typeof import("./copy-actions")>("copy-actions");
  const { pruneToViewable } = load<typeof import("./relations")>("relations");
  const [ws] = await db.insert(workspaces).values({ name: "ZZ sharing review" }).returning();
  try {
    const tag = Date.now();
    const person = (name: string, role = "member", active = true) => db.insert(users).values({ workspaceId: ws.id, email: `${name}-${tag}@example.com`, name, role: role as "member", active }).returning().then((r) => r[0]);
    const [owner, viewer, rowEditor, guest, creator, other] = [await person("owner"), await person("viewer"), await person("roweditor"), await person("guest", "guest"), await person("creator"), await person("other")];
    const mk = (v: Partial<typeof pages.$inferInsert>) => db.insert(pages).values({ workspaceId: ws.id, ownerId: owner.id, createdBy: owner.id, position: "a0", title: "ZZ", ...v }).returning().then((r) => r[0]);
    const share = (pageId: string, userId: string, level: "view" | "comment" | "edit" | "full") => db.insert(pageShares).values({ pageId, userId, level, createdBy: owner.id });
    const copyOf = (id: string, o: Partial<Parameters<typeof makeCopy>[1]> = {}) => makeCopy(id, { title: "Copy", destination: { parentId: null, teamspaceId: null }, includeSubpages: true, includeComments: false, shareWithSame: false, ...o });
    const treeOf = async (rootId: string) => (await db.select({ title: pages.title }).from(pages).where(eq(pages.parentId, rootId))).map((r) => r.title).sort();

    // HIGH 1: a copy and an export leave out every page (and its branch) the copier can't open.
    const root = await mk({ title: "root" });
    const open = await mk({ title: "open", parentId: root.id });
    const secret = await mk({ title: "secret", parentId: root.id, accessRestricted: true });
    const deep = await mk({ title: "under-secret", parentId: secret.id });
    const openKid = await mk({ title: "open-kid", parentId: open.id });
    await share(root.id, viewer.id, "view");
    const kept = await pruneToViewable(viewer, [root, open, secret, deep, openKid].map((p) => ({ id: p.id, parentId: p.parentId })), root.id);
    assert.deepEqual([...kept].sort(), [root.id, open.id, openKid.id].sort());
    me = viewer;
    const r1 = await copyOf(root.id);
    assert.equal(r1.ok, true);
    const c1 = (r1 as { data: string }).data;
    assert.deepEqual(await treeOf(c1), ["open"]);
    assert.equal((await db.select().from(pages).where(eq(pages.title, "under-secret"))).length, 1); // only the original
    // Includes the viewer's own full share on nothing secret: no Full share was created for a page they couldn't see.
    assert.equal((await db.select().from(pageShares).where(eq(pageShares.userId, viewer.id))).filter((s) => s.level === "full").length, 0);
    // Without subpages only the page itself is copied.
    const r2 = await copyOf(root.id, { includeSubpages: false });
    assert.deepEqual(await treeOf((r2 as { data: string }).data), []);

    // HIGH 2: copying a row needs Can edit on its table; a row-only edit share isn't enough.
    const table = await mk({ title: "table", kind: "database" });
    const row = await mk({ title: "row", parentId: table.id });
    await db.insert(databaseProps).values({ databasePageId: table.id, name: "Name", type: "title", options: [], config: {}, position: "a0" }).onConflictDoNothing();
    await share(table.id, rowEditor.id, "view");
    await share(row.id, rowEditor.id, "edit");
    me = rowEditor;
    assert.equal((await pageAccess(rowEditor, row.id))?.level, "edit");
    assert.equal((await copyOf(row.id)).ok, false);
    assert.equal((await db.select().from(pages).where(eq(pages.parentId, table.id))).length, 1);
    await db.update(pageShares).set({ level: "edit" }).where(eq(pageShares.pageId, table.id));
    assert.equal((await copyOf(row.id)).ok, true);

    // LOW: a row follows its table's "editors can share" (and can't set its own); settings {} is a no-op.
    me = owner;
    assert.equal((await setShareSettings(table.id, { editorsCanShare: true })).ok, true);
    assert.equal((await pageAccess(rowEditor, row.id))?.editorsCanShare, true);
    assert.equal((await setShareSettings(row.id, { editorsCanShare: false })).ok, false);
    assert.equal((await setShareSettings(root.id, {})).ok, true);

    // MEDIUM 4: a teamspace page's creator who was demoted can't transfer it, and a transfer doesn't upgrade the old owner.
    const [ts] = await db.insert(teamspaces).values({ workspaceId: ws.id, name: "ZZ ts", createdBy: owner.id }).returning();
    await db.insert(teamspaceMembers).values({ teamspaceId: ts.id, userId: owner.id, role: "owner", sidebarPosition: "a0" });
    const tp = await mk({ teamspaceId: ts.id, ownerId: null, createdBy: creator.id, title: "ts page" });
    await share(tp.id, creator.id, "view"); // demoted creator
    me = creator;
    assert.equal((await transferOwnership(tp.id, other.id)).ok, false);
    me = owner;
    assert.equal((await transferOwnership(tp.id, other.id)).ok, true);
    assert.equal((await pageAccess(creator, tp.id))?.level, "view"); // kept at view, not made Editor

    // MEDIUM 5: request access only reaches people who can really share; guests and inactive people are refused server-side.
    const asker = await person("asker");
    me = asker;
    assert.equal((await requestAccess(tp.id, "hi")).ok, true);
    const told = (await db.select().from(notifications).where(eq(notifications.pageId, tp.id))).filter((n) => n.kind === "access_request").map((n) => n.userId);
    assert.equal(told.includes(creator.id), false); // demoted creator isn't told the page exists
    assert.equal(told.includes(other.id), true);
    me = owner;
    // Org policy: guests allowed but over the client maximum (comment) is refused; with guests off it is refused outright.
    assert.equal((await invite(root.id, { principals: [{ kind: "user", id: guest.id }], level: "edit" })).ok, false);
    await db.update(workspaces).set({ settings: { "org.security": { allowGuests: false } } }).where(eq(workspaces.id, ws.id));
    assert.equal((await invite(root.id, { principals: [{ kind: "user", id: guest.id }], level: "view" })).ok, false);
    await db.update(workspaces).set({ settings: {} }).where(eq(workspaces.id, ws.id));
    const ghost = await person("ghost", "member", false);
    assert.equal((await invite(root.id, { principals: [{ kind: "user", id: ghost.id }], level: "view" })).ok, false);
    const [pending] = await db.select().from(pageAccessRequests).where(eq(pageAccessRequests.userId, asker.id));
    await db.update(users).set({ active: false }).where(eq(users.id, asker.id));
    me = other;
    assert.equal((await resolveRequest(pending.id, "view")).ok, false); // requester no longer active

    // LOW: "share with the same people" leaves guests out; one general-access mode at a time.
    await db.insert(pageShares).values({ pageId: root.id, userId: guest.id, level: "view", createdBy: owner.id });
    await share(root.id, other.id, "comment");
    me = owner;
    await db.update(workspaces).set({ settings: { "org.security": { allowGuests: false } } }).where(eq(workspaces.id, ws.id));
    const r3 = await copyOf(root.id, { shareWithSame: true });
    await db.update(workspaces).set({ settings: {} }).where(eq(workspaces.id, ws.id));
    const sames = await db.select().from(pageShares).where(eq(pageShares.pageId, (r3 as { data: string }).data));
    assert.deepEqual(sames.map((s) => s.userId).sort(), [viewer.id, other.id].sort());
    assert.equal((await setGeneral(root.id, { mode: "workspace", level: "view" })).ok, true);
    assert.equal((await setGeneralAccess(root.id, { level: "view", expiresOn: null })).ok, true);
    assert.equal((await db.select().from(pageShares).where(eq(pageShares.pageId, root.id))).some((s) => s.workspaceWide), false);
    await setGeneral(root.id, { mode: "workspace", level: "view" });
    await setGeneralAccess(root.id, null);
    assert.equal((await db.select().from(pageShares).where(eq(pageShares.pageId, root.id))).some((s) => s.workspaceWide), false);
  } finally {
    const ids = (await db.select({ id: pages.id }).from(pages).where(eq(pages.workspaceId, ws.id))).map((r) => r.id);
    if (ids.length) {
      await db.update(pages).set({ parentId: null }).where(eq(pages.workspaceId, ws.id));
      await db.delete(pageShares).where(inArray(pageShares.pageId, ids));
      await db.delete(pageAccessRequests).where(inArray(pageAccessRequests.pageId, ids));
      await db.delete(notifications).where(inArray(notifications.pageId, ids));
      await db.delete(databaseProps).where(inArray(databaseProps.databasePageId, ids));
      await db.delete(pages).where(eq(pages.workspaceId, ws.id));
    }
    await purgeAuditLog(db, [ws.id]);
    await db.delete(teamspaceMembers).where(inArray(teamspaceMembers.teamspaceId, (await db.select({ id: teamspaces.id }).from(teamspaces).where(eq(teamspaces.workspaceId, ws.id))).map((t) => t.id)));
    await db.delete(teamspaces).where(eq(teamspaces.workspaceId, ws.id));
    await db.delete(users).where(eq(users.workspaceId, ws.id));
    await db.delete(workspaces).where(eq(workspaces.id, ws.id));
  }
});
