/*
 * 7.5 phase 10 against Postgres and a fake Drive: Move to Drive and Copy to app. Run alone:
 *   pnpm exec tsx --env-file=.env --test src/server/google/drive-moves.db.test.ts
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { eq, inArray, sql } from "drizzle-orm";
import * as Y from "yjs";

const req = createRequire(import.meta.url);
const so = req.resolve("server-only");
req.cache[so] = { id: so, filename: so, loaded: true, exports: {} } as never;
const skip = !process.env.DATABASE_URL;
after(async () => {
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
});

async function world(fakeOpts: Parameters<typeof import("./_fake-upload").fakeUploadDrive>[0] = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), "zz-moves-"));
  process.env.UPLOAD_DIR = dir;
  const { db, schema } = await import("../db");
  const { seal } = await import("../secret-box");
  const { fakeUploadDrive, upDeps } = await import("./_fake-upload");
  const { resetDriveLimiter } = await import("./drive-client");
  resetDriveLimiter();
  const tag = `zz-p10-${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const [ws] = await db.insert(schema.workspaces).values({ name: `ZZ ${tag}` }).returning();
  const [ana] = await db.insert(schema.users).values({ workspaceId: ws.id, email: `ana-${tag}@example.com`, name: "ana", role: "member" }).returning();
  await db.insert(schema.userConnections).values({ workspaceId: ws.id, userId: ana.id, provider: "google", accountEmail: ana.email, scopes: ["https://www.googleapis.com/auth/drive", "openid"], accessSealed: seal("at"), refreshSealed: seal("rt"), expiresAt: new Date(Date.now() + 3600_000), status: "connected" });
  const [page] = await db.insert(schema.pages).values({ workspaceId: ws.id, ownerId: ana.id, createdBy: ana.id, position: "a0", title: "ZZ page" }).returning();
  const d = fakeUploadDrive(fakeOpts);
  // The page bodies, in memory, in place of the collab server.
  const docs = new Map<string, Y.Doc>();
  const docOf = (id: string) => docs.get(id) ?? (docs.set(id, new Y.Doc()), docs.get(id)!);
  const deps = { ...upDeps(d), editPage: async (id: string, edit: (doc: Y.Doc) => void) => edit(docOf(id)) };
  const U = { id: ana.id, workspaceId: ws.id, email: ana.email, role: ana.role };
  const bytes = randomBytes(2000);
  const makeFile = async (size = bytes.length, write = true) => {
    const key = `2026/12/${tag}-${Math.random().toString(36).slice(2)}`;
    if (write) {
      await mkdir(path.dirname(path.join(dir, key)), { recursive: true });
      await writeFile(path.join(dir, key), bytes);
    }
    return (await db.insert(schema.files).values({ workspaceId: ws.id, pageId: page.id, name: "report.bin", mime: "application/octet-stream", size, storageKey: key, createdBy: ana.id }).returning())[0];
  };
  const cleanup = async () => {
    await db.delete(schema.notifications).where(eq(schema.notifications.workspaceId, ws.id));
    await db.delete(schema.fileMoves).where(eq(schema.fileMoves.workspaceId, ws.id));
    await db.delete(schema.files).where(eq(schema.files.workspaceId, ws.id));
    await db.delete(schema.driveFileLinks).where(eq(schema.driveFileLinks.workspaceId, ws.id));
    await db.delete(schema.userConnections).where(eq(schema.userConnections.workspaceId, ws.id));
    await db.delete(schema.pages).where(eq(schema.pages.workspaceId, ws.id));
    await db.delete(schema.users).where(inArray(schema.users.workspaceId, [ws.id]));
    await db.delete(schema.workspaces).where(eq(schema.workspaces.id, ws.id));
    await rm(dir, { recursive: true, force: true });
  };
  const run = async (moveId: string) => {
    const { claimNextMove, runFileMove } = await import("./drive-moves");
    assert.equal(await claimNextMove(), moveId);
    await runFileMove(moveId, deps);
    return (await db.select().from(schema.fileMoves).where(eq(schema.fileMoves.id, moveId)))[0];
  };
  const row = async (id: string) => (await db.select().from(schema.files).where(eq(schema.files.id, id)))[0];
  return { db, schema, dir, docOf, U, d, deps, bytes, makeFile, cleanup, run, row, page };
}
const FOLDER = { id: "folder1", name: "Vareeka / Festive launch" };
const exists = (p: string) => stat(p).then(() => true, () => false);

test("Move to Drive: bytes go up, the file row switches to Drive, the app bytes are deleted only after", { skip, timeout: 60_000 }, async () => {
  const w = await world();
  try {
    const { moveFileToDrive, getFileMove } = await import("./drive-moves");
    const f = await w.makeFile();
    const { moveId } = await moveFileToDrive(w.U, { fileId: f.id, folder: FOLDER }, w.deps);
    assert.equal(await exists(path.join(w.dir, f.storageKey!)), true, "nothing is deleted when the move is only queued");
    const m = await w.run(moveId);
    assert.equal(m.status, "done");
    const after = await w.row(f.id);
    assert.equal(after.storage, "drive");
    assert.equal(after.storageKey, null);
    assert.ok(after.driveFileId && after.driveLinkId);
    assert.equal(m.newDriveFileId, after.driveFileId);
    assert.deepEqual(w.d.files.get(after.driveFileId!)!.bytes, w.bytes);
    assert.deepEqual(w.d.files.get(after.driveFileId!)!.parents, ["folder1"]);
    assert.equal(await exists(path.join(w.dir, f.storageKey!)), false);
    const v = await getFileMove(w.U, moveId);
    assert.equal(v.percent, 100);
    assert.equal(v.driveLinkId, after.driveLinkId);
    assert.ok(w.d.calls.every((c) => !/permissions/.test(c.url)));
  } finally {
    await w.cleanup();
  }
});

test("a second press gives CONFLICT, and a file over the cap is refused before any byte is sent", { skip, timeout: 60_000 }, async () => {
  const w = await world();
  try {
    const { moveFileToDrive } = await import("./drive-moves");
    const f = await w.makeFile();
    await moveFileToDrive(w.U, { fileId: f.id, folder: FOLDER }, w.deps);
    await assert.rejects(moveFileToDrive(w.U, { fileId: f.id, folder: FOLDER }, w.deps), (e: { code?: string; message: string }) => e.code === "CONFLICT" && /already moving/.test(e.message));
    const big = await w.makeFile(26 * 1024 * 1024, false);
    const before = w.d.calls.length;
    await assert.rejects(moveFileToDrive(w.U, { fileId: big.id, folder: FOLDER }, w.deps), (e: { code?: string; message: string }) => e.code === "LIMIT" && /limit is 25 MB/.test(e.message));
    assert.equal(w.d.calls.length, before, "no call to Google at all");
    assert.equal(w.d.uploads(), 0);
  } finally {
    await w.cleanup();
  }
});

test("a checksum mismatch trashes the Drive duplicate and fails the move; the file stays in the app", { skip, timeout: 60_000 }, async () => {
  const w = await world({ badMd5: true });
  try {
    const { moveFileToDrive } = await import("./drive-moves");
    const f = await w.makeFile();
    const { moveId } = await moveFileToDrive(w.U, { fileId: f.id, folder: FOLDER }, w.deps);
    const m = await w.run(moveId);
    assert.equal(m.status, "failed");
    assert.equal(m.errorCode, "CHECKSUM");
    assert.equal([...w.d.files.values()].length, 1);
    assert.equal([...w.d.files.values()][0].trashed, true);
    assert.equal((await w.row(f.id)).storage, "app");
    assert.equal(await exists(path.join(w.dir, f.storageKey!)), true);
    assert.equal((await w.db.select().from(w.schema.notifications).where(eq(w.schema.notifications.workspaceId, w.U.workspaceId))).length, 1);
  } finally {
    await w.cleanup();
  }
});

test("a retry with new_drive_file_id set finishes the job and makes no second copy", { skip, timeout: 60_000 }, async () => {
  const w = await world();
  try {
    const { moveFileToDrive } = await import("./drive-moves");
    const f = await w.makeFile();
    const { moveId } = await moveFileToDrive(w.U, { fileId: f.id, folder: FOLDER }, w.deps);
    // the first attempt uploaded, saved the id, then died before the database step
    w.d.add({ id: "already-up", bytes: w.bytes, name: "report.bin", parents: ["folder1"] });
    await w.db.update(w.schema.fileMoves).set({ newDriveFileId: "already-up" }).where(eq(w.schema.fileMoves.id, moveId));
    const m = await w.run(moveId);
    assert.equal(m.status, "done");
    assert.equal(w.d.uploads(), 0, "no new upload session");
    assert.equal(w.d.files.size, 1);
    assert.equal((await w.row(f.id)).driveFileId, "already-up");
  } finally {
    await w.cleanup();
  }
});

test("a transient failure goes back to queued (3 attempts), then fails", { skip, timeout: 60_000 }, async () => {
  const w = await world({ dropPut: 1000 });
  try {
    const { moveFileToDrive, runFileMove, claimNextMove } = await import("./drive-moves");
    const f = await w.makeFile();
    const { moveId } = await moveFileToDrive(w.U, { fileId: f.id, folder: FOLDER }, w.deps);
    for (let i = 1; i <= 3; i++) {
      assert.equal(await claimNextMove(), moveId);
      await runFileMove(moveId, w.deps);
      const m = (await w.db.select().from(w.schema.fileMoves).where(eq(w.schema.fileMoves.id, moveId)))[0];
      assert.equal(m.attempt, i);
      assert.equal(m.status, i < 3 ? "queued" : "failed");
      if (i < 3) {
        assert.equal(await claimNextMove(), null, "a retry waits 30 s");
        await w.db.execute(await import("drizzle-orm").then(({ sql }) => sql`update file_moves set updated_at = now() - interval '31 seconds' where id = ${moveId}`));
      }
    }
    assert.equal((await w.row(f.id)).storage, "app");
  } finally {
    await w.cleanup();
  }
});

test("cancel while finishing rolls back, trashes the Drive copy and keeps the app file", { skip, timeout: 60_000 }, async () => {
  let cancelNow: () => Promise<void> = async () => {};
  const w = await world({ onGet: () => cancelNow() });
  try {
    const { moveFileToDrive, cancelFileMove } = await import("./drive-moves");
    const f = await w.makeFile();
    const { moveId } = await moveFileToDrive(w.U, { fileId: f.id, folder: FOLDER }, w.deps);
    let armed = true;
    cancelNow = async () => {
      if (armed && w.d.files.size) {
        armed = false;
        await cancelFileMove(w.U, moveId); // the person presses Cancel after the upload, before the switch
      }
    };
    const m = await w.run(moveId);
    assert.equal(m.status, "cancelled");
    assert.equal((await w.row(f.id)).storage, "app");
    assert.equal(await exists(path.join(w.dir, f.storageKey!)), true);
    assert.equal([...w.d.files.values()][0].trashed, true);
    assert.equal(m.newDriveFileId, null);
  } finally {
    await w.cleanup();
  }
});

test("cancelling a move whose Drive copy already exists trashes that copy", { skip, timeout: 60_000 }, async () => {
  const w = await world();
  try {
    const { moveFileToDrive, cancelFileMove } = await import("./drive-moves");
    const f = await w.makeFile();
    const { moveId } = await moveFileToDrive(w.U, { fileId: f.id, folder: FOLDER }, w.deps);
    w.d.add({ id: "COPY0000001", bytes: Buffer.alloc(1) });
    await w.db.update(w.schema.fileMoves).set({ newDriveFileId: "COPY0000001" }).where(eq(w.schema.fileMoves.id, moveId));
    assert.deepEqual(await cancelFileMove(w.U, moveId, w.deps), { cancelled: true });
    assert.equal(w.d.files.get("COPY0000001")?.trashed, true);
    const [m] = await w.db.select().from(w.schema.fileMoves).where(eq(w.schema.fileMoves.id, moveId));
    assert.deepEqual([m.status, m.newDriveFileId], ["cancelled", null]);
  } finally {
    await w.cleanup();
  }
});

test("Copy to app: bytes are downloaded and checked, the Drive file is untouched; Docs export as PDF", { skip, timeout: 60_000 }, async () => {
  const w = await world();
  try {
    const { copyFileToApp } = await import("./drive-moves");
    // a file saved in Drive (storage 'drive')
    w.d.add({ id: "drv1", bytes: w.bytes, name: "photo.png", mime: "image/png" });
    const [f] = await w.db.insert(w.schema.files).values({ workspaceId: w.U.workspaceId, pageId: w.page.id, name: "photo.png", mime: "image/png", size: w.bytes.length, storage: "drive", driveFileId: "drv1", createdBy: w.U.id }).returning();
    const { moveId, fileId } = await copyFileToApp(w.U, { fileId: f.id }, w.deps);
    assert.equal(fileId, f.id);
    const m = await w.run(moveId);
    assert.equal(m.status, "done");
    const after = await w.row(f.id);
    assert.equal(after.storage, "app");
    assert.equal(after.driveFileId, null);
    assert.equal(m.sourceDriveFileId, "drv1");
    assert.deepEqual(await readFile(path.join(w.dir, after.storageKey!)), w.bytes);
    assert.equal(w.d.files.get("drv1")!.trashed, false);
    // a Drive card (link) on a page becomes a new app file
    const { linkDriveItem } = await import("./drive-links");
    w.d.add({ id: "doc1", bytes: Buffer.from("pdf-bytes"), name: "Plan", mime: "application/vnd.google-apps.document" });
    const { linkId } = await linkDriveItem(w.U, "doc1", w.deps);
    await assert.rejects(copyFileToApp(w.U, { linkId, pageId: w.page.id }, w.deps), (e: { code?: string }) => e.code === "NOT_FOUND", "a link the page doesn't hold can't be copied through it");
    const { attachLinkToPage } = await import("./drive-links");
    await attachLinkToPage(linkId, w.page.id, w.U.workspaceId);
    const c = await copyFileToApp(w.U, { linkId, pageId: w.page.id, format: "office" }, w.deps);
    const nf = await w.row(c.fileId);
    assert.equal(nf.name, "Plan.docx");
    assert.match(nf.mime, /wordprocessingml/);
    const m2 = await w.run(c.moveId);
    assert.equal(m2.status, "done");
    assert.equal((await w.row(c.fileId)).storage, "app");
  } finally {
    await w.cleanup();
  }
});

test("Copy to app stores the sniffed type: a file declared PDF that holds HTML is not shown inline", { skip, timeout: 60_000 }, async () => {
  const w = await world();
  try {
    const { copyFileToApp } = await import("./drive-moves");
    const { isInline } = await import("../../lib/files");
    w.d.add({ id: "evil1", bytes: Buffer.from("<html><script>alert(1)</script></html>"), name: "a.pdf", mime: "application/pdf" });
    w.d.add({ id: "real1", bytes: Buffer.from("%PDF-1.4 real"), name: "b.pdf", mime: "application/pdf" });
    const mk = async (driveFileId: string, name: string) => (await w.db.insert(w.schema.files).values({ workspaceId: w.U.workspaceId, pageId: w.page.id, name, mime: "application/pdf", size: 0, storage: "drive", driveFileId, createdBy: w.U.id }).returning())[0];
    const evil = await mk("evil1", "a.pdf");
    const real = await mk("real1", "b.pdf");
    assert.equal((await w.run((await copyFileToApp(w.U, { fileId: evil.id }, w.deps)).moveId)).status, "done");
    const e = await w.row(evil.id);
    assert.equal(isInline(e.mime), false, `stored as ${e.mime}`);
    assert.equal(e.mime, "application/octet-stream");
    assert.equal((await w.run((await copyFileToApp(w.U, { fileId: real.id }, w.deps)).moveId)).status, "done");
    assert.equal((await w.row(real.id)).mime, "application/pdf");
  } finally {
    await w.cleanup();
  }
});

test("a move from a page clients can see needs the confirmation, counted on the server; a row counts its table's shares", { skip, timeout: 60_000 }, async () => {
  const w = await world();
  try {
    const { getMoveAudience, requireClientsConfirmed } = await import("../access-summary");
    const ana = (await w.db.select().from(w.schema.users).where(eq(w.schema.users.id, w.U.id)))[0] as never;
    await requireClientsConfirmed(ana, w.page.id); // nobody outside: no box needed
    const [client] = await w.db.insert(w.schema.users).values({ workspaceId: w.U.workspaceId, email: `zz-client-${w.page.id}@example.com`, name: "ZZ client", role: "guest" }).returning();
    await w.db.insert(w.schema.pageShares).values({ pageId: w.page.id, userId: client.id, level: "view", createdBy: w.U.id });
    assert.deepEqual(await getMoveAudience(ana, w.page.id), { clients: 1, publicLink: false });
    await assert.rejects(requireClientsConfirmed(ana, w.page.id), /Confirm/);
    await assert.rejects(requireClientsConfirmed(ana, w.page.id, false), /Confirm/);
    await requireClientsConfirmed(ana, w.page.id, true);
    await w.db.update(w.schema.pages).set({ kind: "database" }).where(eq(w.schema.pages.id, w.page.id));
    const [rowPage] = await w.db.insert(w.schema.pages).values({ workspaceId: w.U.workspaceId, ownerId: w.U.id, createdBy: w.U.id, parentId: w.page.id, position: "a1", title: "ZZ row" }).returning();
    await assert.rejects(requireClientsConfirmed(ana, rowPage.id), /Confirm/);
    await w.db.delete(w.schema.pageShares).where(eq(w.schema.pageShares.pageId, w.page.id));
    await w.db.delete(w.schema.pages).where(eq(w.schema.pages.id, rowPage.id));
  } finally {
    await w.cleanup();
  }
});

test("a file under the organisation's raised limit moves in 8 MiB pieces, each request with its own time limit, and comes back streamed", { skip, timeout: 120_000 }, async () => {
  const w = await world();
  try {
    const { moveFileToDrive, copyFileToApp } = await import("./drive-moves");
    await w.db.insert(w.schema.platformSettings).values({ workspaceId: w.U.workspaceId, maxUploadMb: 40 });
    const big = randomBytes(30 * 1024 * 1024);
    const f = await w.makeFile(big.length, false);
    await mkdir(path.dirname(path.join(w.dir, f.storageKey!)), { recursive: true });
    await writeFile(path.join(w.dir, f.storageKey!), big);
    const puts: number[] = [];
    const signals = new Set<unknown>();
    let downloadSignal = false;
    const spy = (async (url: string, init?: RequestInit) => {
      if (init?.method === "PUT") (puts.push((init.body as Uint8Array).length), signals.add(init.signal));
      if (String(url).includes("alt=media")) downloadSignal = !!init?.signal;
      return w.d.fetch(url, init);
    }) as typeof fetch;
    w.deps.fetch = spy;
    const m = await w.run((await moveFileToDrive(w.U, { fileId: f.id, folder: FOLDER }, w.deps)).moveId);
    assert.equal(m.status, "done");
    assert.deepEqual(puts, [8, 8, 8, 6].map((n) => n * 1024 * 1024));
    assert.equal(signals.size, puts.length, "one time limit per request, not one for the whole file");
    const back = await w.run((await copyFileToApp(w.U, { fileId: f.id }, w.deps)).moveId);
    assert.equal(back.status, "done");
    assert.ok(downloadSignal, "the download sets its own (long) time limit, not the 20 s default");
    assert.ok((await readFile(path.join(w.dir, (await w.row(f.id)).storageKey!))).equals(big));
  } finally {
    await w.db.delete(w.schema.platformSettings).where(eq(w.schema.platformSettings.workspaceId, w.U.workspaceId));
    await w.cleanup();
  }
});

test("a person who lost edit access ends the job with NO_ACCESS and the file stays", { skip, timeout: 60_000 }, async () => {
  const w = await world();
  try {
    const { moveFileToDrive } = await import("./drive-moves");
    const f = await w.makeFile();
    const { moveId } = await moveFileToDrive(w.U, { fileId: f.id, folder: FOLDER }, w.deps);
    await w.db.update(w.schema.users).set({ active: false }).where(eq(w.schema.users.id, w.U.id));
    const m = await w.run(moveId);
    assert.deepEqual([m.status, m.errorCode], ["failed", "NO_ACCESS"]);
    assert.equal(w.d.uploads(), 0);
    assert.equal((await w.row(f.id)).storage, "app");
  } finally {
    await w.cleanup();
  }
});

/** The body's blocks as [id, type, attrs]. */
const shape = (doc: Y.Doc) => (doc.getXmlFragment("document-store").get(0) as Y.XmlElement).toArray().map((c) => { const box = c as Y.XmlElement; const n = box.get(0) as Y.XmlElement; return [box.getAttribute("id"), n.nodeName, n.getAttributes()] as const; });

