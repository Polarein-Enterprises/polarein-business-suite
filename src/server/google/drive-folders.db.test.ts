/*
 * 7.5 phase 7 (GW-5) against Postgres and a fake Drive: the teamspace mirror moves with the mapping, a page folder beats an ancestor's
 * and the teamspace's, rename drift, who may set a teamspace folder, and no file names for someone without access. Run alone:
 *   pnpm exec tsx --env-file=.env --test src/server/google/drive-folders.db.test.ts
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
const G = "https://www.googleapis.com/auth/";

async function world() {
  const { db, schema } = await import("../db");
  const { seal } = await import("../secret-box");
  const { fakeDrive, FOLDER } = await import("./_fake-drive");
  const { resetDriveLimiter } = await import("./drive-client");
  const { resetDriveListCache } = await import("./drive-list");
  resetDriveLimiter();
  resetDriveListCache();
  const tag = `zz-p7-${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const [ws] = await db.insert(schema.workspaces).values({ name: `ZZ ${tag}` }).returning();
  const person = async (name: string, role: "owner" | "admin" | "member" | "guest" = "member") => (await db.insert(schema.users).values({ workspaceId: ws.id, email: `${name}-${tag}@example.com`, name, role }).returning())[0];
  const ana = await person("ana"); // teamspace owner
  const bo = await person("bo"); // plain member, no access to the folders
  const [ts] = await db.insert(schema.teamspaces).values({ workspaceId: ws.id, name: `ZZ ts ${tag}`, createdBy: ana.id }).returning();
  await db.insert(schema.teamspaceMembers).values([{ teamspaceId: ts.id, userId: ana.id, role: "owner", sidebarPosition: "a0" }, { teamspaceId: ts.id, userId: bo.id, role: "member", sidebarPosition: "a1" }]);
  const conn = (u: { id: string; email: string }) => db.insert(schema.userConnections).values({ workspaceId: ws.id, userId: u.id, provider: "google", accountEmail: u.email, scopes: [G + "drive.readonly", "openid"], accessSealed: seal("at"), refreshSealed: seal("rt"), expiresAt: new Date(Date.now() + 3600_000), status: "connected" });
  for (const u of [ana, bo]) await conn(u);
  const page = async (title: string, parentId: string | null = null) => (await db.insert(schema.pages).values({ workspaceId: ws.id, teamspaceId: ts.id, parentId, ownerId: null, createdBy: ana.id, position: "a0", title }).returning())[0];
  const top = await page("ZZ top");
  const mid = await page("ZZ mid", top.id);
  const leaf = await page("ZZ leaf", mid.id);
  const d = fakeDrive();
  const tokens: Record<string, string> = { [ana.id]: "tok-ana", [bo.id]: "tok-bo" };
  const deps = { fetch: d.fetch, sleep: async () => {}, token: async (c: { userId: string }) => ({ ok: true as const, token: tokens[c.userId] ?? "tok-ana" }) };
  const U = (x: typeof ana) => ({ id: x.id, workspaceId: x.workspaceId, email: x.email, role: x.role });
  d.add({ id: "TEAMFOLDER1", name: "Team", mimeType: FOLDER, acl: ["tok-ana"] });
  d.add({ id: "TOPFOLDER01", name: "Top docs", mimeType: FOLDER, acl: ["tok-ana"], parents: ["TEAMFOLDER1"] });
  d.add({ id: "LEAFFOLDER1", name: "Leaf docs", mimeType: FOLDER, acl: ["tok-ana"] });
  d.add({ id: "SOMEFILE001", name: "Budget.xlsx", acl: ["tok-ana"], parents: ["TEAMFOLDER1"] });
  const cleanup = async () => {
    await db.delete(schema.driveFolderMappings).where(eq(schema.driveFolderMappings.workspaceId, ws.id));
    await db.delete(schema.userConnections).where(eq(schema.userConnections.workspaceId, ws.id));
    await db.delete(schema.pages).where(inArray(schema.pages.id, [leaf.id, mid.id, top.id]));
    await db.delete(schema.teamspaceMembers).where(eq(schema.teamspaceMembers.teamspaceId, ts.id));
    await db.delete(schema.teamspaces).where(eq(schema.teamspaces.id, ts.id));
    await db.delete(schema.users).where(eq(schema.users.workspaceId, ws.id));
    await db.delete(schema.workspaces).where(eq(schema.workspaces.id, ws.id));
  };
  return { db, schema, ts, ana, bo, top, mid, leaf, d, deps, U, cleanup, conn, person };
}
type W = Awaited<ReturnType<typeof world>>;
const mirror = async (w: W) => (await w.db.select({ id: w.schema.teamspaces.defaultDriveFolderId, name: w.schema.teamspaces.defaultDriveFolderName }).from(w.schema.teamspaces).where(eq(w.schema.teamspaces.id, w.ts.id)))[0];

test("set and clear keep the teamspace mirror in step; changing the folder replaces the old row", { skip, timeout: 60_000 }, async () => {
  const w = await world();
  try {
    const { setDriveFolderMapping, clearDriveFolderMapping, getDriveFolderMapping } = await import("./drive-folders");
    const scope = { scope: "teamspace" as const, teamspaceId: w.ts.id };
    const m = await setDriveFolderMapping(w.U(w.ana), scope, { id: "TEAMFOLDER1" }, w.deps);
    assert.equal(m.folderName, "Team");
    assert.deepEqual(await mirror(w), { id: "TEAMFOLDER1", name: "Team" });
    await setDriveFolderMapping(w.U(w.ana), scope, { id: "TOPFOLDER01" }, w.deps);
    assert.equal((await getDriveFolderMapping(scope))?.folderPath, "Team / Top docs");
    assert.deepEqual(await mirror(w), { id: "TOPFOLDER01", name: "Top docs" });
    assert.equal((await w.db.select().from(w.schema.driveFolderMappings).where(eq(w.schema.driveFolderMappings.teamspaceId, w.ts.id))).length, 2, "the old row is kept as history");
    await clearDriveFolderMapping(w.U(w.ana), scope);
    assert.equal(await getDriveFolderMapping(scope), null);
    assert.deepEqual(await mirror(w), { id: null, name: null });
    await assert.rejects(setDriveFolderMapping(w.U(w.ana), scope, { id: "SOMEFILE001" }, w.deps), (e: { code?: string }) => e.code === "VALIDATION");
    // a folder this person can't open is refused
    await assert.rejects(setDriveFolderMapping(w.U(w.ana), scope, { id: "LEAFFOLDER1" }, { ...w.deps, token: async () => ({ ok: true as const, token: "tok-bo" }) }), (e: { code?: string }) => e.code === "VALIDATION");
    assert.ok(!w.d.seen.some((s) => s.url.includes("/permissions")));
  } finally {
    await w.cleanup();
  }
});

test("only teamspace owners and admins can set the teamspace folder", { skip, timeout: 60_000 }, async () => {
  const w = await world();
  try {
    const { setDriveFolderMapping, clearDriveFolderMapping } = await import("./drive-folders");
    const scope = { scope: "teamspace" as const, teamspaceId: w.ts.id };
    await assert.rejects(setDriveFolderMapping(w.U(w.bo), scope, { id: "TEAMFOLDER1" }, w.deps), (e: { code?: string }) => e.code === "FORBIDDEN");
    await assert.rejects(clearDriveFolderMapping(w.U(w.bo), scope), (e: { code?: string }) => e.code === "FORBIDDEN");
    assert.deepEqual(await mirror(w), { id: null, name: null });
    const adm = await w.person("adm", "admin"); // an organisation admin outside the teamspace may
    await w.conn(adm);
    await setDriveFolderMapping(w.U(adm), scope, { id: "TEAMFOLDER1" }, w.deps);
    assert.equal((await mirror(w)).id, "TEAMFOLDER1");
  } finally {
    await w.cleanup();
  }
});

test("a page folder beats an ancestor's, which beats the teamspace's; then the recent folder", { skip, timeout: 60_000 }, async () => {
  const w = await world();
  try {
    const { setDriveFolderMapping, resolveUploadFolder } = await import("./drive-folders");
    assert.equal(await resolveUploadFolder(w.U(w.ana), w.leaf.id, w.deps), null);
    await w.db.update(w.schema.userConnections).set({ recentFolders: [{ id: "LEAFFOLDER1", driveId: null, name: "Leaf docs", path: "Leaf docs" }] }).where(eq(w.schema.userConnections.userId, w.ana.id));
    assert.equal((await resolveUploadFolder(w.U(w.ana), w.leaf.id, w.deps))?.source, "recent");
    await setDriveFolderMapping(w.U(w.ana), { scope: "teamspace", teamspaceId: w.ts.id }, { id: "TEAMFOLDER1" }, w.deps);
    assert.equal((await resolveUploadFolder(w.U(w.ana), w.leaf.id, w.deps))?.source, "teamspace");
    await setDriveFolderMapping(w.U(w.ana), { scope: "page", pageId: w.top.id }, { id: "TOPFOLDER01" }, w.deps);
    const viaAncestor = await resolveUploadFolder(w.U(w.ana), w.leaf.id, w.deps);
    assert.deepEqual([viaAncestor?.source, viaAncestor?.folderId, viaAncestor?.fromPageId], ["ancestor", "TOPFOLDER01", w.top.id]);
    await setDriveFolderMapping(w.U(w.ana), { scope: "page", pageId: w.leaf.id }, { id: "LEAFFOLDER1" }, w.deps);
    const own = await resolveUploadFolder(w.U(w.ana), w.leaf.id, w.deps);
    assert.deepEqual([own?.source, own?.folderId, own?.access], ["page", "LEAFFOLDER1", "open"]);
    assert.equal((await resolveUploadFolder(w.U(w.ana), w.mid.id, w.deps))?.folderId, "TOPFOLDER01");
  } finally {
    await w.cleanup();
  }
});

test("rename drift: stored name, path and teamspace mirror follow Google when the folder is opened", { skip, timeout: 60_000 }, async () => {
  const w = await world();
  try {
    const { setDriveFolderMapping, resolveTeamspaceFolder, getDriveFolderMapping } = await import("./drive-folders");
    const scope = { scope: "teamspace" as const, teamspaceId: w.ts.id };
    await setDriveFolderMapping(w.U(w.ana), scope, { id: "TOPFOLDER01" }, w.deps);
    w.d.files.get("TOPFOLDER01")!.name = "Top docs 2027";
    const r = await resolveTeamspaceFolder(w.U(w.ana), w.ts.id, w.deps);
    assert.deepEqual([r?.name, r?.path, r?.access], ["Top docs 2027", "Team / Top docs 2027", "open"]);
    assert.equal((await getDriveFolderMapping(scope))?.folderName, "Top docs 2027");
    assert.equal((await mirror(w)).name, "Top docs 2027");
  } finally {
    await w.cleanup();
  }
});

test("a viewer without access gets the folder's own name as its path, never the ancestor names", { skip, timeout: 60_000 }, async () => {
  const w = await world();
  try {
    const { setDriveFolderMapping, resolveUploadFolder } = await import("./drive-folders");
    await setDriveFolderMapping(w.U(w.ana), { scope: "teamspace", teamspaceId: w.ts.id }, { id: "TOPFOLDER01" }, w.deps);
    const mine = await resolveUploadFolder(w.U(w.ana), w.leaf.id, w.deps);
    assert.match(mine?.path ?? "", /Team/); // the person with access sees the whole path
    const r = await resolveUploadFolder(w.U(w.bo), w.leaf.id, w.deps);
    assert.equal(r?.access, "no_access");
    assert.equal(r?.path, "Top docs");
    assert.doesNotMatch(JSON.stringify(r), /Team/);
  } finally {
    await w.cleanup();
  }
});

test("a member without access gets the folder name and no_access; no listing is requested for them", { skip, timeout: 60_000 }, async () => {
  const w = await world();
  try {
    const { setDriveFolderMapping, resolveUploadFolder } = await import("./drive-folders");
    await setDriveFolderMapping(w.U(w.ana), { scope: "teamspace", teamspaceId: w.ts.id }, { id: "TEAMFOLDER1" }, w.deps);
    w.d.seen.length = 0;
    const r = await resolveUploadFolder(w.U(w.bo), w.leaf.id, w.deps);
    assert.equal(r?.access, "no_access");
    assert.equal(r?.folderId, "TEAMFOLDER1");
    assert.doesNotMatch(JSON.stringify(r), /Budget/);
    assert.ok(w.d.seen.length > 0 && w.d.seen.every((s) => s.auth === "Bearer tok-bo" && !s.url.includes("/permissions") && !/[?&]q=/.test(s.url)));
  } finally {
    await w.cleanup();
  }
});
