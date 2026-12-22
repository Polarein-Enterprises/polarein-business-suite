/*
 * 7.5 phase 6 (GW-8) against Postgres and a fake Drive: the ancestor proof, the 20-level limit, different rows per person, names only
 * for anyone who can't open the folder, clients never listed. Run alone:
 *   pnpm exec tsx --env-file=.env --test src/server/google/drive-folder-block.db.test.ts
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { eq, inArray } from "drizzle-orm";

const req = createRequire(import.meta.url);
const so = req.resolve("server-only");
req.cache[so] = { id: so, filename: so, loaded: true, exports: {} } as never;
const skip = !process.env.DATABASE_URL;
after(async () => {
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
});
const READ = ["https://www.googleapis.com/auth/calendar", "https://www.googleapis.com/auth/drive.readonly", "openid"];

async function world() {
  const { db, schema } = await import("../db");
  const { seal } = await import("../secret-box");
  const { fakeDrive, FOLDER } = await import("./_fake-drive");
  const { resetDriveLimiter } = await import("./drive-client");
  const { resetDriveListCache } = await import("./drive-list");
  const { resetFolderChains } = await import("./drive-folder-block");
  resetDriveLimiter(), resetDriveListCache(), resetFolderChains();
  const tag = `zz-p6-${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const [ws] = await db.insert(schema.workspaces).values({ name: `ZZ ${tag}` }).returning();
  const person = async (name: string, role: "member" | "guest" = "member") => (await db.insert(schema.users).values({ workspaceId: ws.id, email: `${name}-${tag}@example.com`, name, role }).returning())[0];
  const ana = await person("ana");
  const bo = await person("bo");
  const cy = await person("cy", "guest");
  for (const u of [ana, bo]) await db.insert(schema.userConnections).values({ workspaceId: ws.id, userId: u.id, provider: "google", accountEmail: u.email, scopes: READ, accessSealed: seal("at"), refreshSealed: seal("rt"), expiresAt: new Date(Date.now() + 3600_000), status: "connected" });
  const d = fakeDrive();
  const tokens: Record<string, string> = { [ana.id]: "tok-ana", [bo.id]: "tok-bo" };
  const deps = { fetch: d.fetch, sleep: async () => {}, token: async (c: { userId: string }) => ({ ok: true as const, token: tokens[c.userId] ?? "tok-x" }) };
  const U = (x: typeof ana) => ({ id: x.id, workspaceId: x.workspaceId, email: x.email, role: x.role });
  const [page] = await db.insert(schema.pages).values({ workspaceId: ws.id, ownerId: ana.id, createdBy: ana.id, position: "a0", title: "ZZ page" }).returning();
  await db.insert(schema.pageShares).values([bo, cy].map((u) => ({ pageId: page.id, userId: u.id, level: "view" as const, createdBy: ana.id })));
  const link = async (driveId: string) => {
    const { linkDriveItem, attachLinkToPage } = await import("./drive-links");
    const r = await linkDriveItem(U(ana), driveId, deps);
    await attachLinkToPage(r.linkId, page.id, ws.id); // as the link action does
    return r;
  };
  const cleanup = async () => {
    await db.delete(schema.driveFileLinks).where(inArray(schema.driveFileLinks.workspaceId, [ws.id]));
    await db.delete(schema.userConnections).where(inArray(schema.userConnections.workspaceId, [ws.id]));
    await db.delete(schema.pageShares).where(eq(schema.pageShares.pageId, page.id));
    await db.delete(schema.pages).where(eq(schema.pages.workspaceId, ws.id));
    await db.delete(schema.users).where(inArray(schema.users.workspaceId, [ws.id]));
    await db.delete(schema.workspaces).where(inArray(schema.workspaces.id, [ws.id]));
  };
  return { d, deps, U, ana, bo, cy, cleanup, link, page, FOLDER };
}

test("a folder block lists the linked folder and subfolders inside it; outside and over-deep ids get VALIDATION", { skip, timeout: 60_000 }, async () => {
  const w = await world();
  try {
    const { linkDriveItem } = await import("./drive-links");
    const { listFolderBlockItems } = await import("./drive-folder-block");
    const { d, FOLDER } = w;
    d.add({ id: "launch", name: "Festive launch", mimeType: FOLDER, acl: "*" });
    d.add({ id: "photos", name: "Photos", mimeType: FOLDER, parents: ["launch"], acl: "*" });
    d.add({ id: "pic1", name: "pic1.png", mimeType: "image/png", parents: ["photos"], acl: "*" });
    d.add({ id: "elsewhere", name: "Elsewhere", mimeType: FOLDER, acl: "*" });
    // a chain 25 folders deep under "launch"
    let parent = "launch";
    for (let i = 1; i <= 25; i++) (d.add({ id: `deep${i}`, name: `D${i}`, mimeType: FOLDER, parents: [parent], acl: "*" }), (parent = `deep${i}`));
    const { linkId } = await w.link("launch");

    const top = await listFolderBlockItems(w.U(w.ana), linkId, { pageId: w.page.id }, w.deps);
    assert.equal(top.card.state, "open");
    assert.deepEqual(top.listing!.items.map((i) => i.name), ["D1", "Photos"]); // folders first; pic1 lives one level down
    const sub = await listFolderBlockItems(w.U(w.ana), linkId, { pageId: w.page.id, subfolderId: "photos" }, w.deps);
    assert.deepEqual(sub.listing!.items.map((i) => i.name), ["pic1.png"]);
    assert.deepEqual(sub.crumbs, [{ id: "photos", name: "Photos" }]);

    await assert.rejects(() => listFolderBlockItems(w.U(w.ana), linkId, { pageId: w.page.id, subfolderId: "elsewhere" }, w.deps), { code: "VALIDATION", message: "That folder isn't inside this one." });
    await assert.rejects(() => listFolderBlockItems(w.U(w.ana), linkId, { pageId: w.page.id, subfolderId: "not a drive id!" }, w.deps), { code: "VALIDATION" });
    // 19 levels below the linked folder is fine (20 hops to meet it); 21 is refused
    const ok = await listFolderBlockItems(w.U(w.ana), linkId, { pageId: w.page.id, subfolderId: "deep19" }, w.deps);
    assert.equal(ok.crumbs.length, 19);
    await assert.rejects(() => listFolderBlockItems(w.U(w.ana), linkId, { pageId: w.page.id, subfolderId: "deep25" }, w.deps), { code: "VALIDATION" });
  } finally {
    await w.cleanup();
  }
});

test("two people see different rows; a no-access viewer gets the name and no list; a client is never listed", { skip, timeout: 60_000 }, async () => {
  const w = await world();
  try {
    const { linkDriveItem } = await import("./drive-links");
    const { listFolderBlockItems } = await import("./drive-folder-block");
    const { d, FOLDER } = w;
    d.add({ id: "shared1", name: "Shared", mimeType: FOLDER, acl: ["tok-ana", "tok-bo"] });
    d.add({ id: "mine", name: "Only Ana", parents: ["shared1"], acl: ["tok-ana"] });
    d.add({ id: "both", name: "Both", parents: ["shared1"], acl: "*" });
    d.add({ id: "anaonly", name: "Ana's folder", mimeType: FOLDER, acl: ["tok-ana"] });
    const { linkId } = await w.link("shared1");
    const a = await listFolderBlockItems(w.U(w.ana), linkId, { pageId: w.page.id }, w.deps);
    const b = await listFolderBlockItems(w.U(w.bo), linkId, { pageId: w.page.id }, w.deps);
    assert.ok(a.listing!.items.some((i) => i.name === "Only Ana"));
    assert.ok(!b.listing!.items.some((i) => i.name === "Only Ana"));

    const { linkId: closed } = await w.link("anaonly");
    const n = await listFolderBlockItems(w.U(w.bo), closed, { pageId: w.page.id }, w.deps);
    assert.equal(n.card.state, "no_access");
    assert.equal(n.listing, null);
    assert.deepEqual(Object.keys(n.card).sort(), ["linkId", "name", "request", "state"]);
    const listCalls = () => d.seen.filter((s) => /\/files\?/.test(s.url) && /anaonly/.test(s.url)).length;
    assert.equal(listCalls(), 0, "no list is asked for a folder the viewer can't open");

    const c = await listFolderBlockItems(w.U(w.cy), linkId, { pageId: w.page.id }, w.deps);
    assert.equal(c.card.state, "external");
    assert.equal(c.listing, null);
    assert.ok(!d.seen.some((s) => /permissions/.test(s.url)));
  } finally {
    await w.cleanup();
  }
});

test("a link to a file is refused as a folder block", { skip, timeout: 60_000 }, async () => {
  const w = await world();
  try {
    const { linkDriveItem } = await import("./drive-links");
    const { listFolderBlockItems } = await import("./drive-folder-block");
    w.d.add({ id: "afile", name: "a.txt", acl: "*" });
    const { linkId } = await w.link("afile");
    await assert.rejects(() => listFolderBlockItems(w.U(w.ana), linkId, { pageId: w.page.id }, w.deps), { code: "VALIDATION" });
  } finally {
    await w.cleanup();
  }
});