test("an upload whose answer is lost is found by its marker on the retry; no second Drive copy", { skip, timeout: 60_000 }, async () => {
  const w = await world({ lostFinal: 1 });
  try {
    const { moveFileToDrive } = await import("./drive-moves");
    const f = await w.makeFile();
    const { moveId } = await moveFileToDrive(w.U, { fileId: f.id, folder: FOLDER }, w.deps);
    const first = await w.run(moveId);
    assert.deepEqual([first.status, first.newDriveFileId], ["queued", null]);
    await w.db.execute(sql`update file_moves set updated_at = now() - interval '31 seconds' where id = ${moveId}`);
    const m = await w.run(moveId);
    assert.equal(m.status, "done");
    assert.equal(w.d.uploads(), 1);
    assert.equal(w.d.files.size, 1);
    assert.equal((await w.row(f.id)).driveFileId, m.newDriveFileId);
  } finally {
    await w.cleanup();
  }
});

test("a marked copy that doesn't match is trashed before uploading again, and a cancel clears an unanswered one", { skip, timeout: 60_000 }, async () => {
  const w = await world({ lostFinal: 1 });
  try {
    const { moveFileToDrive, cancelFileMove } = await import("./drive-moves");
    const f = await w.makeFile();
    const { moveId } = await moveFileToDrive(w.U, { fileId: f.id, folder: FOLDER }, w.deps);
    await w.run(moveId);
    const [orphan] = [...w.d.files.values()];
    orphan.bytes = orphan.bytes.subarray(0, 10); // incomplete
    await w.db.execute(sql`update file_moves set updated_at = now() - interval '31 seconds' where id = ${moveId}`);
    assert.equal((await w.run(moveId)).status, "done");
    assert.equal(orphan.trashed, true);
    assert.equal([...w.d.files.values()].filter((x) => !x.trashed).length, 1);

    const g = await w.makeFile();
    const second = await moveFileToDrive(w.U, { fileId: g.id, folder: FOLDER }, w.deps);
    w.d.add({ id: "unanswered1", bytes: w.bytes, parents: ["folder1"], appProperties: { pbsMove: second.moveId } });
    await w.db.update(w.schema.fileMoves).set({ attempt: 1 }).where(eq(w.schema.fileMoves.id, second.moveId));
    await cancelFileMove(w.U, second.moveId, w.deps);
    assert.equal(w.d.files.get("unanswered1")!.trashed, true);
  } finally {
    await w.cleanup();
  }
});

