/*
 * 7.5 phase 4 against Postgres and a fake Drive: linking only what you can open, what each viewer is shown (only `open` carries
 * details), the access cache, clients, connection states, Google unavailable, and "Request access". Run alone:
 *   pnpm exec tsx --env-file=.env --test src/server/google/drive-links.db.test.ts
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { and, eq, inArray } from "drizzle-orm";

const req = createRequire(import.meta.url);
const so = req.resolve("server-only");
req.cache[so] = { id: so, filename: so, loaded: true, exports: {} } as never;
const skip = !process.env.DATABASE_URL;
after(async () => {
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
});
const G = "https://www.googleapis.com/auth/";
const READ = [G + "calendar", G + "drive.readonly", "openid"];

async function world() {
  const { db, schema } = await import("../db");
  const { seal } = await import("../secret-box");
  const { fakeDrive, FOLDER, SHORTCUT } = await import("./_fake-drive");
  const { resetDriveLimiter } = await import("./drive-client");
  resetDriveLimiter();
  const tag = `zz-p4-${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const [ws] = await db.insert(schema.workspaces).values({ name: `ZZ ${tag}` }).returning();
  const [ws2] = await db.insert(schema.workspaces).values({ name: `ZZ other ${tag}` }).returning();
  const person = async (name: string, role: "member" | "guest" = "member", workspaceId = ws.id) => (await db.insert(schema.users).values({ workspaceId, email: `${name}-${tag}@example.com`, name, role }).returning())[0];
  const ana = await person("ana");
  const bo = await person("bo");
  const dee = await person("dee");
  const cy = await person("cy", "guest");
  const other = await person("eve", "member", ws2.id);
  const conn = async (u: { id: string; email: string }, workspaceId: string, o: { status?: "connected" | "expired"; scopes?: string[] } = {}) =>
    (await db.insert(schema.userConnections).values({ workspaceId, userId: u.id, provider: "google", accountEmail: u.email, scopes: o.scopes ?? READ, accessSealed: seal("at"), refreshSealed: seal("rt"), expiresAt: new Date(Date.now() + 3600_000), status: o.status ?? "connected" }).returning())[0];
  const [page] = await db.insert(schema.pages).values({ workspaceId: ws.id, ownerId: dee.id, createdBy: dee.id, position: "a0", title: "ZZ page" }).returning();
  await db.insert(schema.pageShares).values([{ pageId: page.id, userId: ana.id, level: "edit", createdBy: dee.id }, { pageId: page.id, userId: bo.id, level: "view", createdBy: dee.id }, { pageId: page.id, userId: cy.id, level: "view", createdBy: dee.id }]);
  const d = fakeDrive();
  const tokens: Record<string, string> = { [ana.id]: "tok-ana", [bo.id]: "tok-bo", [dee.id]: "tok-dee", [cy.id]: "tok-cy" };
  const deps = { fetch: d.fetch, sleep: async () => {}, token: async (c: { userId: string }) => ({ ok: true as const, token: tokens[c.userId] ?? "tok-x" }) };
  const U = (x: typeof ana) => ({ id: x.id, workspaceId: x.workspaceId, email: x.email, role: x.role });
  const cleanup = async () => {
    const wss = [ws.id, ws2.id];
    const linkIds = (await db.select({ id: schema.driveFileLinks.id }).from(schema.driveFileLinks).where(inArray(schema.driveFileLinks.workspaceId, wss))).map((l) => l.id);
    if (linkIds.length) await db.delete(schema.driveAccessRequests).where(inArray(schema.driveAccessRequests.linkId, linkIds));
    await db.delete(schema.notifications).where(inArray(schema.notifications.workspaceId, wss));
    await db.delete(schema.driveFileLinks).where(inArray(schema.driveFileLinks.workspaceId, wss)); // access cache rows go with the connections below
    await db.delete(schema.userConnections).where(inArray(schema.userConnections.workspaceId, wss));
    await db.delete(schema.pageShares).where(eq(schema.pageShares.pageId, page.id));
    await db.delete(schema.pages).where(inArray(schema.pages.workspaceId, wss));
    await db.delete(schema.users).where(inArray(schema.users.workspaceId, wss));
    await db.delete(schema.workspaces).where(inArray(schema.workspaces.id, wss));
  };
  const link = async (driveId: string) => {
    const { linkDriveItem, attachLinkToPage } = await import("./drive-links");
    const r = await linkDriveItem({ id: ana.id, workspaceId: ana.workspaceId, email: ana.email, role: ana.role }, driveId, deps);
    await attachLinkToPage(r.linkId, page.id, ws.id); // as the link action does
    return r;
  };
  return { link, db, schema, ws, ws2, ana, bo, dee, cy, other, conn, page, d, deps, U, cleanup, FOLDER, SHORTCUT };
}

test("linking: only files you can open, shortcuts resolve to their target, one row per file", { skip, timeout: 60_000 }, async () => {
  const w = await world();
  try {
    const { linkDriveItem } = await import("./drive-links");
    await w.conn(w.ana, w.ws.id);
    w.d.add({ id: "ABCDEFGHIJ1", name: "Festive launch", mimeType: "application/vnd.google-apps.document", acl: ["tok-ana", "tok-bo"] });
    w.d.add({ id: "SECRETFILE1", name: "Hidden", acl: ["tok-bo"] });
    w.d.add({ id: "TRASHEDFIL1", name: "Old", acl: "*", trashed: true });
    w.d.add({ id: "SHORTCUT001", name: "Shortcut", mimeType: w.SHORTCUT, acl: "*", shortcutTo: "ABCDEFGHIJ1" });
    const a = await w.link("ABCDEFGHIJ1");
    assert.equal(a.card.state, "open");
    assert.equal(a.card.name, "Festive launch");
    await assert.rejects(w.link("SECRETFILE1"), (e: { code?: string; message: string }) => e.code === "VALIDATION" && /only link files you can open/.test(e.message));
    await assert.rejects(w.link("TRASHEDFIL1"), (e: { code?: string }) => e.code === "VALIDATION");
    const viaShortcut = await w.link("SHORTCUT001");
    assert.equal(viaShortcut.linkId, a.linkId, "the target, not the shortcut");
    await assert.rejects(linkDriveItem(w.U(w.cy), "ABCDEFGHIJ1", w.deps), (e: { code?: string }) => e.code === "FORBIDDEN");
    assert.equal((await w.db.select().from(w.schema.driveFileLinks).where(eq(w.schema.driveFileLinks.workspaceId, w.ws.id))).length, 1);
    // a rename in Google reaches the stored name the next time someone who can open it links it
    w.d.files.get("ABCDEFGHIJ1")!.name = "Festive launch v2";
    await w.link("ABCDEFGHIJ1");
    assert.equal((await w.db.select().from(w.schema.driveFileLinks).where(eq(w.schema.driveFileLinks.id, a.linkId)))[0].name, "Festive launch v2");
  } finally {
    await w.cleanup();
  }
});

test("each viewer sees what Google lets THEM see: details only when open, names only otherwise, their own token each time", { skip, timeout: 60_000 }, async () => {
  const w = await world();
  try {
    const { linkDriveItem, resolveDriveLinks } = await import("./drive-links");
    await w.conn(w.ana, w.ws.id);
    await w.conn(w.bo, w.ws.id);
    await w.conn(w.dee, w.ws.id);
    w.d.add({ id: "ABCDEFGHIJ1", name: "Budget plan", mimeType: "application/vnd.google-apps.spreadsheet", acl: ["tok-ana"], size: "999" });
    const { linkId } = await w.link("ABCDEFGHIJ1");
    w.d.seen.length = 0;
    const [ana] = await resolveDriveLinks(w.U(w.ana), [linkId], { pageId: w.page.id }, w.deps);
    assert.equal(ana.state, "open");
    assert.equal(ana.open?.previewKind, "sheet");
    assert.match(ana.open?.openUrl ?? "", /authuser=ana-/);
    const [bo] = await resolveDriveLinks(w.U(w.bo), [linkId], { pageId: w.page.id }, w.deps);
    assert.equal(bo.state, "no_access");
    assert.deepEqual(Object.keys(bo).sort(), ["linkId", "name", "request", "state"]);
    const wire = JSON.stringify(bo);
    for (const leak of ["sheet", "999", "spreadsheet", "docs.google.com", "ABCDEFGHIJ1", "2026"]) assert.ok(!wire.includes(leak), `leaks ${leak}`);
    assert.ok(w.d.seen.some((s) => s.auth === "Bearer tok-bo") && w.d.seen.every((s) => s.auth !== "Bearer tok-ana"), "bo's check used bo's token only");
    // the trashed state is name only too
    w.d.add({ id: "TRASHEDFIL1", name: "Gone", acl: "*" });
    const t = await w.link("TRASHEDFIL1");
    w.d.files.get("TRASHEDFIL1")!.trashed = true;
    const [tr] = await resolveDriveLinks(w.U(w.ana), [t.linkId], { pageId: w.page.id, fresh: true }, w.deps);
    assert.deepEqual([tr.state, Object.keys(tr).sort().join()], ["trashed", "linkId,name,state"]);
  } finally {
    await w.cleanup();
  }
});

test("the access cache: open is kept 5 minutes, closed 60 seconds, 'check again' asks Google", { skip, timeout: 60_000 }, async () => {
  const w = await world();
  try {
    const { linkDriveItem, resolveDriveLinks } = await import("./drive-links");
    await w.conn(w.ana, w.ws.id);
    await w.conn(w.bo, w.ws.id);
    w.d.add({ id: "ABCDEFGHIJ1", name: "Plan", acl: ["tok-ana"] });
    const { linkId } = await w.link("ABCDEFGHIJ1");
    const t0 = new Date();
    const asked = () => w.d.seen.length;
    await resolveDriveLinks(w.U(w.bo), [linkId], { pageId: w.page.id }, w.deps, t0);
    const n1 = asked();
    await resolveDriveLinks(w.U(w.bo), [linkId], { pageId: w.page.id }, w.deps, new Date(t0.getTime() + 30_000));
    assert.equal(asked(), n1, "closed answer reused inside 60 s");
    await resolveDriveLinks(w.U(w.bo), [linkId], { pageId: w.page.id }, w.deps, new Date(t0.getTime() + 61_000));
    assert.ok(asked() > n1, "closed answer expired after 60 s");
    // Ana's open answer (saved when she linked) is good for 5 minutes
    const n2 = asked();
    await resolveDriveLinks(w.U(w.ana), [linkId], { pageId: w.page.id }, w.deps);
    assert.equal(asked(), n2);
    await resolveDriveLinks(w.U(w.ana), [linkId], { pageId: w.page.id, fresh: true }, w.deps);
    assert.ok(asked() > n2, "fresh skips the cache");
  } finally {
    await w.cleanup();
  }
});

test("clients get the name and Open in Google, with no call to Google; connection states are names only", { skip, timeout: 60_000 }, async () => {
  const w = await world();
  try {
    const { linkDriveItem, resolveDriveLinks } = await import("./drive-links");
    await w.conn(w.ana, w.ws.id);
    const broken = await w.conn(w.bo, w.ws.id, { status: "expired" });
    const viewOff = await w.conn(w.dee, w.ws.id, { scopes: ["openid"] });
    void broken;
    void viewOff;
    w.d.add({ id: "ABCDEFGHIJ1", name: "Plan", acl: "*" });
    const { linkId } = await w.link("ABCDEFGHIJ1");
    w.d.seen.length = 0;
    const [guest] = await resolveDriveLinks(w.U(w.cy), [linkId], { pageId: w.page.id }, w.deps);
    assert.equal(guest.state, "external");
    assert.match(guest.openUrl ?? "", /^https:\/\/drive\.google\.com\//);
    assert.ok(!/authuser/.test(guest.openUrl ?? ""));
    const states = await Promise.all([resolveDriveLinks(w.U(w.bo), [linkId], { pageId: w.page.id }, w.deps), resolveDriveLinks(w.U(w.dee), [linkId], { pageId: w.page.id }, w.deps), resolveDriveLinks(w.U(w.other), [linkId], { pageId: w.page.id }, w.deps)]);
    assert.deepEqual(states.map((s) => s[0]?.state), ["needs_reconnect", "scope_missing", undefined]);
    assert.equal(w.d.seen.length, 0, "no Google call for any of them");
    const eve = await w.conn(w.other, w.ws2.id);
    void eve;
    assert.deepEqual(await resolveDriveLinks(w.U(w.other), [linkId], { pageId: w.page.id }, w.deps), [], "another workspace's link id gives nothing");
    // a person with no connection at all
    const [none] = await resolveDriveLinks({ ...w.U(w.cy), role: "member" }, [linkId], { pageId: w.page.id }, w.deps);
    assert.equal(none.state, "not_connected");
  } finally {
    await w.cleanup();
  }
});

test("Google not answering fails closed: names only, and the answer is not cached", { skip, timeout: 60_000 }, async () => {
  const w = await world();
  try {
    const { linkDriveItem, resolveDriveLinks } = await import("./drive-links");
    await w.conn(w.ana, w.ws.id);
    await w.conn(w.bo, w.ws.id);
    w.d.add({ id: "ABCDEFGHIJ1", name: "Plan", acl: "*" });
    const { linkId } = await w.link("ABCDEFGHIJ1");
    const down = (async () => new Response("{}", { status: 503 })) as unknown as typeof fetch;
    const [c] = await resolveDriveLinks(w.U(w.bo), [linkId], { pageId: w.page.id }, { ...w.deps, fetch: down });
    assert.deepEqual([c.state, Object.keys(c).sort().join()], ["unavailable", "linkId,name,state"]);
    const [again] = await resolveDriveLinks(w.U(w.bo), [linkId], { pageId: w.page.id }, w.deps);
    assert.equal(again.state, "open", "the failure was not remembered");
  } finally {
    await w.cleanup();
  }
});

test("request access: the linker is told once a day, it settles when the file is shared, nobody can spam, and the right people can ask", { skip, timeout: 60_000 }, async () => {
  const w = await world();
  try {
    const { linkDriveItem, resolveDriveLinks, requestDriveAccess } = await import("./drive-links");
    const { notifications, driveAccessRequests } = w.schema;
    await w.conn(w.ana, w.ws.id);
    await w.conn(w.bo, w.ws.id);
    w.d.add({ id: "ABCDEFGHIJ1", name: "Budget", acl: ["tok-ana"] });
    const { linkId } = await w.link("ABCDEFGHIJ1");
    const first = await requestDriveAccess(w.U(w.bo), w.page.id, linkId, "  please  ", w.deps);
    assert.deepEqual([first.already, first.to], [false, "ana"]);
    assert.match(first.googleUrl ?? "", /^https:\/\/drive\.google\.com\//);
    const told = await w.db.select().from(notifications).where(eq(notifications.userId, w.ana.id));
    assert.equal(told.length, 1);
    assert.equal(told[0].pageId, w.page.id);
    const second = await requestDriveAccess(w.U(w.bo), w.page.id, linkId, null, w.deps);
    assert.equal(second.already, true);
    assert.equal((await w.db.select().from(notifications).where(eq(notifications.userId, w.ana.id))).length, 1, "a second press sends nothing");
    // the card remembers who was told
    const [card] = await resolveDriveLinks(w.U(w.bo), [linkId], { pageId: w.page.id, fresh: true }, w.deps);
    assert.deepEqual(card.request, { to: "ana" });
    // the file is shared in Google: Check again opens it, the request settles and bo is told
    w.d.files.get("ABCDEFGHIJ1")!.acl = ["tok-ana", "tok-bo"];
    const [open] = await resolveDriveLinks(w.U(w.bo), [linkId], { pageId: w.page.id, fresh: true }, w.deps);
    assert.equal(open.state, "open");
    assert.equal((await w.db.select().from(driveAccessRequests).where(eq(driveAccessRequests.linkId, linkId)))[0].status, "resolved");
    assert.equal((await w.db.select().from(notifications).where(eq(notifications.userId, w.bo.id))).length, 1);
    // asking for something you can already open is refused
    await assert.rejects(requestDriveAccess(w.U(w.ana), w.page.id, linkId, null, w.deps), (e: { code?: string }) => e.code === "CONFLICT");
    // a client can't ask, and nobody can ask from a page they can't open
    await assert.rejects(requestDriveAccess(w.U(w.cy), w.page.id, linkId, null, w.deps), (e: { code?: string }) => e.code === "FORBIDDEN");
    const [lonely] = await w.db.insert(w.schema.pages).values({ workspaceId: w.ws.id, ownerId: w.ana.id, createdBy: w.ana.id, position: "a1", title: "ZZ private" }).returning();
    await assert.rejects(requestDriveAccess(w.U(w.bo), lonely.id, linkId, null, w.deps), (e: { code?: string }) => e.code === "NOT_FOUND");
  } finally {
    await w.cleanup();
  }
});

test("a link id resolves only through a page that holds it and that the viewer can open", { skip, timeout: 60_000 }, async () => {
  const w = await world();
  try {
    const { linkDriveItem, attachLinkToPage, resolveDriveLinks, requestDriveAccess } = await import("./drive-links");
    await w.conn(w.ana, w.ws.id);
    await w.conn(w.bo, w.ws.id);
    w.d.add({ id: "ABCDEFGHIJ1", name: "Plan", acl: "*" });
    const { linkId } = await w.link("ABCDEFGHIJ1");
    await attachLinkToPage(linkId, w.page.id, w.ws.id);
    const mk = async (title: string, ownerId: string) => (await w.db.insert(w.schema.pages).values({ workspaceId: w.ws.id, ownerId, createdBy: ownerId, position: "a2", title }).returning())[0];
    const priv = await mk("ZZ private", w.ana.id); // bo and cy can't open it
    const other = await mk("ZZ other page", w.dee.id); // dee's page, shared with bo, holds no link
    await w.db.insert(w.schema.pageShares).values({ pageId: other.id, userId: w.bo.id, level: "view", createdBy: w.dee.id });
    await attachLinkToPage(linkId, priv.id, w.ws.id);
    // a member who can't open the page gets nothing, not even the name
    assert.deepEqual(await resolveDriveLinks(w.U(w.bo), [linkId], { pageId: priv.id }, w.deps), []);
    // a guest on a page they aren't shared on gets nothing; on the shared page they get the name card
    assert.deepEqual(await resolveDriveLinks(w.U(w.cy), [linkId], { pageId: priv.id }, w.deps), []);
    assert.equal((await resolveDriveLinks(w.U(w.cy), [linkId], { pageId: w.page.id }, w.deps)).length, 1);
    // a page the viewer can open but that doesn't hold the link (no row)
    assert.deepEqual(await resolveDriveLinks(w.U(w.bo), [linkId], { pageId: other.id }, w.deps), []);
    await assert.rejects(requestDriveAccess(w.U(w.bo), other.id, linkId, null, w.deps), (e: { code?: string }) => e.code === "NOT_FOUND");
    // an editor can't adopt a link id the page doesn't hold, and a link recorded in page props or body is not enough without a row
    await w.db.insert(w.schema.pageShares).values({ pageId: other.id, userId: w.ana.id, level: "edit", createdBy: w.dee.id });
    await w.db.update(w.schema.pages).set({ props: { files: [{ name: "Plan", type: "drive", linkId }] } }).where(eq(w.schema.pages.id, other.id));
    assert.deepEqual(await resolveDriveLinks(w.U(w.ana), [linkId], { pageId: other.id }, w.deps), [], "no legacy adoption");
    await attachLinkToPage(linkId, other.id, w.ws.id);
    assert.equal((await resolveDriveLinks(w.U(w.bo), [linkId], { pageId: other.id }, w.deps)).length, 1, "a recorded row resolves");
  } finally {
    await w.cleanup();
  }
});

test("the linker has left: the page's owner is told instead, and the request is kept as no_recipient", { skip, timeout: 60_000 }, async () => {
  const w = await world();
  try {
    const { linkDriveItem, requestDriveAccess } = await import("./drive-links");
    const { notifications, driveAccessRequests, users } = w.schema;
    await w.conn(w.ana, w.ws.id);
    await w.conn(w.bo, w.ws.id);
    w.d.add({ id: "ABCDEFGHIJ1", name: "Budget", acl: ["tok-ana"] });
    const { linkId } = await w.link("ABCDEFGHIJ1");
    await w.db.update(users).set({ active: false }).where(eq(users.id, w.ana.id));
    const r = await requestDriveAccess(w.U(w.bo), w.page.id, linkId, null, w.deps);
    assert.equal(r.to, "dee", "dee owns the page");
    assert.equal((await w.db.select().from(notifications).where(eq(notifications.userId, w.dee.id))).length, 1);
    assert.equal((await w.db.select().from(driveAccessRequests).where(eq(driveAccessRequests.linkId, linkId)))[0].status, "no_recipient");
  } finally {
    await w.cleanup();
  }
});

test("access requests: 20 a day per person, and a linker who can't open the page is replaced by its owner", { skip, timeout: 120_000 }, async () => {
  const w = await world();
  try {
    const { requestDriveAccess, attachLinkToPage } = await import("./drive-links");
    const { driveAccessRequests, users } = w.schema;
    await w.conn(w.ana, w.ws.id);
    await w.conn(w.bo, w.ws.id);
    // linker loses access: bo links, is then removed from the page... use ana as linker and drop ana's share
    w.d.add({ id: "ABCDEFGHIJ1", name: "Budget", acl: ["tok-ana"] });
    const { linkId } = await w.link("ABCDEFGHIJ1");
    await w.db.delete(w.schema.pageShares).where(and(eq(w.schema.pageShares.pageId, w.page.id), eq(w.schema.pageShares.userId, w.ana.id)));
    const r = await requestDriveAccess(w.U(w.bo), w.page.id, linkId, null, w.deps);
    assert.equal(r.to, "dee", "the linker can no longer open the page, so the owner is told");
    assert.equal((await w.db.select().from(driveAccessRequests).where(eq(driveAccessRequests.linkId, linkId)))[0].status, "no_recipient");
    // 19 more requests (other links), then the 21st is refused
    for (let i = 0; i < 19; i++) {
      const id = `ABCDEFGHIK${String(i).padStart(2, "0")}`;
      w.d.add({ id, name: `F${i}`, acl: ["tok-ana"] });
      const l = await w.link(id);
      await requestDriveAccess(w.U(w.bo), w.page.id, l.linkId, null, w.deps);
    }
    w.d.add({ id: "ABCDEFGHIZ99", name: "Last", acl: ["tok-ana"] });
    const last = await w.link("ABCDEFGHIZ99");
    await assert.rejects(requestDriveAccess(w.U(w.bo), w.page.id, last.linkId, null, w.deps), (e: { code?: string }) => e.code === "LIMIT");
    void attachLinkToPage; void users;
  } finally {
    await w.cleanup();
  }
});

test("a pasted link re-links on a new page only for an editor who can open the file in Google", { skip, timeout: 60_000 }, async () => {
  const w = await world();
  try {
    const { attachDriveLinkHere, resolveDriveLinks } = await import("./drive-links");
    await w.conn(w.ana, w.ws.id);
    await w.conn(w.bo, w.ws.id);
    await w.conn(w.dee, w.ws.id);
    w.d.add({ id: "PASTEFILE01", name: "Plan", acl: "*" });
    w.d.add({ id: "PASTEFILE02", name: "Secret", acl: ["tok-dee"] });
    const { linkId } = await w.link("PASTEFILE01");
    const mk = async (ownerId: string) => (await w.db.insert(w.schema.pages).values({ workspaceId: w.ws.id, ownerId, createdBy: ownerId, position: "a3", title: "ZZ paste" }).returning())[0];
    const np = await mk(w.dee.id);
    await w.db.insert(w.schema.pageShares).values([{ pageId: np.id, userId: w.ana.id, level: "edit", createdBy: w.dee.id }, { pageId: np.id, userId: w.bo.id, level: "view", createdBy: w.dee.id }, { pageId: np.id, userId: w.cy.id, level: "view", createdBy: w.dee.id }]);
    const rows = () => w.db.select().from(w.schema.driveLinkPages).where(eq(w.schema.driveLinkPages.pageId, np.id));
    const code = (e: { code?: string }) => e.code;
    // viewer who can't edit, guest, other workspace: refused, no row
    await assert.rejects(attachDriveLinkHere(w.U(w.bo), np.id, linkId, w.deps));
    await assert.rejects(attachDriveLinkHere(w.U(w.cy), np.id, linkId, w.deps), (e: { code?: string }) => e.code === "FORBIDDEN");
    await assert.rejects(attachDriveLinkHere(w.U(w.other), np.id, linkId, w.deps));
    assert.equal((await rows()).length, 0);
    // an editor whose own Google check is no_access: NOT_FOUND, no row
    const { linkDriveItem } = await import("./drive-links");
    const sec = await linkDriveItem(w.U(w.dee), "PASTEFILE02", w.deps);
    await assert.rejects(attachDriveLinkHere(w.U(w.ana), np.id, sec.linkId, w.deps), (e: { code?: string }) => code(e) === "NOT_FOUND");
    // a link from another workspace: NOT_FOUND
    const [foreign] = await w.db.insert(w.schema.driveFileLinks).values({ workspaceId: w.ws2.id, driveFileId: "FOREIGNFILE1", kind: "file", name: "x", mimeType: "text/plain", previewKind: "other", webViewLink: "https://drive.google.com/file/d/FOREIGNFILE1/view", firstLinkedBy: w.other.id } as never).returning();
    await assert.rejects(attachDriveLinkHere(w.U(w.ana), np.id, foreign.id, w.deps), (e: { code?: string }) => code(e) === "NOT_FOUND");
    assert.equal((await rows()).length, 0);
    // the editor who can open it attaches it, and it then resolves
    await attachDriveLinkHere(w.U(w.ana), np.id, linkId, w.deps);
    assert.equal((await rows()).length, 1);
    assert.equal((await resolveDriveLinks(w.U(w.ana), [linkId], { pageId: np.id }, w.deps))[0]?.state, "open");
  } finally {
    await w.cleanup();
  }
});
