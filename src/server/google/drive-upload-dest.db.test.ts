/*
 * 7.5 phase 8 (GW-3, GW-14) against Postgres and a fake Drive. Run alone:
 *   pnpm exec tsx --env-file=.env --test src/server/google/drive-upload-dest.db.test.ts
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { eq } from "drizzle-orm";

const req = createRequire(import.meta.url);
const so = req.resolve("server-only");
req.cache[so] = { id: so, filename: so, loaded: true, exports: {} } as never;
const skip = !process.env.DATABASE_URL;
after(async () => {
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
});

async function world(fakeOpts: Parameters<typeof import("./_fake-upload").fakeUploadDrive>[0] = {}, scopes = ["https://www.googleapis.com/auth/drive", "openid"]) {
  const { db, schema } = await import("../db");
  const { seal } = await import("../secret-box");
  const { fakeUploadDrive, upDeps } = await import("./_fake-upload");
  const { resetDriveLimiter } = await import("./drive-client");
  resetDriveLimiter();
  const tag = `zz-p8-${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const [ws] = await db.insert(schema.workspaces).values({ name: `ZZ ${tag}` }).returning();
  const [ana] = await db.insert(schema.users).values({ workspaceId: ws.id, email: `ana-${tag}@example.com`, name: "ana", role: "member" }).returning();
  await db.insert(schema.userConnections).values({ workspaceId: ws.id, userId: ana.id, provider: "google", accountEmail: ana.email, scopes, accessSealed: seal("at"), refreshSealed: seal("rt"), expiresAt: new Date(Date.now() + 3600_000), status: "connected" });
  const [page] = await db.insert(schema.pages).values({ workspaceId: ws.id, ownerId: ana.id, createdBy: ana.id, position: "a0", title: "ZZ page" }).returning();
  const d = fakeUploadDrive(fakeOpts);
  const U = { id: ana.id, workspaceId: ws.id, email: ana.email, role: ana.role };
  const cleanup = async () => {
    await db.delete(schema.files).where(eq(schema.files.workspaceId, ws.id));
    await db.delete(schema.driveFileLinks).where(eq(schema.driveFileLinks.workspaceId, ws.id));
    await db.delete(schema.userConnections).where(eq(schema.userConnections.workspaceId, ws.id));
    await db.delete(schema.pages).where(eq(schema.pages.workspaceId, ws.id));
    await db.delete(schema.users).where(eq(schema.users.workspaceId, ws.id));
    await db.delete(schema.workspaces).where(eq(schema.workspaces.id, ws.id));
  };
  const files = () => db.select().from(schema.files).where(eq(schema.files.workspaceId, ws.id));
  return { db, schema, U, d, deps: upDeps(d), page, cleanup, files };
}
const src = (b: Buffer) => (async function* () { yield new Uint8Array(b); })();

test("a file over the cap is refused before any byte is read or sent", { skip, timeout: 60_000 }, async () => {
  const w = await world();
  try {
    const { uploadFileToDrive } = await import("./drive-upload-dest");
    const boom = (async function* () { throw new Error("the source was read"); yield new Uint8Array(0); })();
    await assert.rejects(uploadFileToDrive(w.U, { pageId: w.page.id, folderId: "folder1", name: "big.bin", mime: "application/octet-stream", size: 26 * 1024 * 1024, source: boom }, w.deps), (e: { code?: string; message: string }) => e.code === "LIMIT" && /25 MB/.test(e.message));
    assert.equal(w.d.calls.length, 0);
    assert.equal((await w.files()).length, 0);
  } finally {
    await w.cleanup();
  }
});

test("a Drive upload lands in the folder, writes the file row with its link, and keeps no bytes in the app", { skip, timeout: 60_000 }, async () => {
  const w = await world();
  try {
    const { uploadFileToDrive } = await import("./drive-upload-dest");
    const bytes = randomBytes(3000);
    const r = await uploadFileToDrive(w.U, { pageId: w.page.id, folderId: "folder1", name: "logo.bin", mime: "application/octet-stream", size: bytes.length, source: src(bytes) }, w.deps);
    const [row] = await w.files();
    assert.equal(row.id, r.fileId);
    assert.equal(row.storage, "drive");
    assert.equal(row.storageKey, null);
    assert.equal(row.pageId, w.page.id);
    assert.ok(row.driveFileId && row.driveLinkId);
    assert.equal(r.url, `/api/files/${row.id}`);
    assert.equal(r.folderName, "Folder");
    const up = w.d.files.get(row.driveFileId!)!;
    assert.equal(up.name, "logo.bin");
    assert.deepEqual(up.parents, ["folder1"]);
    assert.deepEqual(up.bytes, bytes);
    const [link] = await w.db.select().from(w.schema.driveFileLinks).where(eq(w.schema.driveFileLinks.id, row.driveLinkId!));
    assert.equal(link.driveFileId, row.driveFileId);
    assert.ok(w.d.calls.every((c) => !/permissions/.test(c.url)));
  } finally {
    await w.cleanup();
  }
});

test("an upload resumes after a dropped chunk", { skip, timeout: 60_000 }, async () => {
  const w = await world({ dropPut: 4 });
  try {
    const { uploadFileToDrive } = await import("./drive-upload-dest");
    const bytes = randomBytes(9 * 1024 * 1024); // one full 8 MiB chunk (the one that drops) and a tail
    const r = await uploadFileToDrive(w.U, { pageId: w.page.id, folderId: "folder1", name: "big.bin", mime: "application/octet-stream", size: bytes.length, source: src(bytes) }, w.deps);
    const [row] = await w.files();
    assert.deepEqual(w.d.files.get(row.driveFileId!)!.bytes, bytes);
    assert.equal(r.size, bytes.length);
    assert.equal(w.d.uploads(), 1, "one upload session, not a second upload");
  } finally {
    await w.cleanup();
  }
});

test("errors are mapped: a folder that can't take files, and a copy Google reports wrongly (trashed, nothing saved)", { skip, timeout: 60_000 }, async () => {
  const closed = await world({ folderCanAdd: false });
  try {
    const { uploadFileToDrive } = await import("./drive-upload-dest");
    await assert.rejects(uploadFileToDrive(closed.U, { pageId: closed.page.id, folderId: "folder1", name: "a.bin", mime: "application/octet-stream", size: 3, source: src(Buffer.from("abc")) }, closed.deps), (e: { code?: string; message: string }) => e.code === "VALIDATION" && /can't add files to that folder/.test(e.message));
    assert.equal(closed.d.uploads(), 0);
  } finally {
    await closed.cleanup();
  }
  const bad = await world({ badMd5: true });
  try {
    const { uploadFileToDrive } = await import("./drive-upload-dest");
    await assert.rejects(uploadFileToDrive(bad.U, { pageId: bad.page.id, folderId: "folder1", name: "a.bin", mime: "application/octet-stream", size: 3, source: src(Buffer.from("abc")) }, bad.deps), (e: { code?: string; message: string }) => e.code === "VALIDATION" && /doesn't match/.test(e.message));
    assert.equal((await bad.files()).length, 0);
    assert.equal([...bad.d.files.values()].every((f) => f.trashed), true);
  } finally {
    await bad.cleanup();
  }
});

test("options: clients get the app only; saving off greys Drive; a mapped folder makes Drive the default", { skip, timeout: 60_000 }, async () => {
  const w = await world();
  const off = await world({}, ["https://www.googleapis.com/auth/drive.readonly", "openid"]);
  try {
    const { getUploadDestinationOptions } = await import("./drive-upload-dest");
    const guest = await getUploadDestinationOptions({ ...w.U, role: "guest" }, w.page.id, w.deps);
    assert.deepEqual(guest, { canDrive: false, saveOn: false, default: "app", folder: null, recent: [] });
    const none = await getUploadDestinationOptions(w.U, w.page.id, w.deps);
    assert.deepEqual([none.canDrive, none.saveOn, none.default], [true, true, "app"]);
    const greyed = await getUploadDestinationOptions(off.U, off.page.id, off.deps);
    assert.deepEqual([greyed.canDrive, greyed.saveOn, greyed.default], [true, false, "app"]);
    await assert.rejects(uploadFileAsGuest(w), /guests/);
    const { setDriveFolderMapping } = await import("./drive-folders");
    await setDriveFolderMapping(w.U, { scope: "page", pageId: w.page.id }, { id: "folder1" }, w.deps);
    const mapped = await getUploadDestinationOptions(w.U, w.page.id, w.deps);
    assert.equal(mapped.default, "drive");
    assert.equal(mapped.folder?.id, "folder1");
  } finally {
    await w.db.delete(w.schema.driveFolderMappings).where(eq(w.schema.driveFolderMappings.workspaceId, w.U.workspaceId));
    await w.cleanup();
    await off.cleanup();
  }
});
async function uploadFileAsGuest(w: Awaited<ReturnType<typeof world>>) {
  const { uploadFileToDrive } = await import("./drive-upload-dest");
  return uploadFileToDrive({ ...w.U, role: "guest" }, { pageId: w.page.id, folderId: "folder1", name: "a.bin", mime: "application/octet-stream", size: 3, source: src(Buffer.from("abc")) }, w.deps);
}

test("a file stored in Drive never reaches openFile, and a public link never serves it", async () => {
  const { openFile } = await import("../files");
  assert.equal(await openFile(null), null);
  const owner = readFileSync("src/app/api/files/[id]/route.ts", "utf8");
  assert.ok(owner.indexOf('file.storage === "drive"') > 0 && owner.indexOf('file.storage === "drive"') < owner.indexOf("await openFile("), "the Drive branch comes before openFile");
  const share = readFileSync("src/app/s/[token]/f/[id]/route.ts", "utf8");
  assert.ok(share.indexOf('file?.storage === "drive"') > 0 && share.indexOf('file?.storage === "drive"') < share.indexOf("await openFile("));
  assert.ok(!/serveDriveContent|driveRequest/.test(share), "no Drive bytes on the public route");
});