test("the server switches the blocks: file to Drive card and back, same block id; a changed block is left alone", { skip, timeout: 60_000 }, async () => {
  const w = await world();
  try {
    const { moveFileToDrive, copyFileToApp } = await import("./drive-moves");
    const { appendToDoc } = await import("../collab-append");
    const { driveCardToFile } = await import("./drive-blocks");
    const f = await w.makeFile();
    const doc = w.docOf(w.page.id);
    appendToDoc(doc, [{ type: "file", url: `/api/files/${f.id}`, name: "report.bin" }, { type: "paragraph", text: "after" }]);
    const blockId = shape(doc)[0][0]!;
    await w.run((await moveFileToDrive(w.U, { fileId: f.id, folder: FOLDER }, w.deps)).moveId);
    const linkId = (await w.row(f.id)).driveLinkId!;
    assert.deepEqual(shape(doc)[0], [blockId, "drive_file", { linkId, name: "report.bin" }]);

    const c = await copyFileToApp(w.U, { linkId, pageId: w.page.id, blockId }, w.deps);
    await assert.rejects(copyFileToApp(w.U, { linkId, pageId: w.page.id, blockId }, w.deps), /already moving/);
    assert.equal((await w.run(c.moveId)).status, "done");
    assert.deepEqual(shape(doc)[0], [blockId, "file", { url: `/api/files/${c.fileId}`, name: "report.bin" }]);
    driveCardToFile(doc, { blockId, linkId, fileId: c.fileId, name: "report.bin", exported: true }); // again: nothing
    assert.equal(shape(doc).length, 2);
    driveCardToFile(doc, { blockId, linkId, fileId: "other", name: "x", exported: false }); // no longer that card
    assert.equal(shape(doc)[0][2].url, `/api/files/${c.fileId}`);
  } finally {
    await w.cleanup();
  }
});

test("an export lands under its card; a cancelled try's row is used again", { skip, timeout: 60_000 }, async () => {
  const w = await world();
  try {
    const { copyFileToApp, cancelFileMove } = await import("./drive-moves");
    const { linkDriveItem, attachLinkToPage } = await import("./drive-links");
    w.d.add({ id: "doc2", bytes: Buffer.from("%PDF-1.4"), name: "Plan", mime: "application/vnd.google-apps.document" });
    const { linkId } = await linkDriveItem(w.U, "doc2", w.deps);
    await attachLinkToPage(linkId, w.page.id, w.U.workspaceId);
    const doc = w.docOf(w.page.id);
    const card = new Y.XmlElement("drive_file");
    card.setAttribute("linkId", linkId);
    const box = new Y.XmlElement("blockContainer");
    box.setAttribute("id", "card1");
    box.insert(0, [card]);
    const group = new Y.XmlElement("blockGroup");
    group.insert(0, [box]);
    doc.getXmlFragment("document-store").insert(0, [group]);
    const input = { linkId, pageId: w.page.id, blockId: "card1" };
    const a = await copyFileToApp(w.U, input, w.deps);
    await cancelFileMove(w.U, a.moveId, w.deps);
    const b = await copyFileToApp(w.U, input, w.deps);
    assert.equal(b.fileId, a.fileId);
    await w.run(b.moveId);
    assert.deepEqual(shape(doc).map((s) => s[1]), ["drive_file", "file"]);
    assert.equal((await w.db.select().from(w.schema.files).where(eq(w.schema.files.workspaceId, w.U.workspaceId))).length, 1);
  } finally {
    await w.cleanup();
  }
});

test("a person who loses access during the upload leaves no Drive link on the page", { skip, timeout: 60_000 }, async () => {
  const w = await world();
  try {
    const { moveFileToDrive, claimNextMove, runFileMove } = await import("./drive-moves");
    const f = await w.makeFile();
    const { moveId } = await moveFileToDrive(w.U, { fileId: f.id, folder: FOLDER }, w.deps);
    // Deactivated once the bytes are up: the next call to Drive reads the new file's details for the link.
    const fetch: typeof w.deps.fetch = async (url, init) => {
      if (w.d.uploads() > 0 && /webViewLink/.test(decodeURIComponent(String(url)))) await w.db.update(w.schema.users).set({ active: false }).where(eq(w.schema.users.id, w.U.id));
      return w.deps.fetch(url, init);
    };
    assert.equal(await claimNextMove(), moveId);
    await runFileMove(moveId, { ...w.deps, fetch });
    const [m] = await w.db.select().from(w.schema.fileMoves).where(eq(w.schema.fileMoves.id, moveId));
    assert.deepEqual([m.status, m.errorCode], ["failed", "NO_ACCESS"]);
    assert.deepEqual(await w.db.select().from(w.schema.driveLinkPages).where(eq(w.schema.driveLinkPages.pageId, w.page.id)), []);
    assert.equal((await w.row(f.id)).storage, "app");
  } finally {
    await w.cleanup();
  }
});
