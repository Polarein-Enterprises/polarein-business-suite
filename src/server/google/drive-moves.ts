/*
 * 7.5 GW-13: move a file to Drive and copy a Drive file into the app. The page, its blocks and their comments never change (comments
 * belong to the block). A move is one `file_moves` row run by `runFileMove` in the collab process (server/drive-moves.ts).
 *  - To Drive: the app bytes stream to a resumable Drive upload as the requester. `new_drive_file_id` is saved the moment Google returns
 *    it, before any database step, so a retry checks that file and finishes instead of uploading again. A size or md5 mismatch trashes
 *    the new Drive file and fails the job. Only after the database switch (files.storage = 'drive', drive_link_id) are the app bytes
 *    deleted.
 *  - To the app: Drive bytes (or a Google Doc/Sheet/Slides export) stream into the upload folder; the Drive file is never changed.
 * Three attempts, 30 s apart; permanent problems (no access, reconnect, mismatch) fail at once. Cancel is checked between chunks.
 * Access to the page is checked by the callers (src/server/file-move-actions.ts); this file holds no "server-only" so tsx can load it.
 * When a job finishes the page's blocks are switched here (drive-blocks.ts), never by the browser.
 * ponytail: a cancelled or failed copy from a Drive link leaves its empty `files` row (storage 'drive') for the poll; the next try from
 * that card reuses it.
 * ponytail: no sha256 de-duplication and no thumbnails column exist on `files` yet, so neither is touched (the PRD's 7.1 helpers).
 */
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rename, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { and, eq, isNotNull, ne, sql } from "drizzle-orm";
import type { Sql } from "postgres";
import type * as Y from "yjs";
import { atLeast } from "../../lib/access";
import { resolveMime } from "../../lib/files";
import { accessNow } from "../access-sql";
import { withDoc } from "../collab-append";
import { db, schema } from "../db";
import { uploadLimit } from "../general/upload-limit";
import { keyInUse } from "../file-rows";
import { storageKeyFor, uploadDir } from "../upload-paths";
import { driveCardToFile, fileBlocksToDriveCard } from "./drive-blocks";
import { invalidateFolder } from "./drive-list";
import { driveFailure, driveJson, driveRequest, DriveError, type DriveDeps } from "./drive-client";
import { attachLinkToPage, linkDriveItem, linkIdsOnPage } from "./drive-links";
import { DriveUploadMismatch, uploadToDrive } from "./drive-upload";
import { translator } from "../../i18n/translator";
import { localesFor } from "../recipient-words";

const { fileMoves: moves, files, driveFileLinks: links, users, pages, notifications } = schema;
export type FileMove = typeof moves.$inferSelect;
type Actor = { id: string; workspaceId: string; email: string; role: string };
const ctxOf = (u: Actor) => ({ workspaceId: u.workspaceId, userId: u.id, email: u.email });

/** `editPage` is a test seam: default is the live document on the collab server. */
export type MoveDeps = DriveDeps & { editPage?: (pageId: string, edit: (doc: Y.Doc) => void) => Promise<unknown> };
const MARKER = "pbsMove"; // private appProperties on the Drive file a move creates: how a retry finds an upload whose answer was lost

export const MAX_ATTEMPTS = 3;
export const RETRY_AFTER_SECONDS = 30;
const NATIVE = "application/vnd.google-apps.";
const mb = (n: number) => `${Math.ceil(n / 1024 / 1024)} MB`; // up, so an over-limit file never reads as equal to the limit
const tooBig = (n: number, max: number) => new DriveError("LIMIT", `This file is ${mb(n)} and the app's limit is ${mb(max)}.`);

const DOWNLOAD_TIMEOUT_MS = 10 * 60_000; // covers the whole body, not just the first byte

/** Export choices for Google Docs, Sheets and Slides (GW-13 logic 9). `office` is the Office format of that type. */
export const EXPORTS: Record<string, { pdf: string; office: { mime: string; ext: string } }> = {
  [`${NATIVE}document`]: { pdf: "application/pdf", office: { mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ext: "docx" } },
  [`${NATIVE}spreadsheet`]: { pdf: "application/pdf", office: { mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ext: "xlsx" } },
  [`${NATIVE}presentation`]: { pdf: "application/pdf", office: { mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation", ext: "pptx" } },
};

/* Start ---------------------------------------------------------------------------------------------------------- */

const isDuplicate = (e: unknown) => ((e as { code?: string })?.code ?? (e as { cause?: { code?: string } })?.cause?.code) === "23505";
async function insertMove(v: typeof moves.$inferInsert) {
  try {
    const [m] = await db.insert(moves).values(v).returning();
    return m;
  } catch (e) {
    if (isDuplicate(e)) throw new DriveError("CONFLICT", "This file is already moving.");
    throw e;
  }
}

/** Queues "Move to Drive" for an app file. The caller has checked edit access to the file's page. */
export async function moveFileToDrive(user: Actor, input: { fileId: string; folder: { id: string; name: string } }, deps: DriveDeps = {}): Promise<{ moveId: string }> {
  if (user.role === "guest") throw new DriveError("FORBIDDEN", "Google Drive isn't available to guests.");
  const [file] = await db.select().from(files).where(and(eq(files.id, input.fileId), eq(files.workspaceId, user.workspaceId)));
  if (!file) throw new DriveError("NOT_FOUND", "This file doesn't exist or you can't open it.");
  if (file.storage !== "app" || !file.storageKey) throw new DriveError("VALIDATION", "This file is already in Drive.");
  const { bytes: max } = await uploadLimit(user.workspaceId);
  if (file.size > max) throw tooBig(file.size, max); // before any byte is sent
  const [active] = await db.select({ id: moves.id }).from(moves).where(and(eq(moves.fileId, file.id), sql`${moves.status} in ('queued','running')`));
  if (active) throw new DriveError("CONFLICT", "This file is already moving.");
  const f = await driveJson<{ mimeType?: string; capabilities?: { canAddChildren?: boolean } }>(ctxOf(user), `/files/${encodeURIComponent(input.folder.id)}`, { query: { fields: "id,mimeType,capabilities(canAddChildren)" }, need: "save" }, deps);
  if (f.status >= 300 || f.body.mimeType !== "application/vnd.google-apps.folder" || !f.body.capabilities?.canAddChildren) throw new DriveError("VALIDATION", "You can't add files to that folder.");
  const m = await insertMove({ workspaceId: user.workspaceId, fileId: file.id, direction: "to_drive", targetFolderId: input.folder.id, targetFolderName: input.folder.name.slice(0, 300), sourceStorageKey: file.storageKey, bytesTotal: file.size, requestedBy: user.id });
  return { moveId: m.id };
}

/**
 * Queues "Copy to app". Either an existing file stored in Drive (`fileId`), or a Drive link on a page (`linkId` + `pageId`: a new
 * file row is made and the caller turns the block into a file block with it). Google Docs, Sheets and Slides export as `format`.
 * The returned `fileId` is the app file the bytes will land in.
 */
export async function copyFileToApp(user: Actor, input: { fileId?: string; linkId?: string; pageId?: string; blockId?: string; format?: "pdf" | "office" }, deps: DriveDeps = {}): Promise<{ moveId: string; fileId: string }> {
  if (user.role === "guest") throw new DriveError("FORBIDDEN", "Google Drive isn't available to guests.");
  let file: typeof files.$inferSelect | undefined;
  let driveId: string;
  if (input.fileId) {
    [file] = await db.select().from(files).where(and(eq(files.id, input.fileId), eq(files.workspaceId, user.workspaceId)));
    if (!file) throw new DriveError("NOT_FOUND", "This file doesn't exist or you can't open it.");
    if (file.storage !== "drive" || !file.driveFileId) throw new DriveError("VALIDATION", "This file is already in the app.");
    driveId = file.driveFileId;
  } else {
    // The link must be on the page the caller has edit access to, or any link id could be copied through any page.
    const linkId = input.linkId;
    const onPage = !!linkId && !!input.pageId && (await linkIdsOnPage(user, input.pageId, [linkId])).length > 0;
    const [l] = onPage && linkId ? await db.select().from(links).where(and(eq(links.id, linkId), eq(links.workspaceId, user.workspaceId))) : [];
    if (!l || l.kind !== "file") throw new DriveError("NOT_FOUND", "That Drive file isn't available.");
    driveId = l.driveFileId;
  }
  const g = await driveJson<{ id: string; name: string; mimeType: string; size?: string; trashed?: boolean }>(ctxOf(user), `/files/${encodeURIComponent(driveId)}`, { query: { fields: "id,name,mimeType,size,trashed" } }, deps);
  if (g.status === 404 || g.status === 403 || g.body.trashed) throw new DriveError("NOT_FOUND", "You can't open that file in Google Drive.");
  if (g.status >= 300) throw driveFailure(g.status, g.body);
  const ex = EXPORTS[g.body.mimeType];
  if (g.body.mimeType.startsWith(NATIVE) && !ex) throw new DriveError("VALIDATION", "This kind of Google file can't be copied to the app.");
  const size = ex ? 0 : Number(g.body.size ?? 0);
  const { bytes: max } = await uploadLimit(user.workspaceId);
  if (size > max) throw tooBig(size, max);
  const outMime = ex ? (input.format === "office" ? ex.office.mime : ex.pdf) : g.body.mimeType;
  const outName = ex ? `${g.body.name}.${input.format === "office" ? ex.office.ext : "pdf"}`.slice(0, 255) : g.body.name;
  let made = false;
  if (file) {
    if (ex) throw new DriveError("VALIDATION", "Use the Drive card to copy a Google file.");
  } else {
    // An earlier try from this card that failed or was cancelled left its row: use it again rather than leave it unused.
    const earlier = await db
      .select({ id: files.id, status: moves.status })
      .from(moves)
      .innerJoin(files, eq(files.id, moves.fileId))
      .where(and(eq(files.workspaceId, user.workspaceId), eq(files.pageId, input.pageId!), eq(files.driveLinkId, input.linkId!), eq(files.storage, "drive"), eq(files.createdBy, user.id), eq(moves.direction, "to_app"), isNotNull(moves.targetFolderId)));
    if (earlier.some((r) => r.status === "queued" || r.status === "running")) throw new DriveError("CONFLICT", "This file is already moving.");
    const row = { name: outName, mime: outMime, size, driveFileId: driveId };
    const reuse = earlier.find((r) => r.status !== "done" && !earlier.some((o) => o.id === r.id && o.status === "done"));
    if (reuse) [file] = await db.update(files).set(row).where(eq(files.id, reuse.id)).returning();
    else {
      [file] = await db.insert(files).values({ ...row, workspaceId: user.workspaceId, pageId: input.pageId, storage: "drive", driveLinkId: input.linkId, createdBy: user.id }).returning();
      made = true;
    }
  }
  try {
    // A copy from a card keeps the card's block id in target_folder_id (unused for to_app otherwise), for the switch at the end.
    const m = await insertMove({ workspaceId: user.workspaceId, fileId: file.id, direction: "to_app", sourceDriveFileId: driveId, targetFolderId: input.fileId ? null : input.blockId ?? "", bytesTotal: size, requestedBy: user.id });
    return { moveId: m.id, fileId: file.id };
  } catch (e) {
    if (made) await db.delete(files).where(eq(files.id, file.id)); // the placeholder row made just above
    throw e;
  }
}

/* Poll and cancel ------------------------------------------------------------------------------------------------ */

export type FileMoveView = { id: string; fileId: string; direction: "to_drive" | "to_app"; status: FileMove["status"]; percent: number; bytesDone: number; bytesTotal: number; folderName: string | null; /** After a move to Drive: the link the block switches to. */ driveLinkId: string | null; errorCode: string | null; errorMessage: string | null };

/** What the toast shows (polled every 2 s). Only the person who started the move reads it. */
export async function getFileMove(user: Pick<Actor, "id" | "workspaceId">, moveId: string): Promise<FileMoveView> {
  const [m] = await db.select().from(moves).where(and(eq(moves.id, moveId), eq(moves.workspaceId, user.workspaceId), eq(moves.requestedBy, user.id)));
  if (!m) throw new DriveError("NOT_FOUND", "That move isn't available.");
  const [f] = await db.select({ driveLinkId: files.driveLinkId }).from(files).where(eq(files.id, m.fileId));
  const percent = m.status === "done" ? 100 : m.bytesTotal > 0 ? Math.min(99, Math.floor((m.bytesDone / m.bytesTotal) * 100)) : 0;
  return { id: m.id, fileId: m.fileId, direction: m.direction, status: m.status, percent, bytesDone: m.bytesDone, bytesTotal: m.bytesTotal, folderName: m.targetFolderName, driveLinkId: m.status === "done" && m.direction === "to_drive" ? f?.driveLinkId ?? null : null, errorCode: m.errorCode, errorMessage: m.errorMessage };
}

/** Stops a queued or running move. The worker notices between chunks and cleans up. */
export async function cancelFileMove(user: Pick<Actor, "id" | "workspaceId">, moveId: string, deps: DriveDeps = {}): Promise<{ cancelled: boolean }> {
  const [r] = await db.update(moves).set({ status: "cancelled", finishedAt: new Date(), updatedAt: new Date() }).where(and(eq(moves.id, moveId), eq(moves.workspaceId, user.workspaceId), eq(moves.requestedBy, user.id), sql`${moves.status} in ('queued','running')`)).returning();
  if (r?.direction === "to_drive") await trashLeftovers(r, r.newDriveFileId, deps).catch(() => {}); // an earlier try may have left a copy
  return { cancelled: !!r };
}
/* Worker --------------------------------------------------------------------------------------------------------- */

/** Takes the next job: a queued one (a retry waits 30 s), or a running one nobody has touched for 10 minutes (the process died). */
export async function claimNextMove(): Promise<string | null> {
  const rows = await db.execute<{ id: string }>(sql`
    update file_moves set status = 'running', attempt = attempt + 1, started_at = coalesce(started_at, now()), updated_at = now()
    where id = (select id from file_moves
                where (status = 'queued' and (attempt = 0 or updated_at < now() - make_interval(secs => ${RETRY_AFTER_SECONDS})))
                   or (status = 'running' and updated_at < now() - interval '10 minutes')
                order by created_at limit 1 for update skip locked)
    returning id`);
  return rows[0]?.id ?? null;
}

class Cancelled extends Error {}
class Permanent extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}
const PERMANENT = new Set(["NEEDS_RECONNECT", "NOT_CONNECTED", "SCOPE_MISSING", "FORBIDDEN", "NOT_FOUND", "VALIDATION", "LIMIT"]);

/** Runs one claimed job (status 'running') to done, back to queued for a retry, or failed. Never throws. */
export async function runFileMove(moveId: string, deps: MoveDeps = {}): Promise<void> {
  const [m] = await db.select().from(moves).where(and(eq(moves.id, moveId), eq(moves.status, "running")));
  if (!m) return;
  const [file] = await db.select().from(files).where(eq(files.id, m.fileId));
  const [who] = await db.select({ id: users.id, workspaceId: users.workspaceId, email: users.email, role: users.role }).from(users).where(eq(users.id, m.requestedBy));
  try {
    if (!file || !who) throw new Permanent("NOT_FOUND", "The file or the person is gone.");
    let lastTick = 0;
    // Between chunks: stop if cancelled; save progress at most twice a second.
    const tick = async (done: number) => {
      const now = Date.now();
      if (now - lastTick < 500) return;
      lastTick = now;
      const r = await db.update(moves).set({ bytesDone: done, updatedAt: new Date() }).where(and(eq(moves.id, m.id), eq(moves.status, "running"))).returning({ id: moves.id });
      if (!r.length) throw new Cancelled();
    };
    await mustStillEdit(who.id, file);
    if (m.direction === "to_drive") await toDrive(m, file, who, tick, deps);
    else await toApp(m, file, who, tick, deps);
  } catch (e) {
    if (e instanceof Cancelled) return void (await cleanup(m, file, deps));
    const code = e instanceof Permanent ? e.code : e instanceof DriveError ? (e.code === "FORBIDDEN" || e.code === "NOT_FOUND" ? "NO_ACCESS" : e.code) : "FAILED";
    const permanent = e instanceof Permanent || (e instanceof DriveError && PERMANENT.has(e.code));
    const message = e instanceof Permanent || e instanceof DriveError ? e.message : "Something went wrong. Try again.";
    if (!(e instanceof Permanent || e instanceof DriveError)) console.error("[drive-moves]", e instanceof Error ? e.message : e);
    if (!permanent && m.attempt < MAX_ATTEMPTS) {
      await db.update(moves).set({ status: "queued", updatedAt: new Date() }).where(and(eq(moves.id, m.id), eq(moves.status, "running")));
      return;
    }
    const r = await db.update(moves).set({ status: "failed", errorCode: code, errorMessage: message, finishedAt: new Date(), updatedAt: new Date() }).where(and(eq(moves.id, m.id), eq(moves.status, "running"))).returning({ id: moves.id });
    await cleanup(m, file, deps);
    if (r.length) await notifyFailure(m, file, message);
  }
}

/** Leftovers of a cancelled or failed job: a half-written local file; a Drive copy this job made (moved to Google's trash). */
async function cleanup(m: FileMove, file: typeof files.$inferSelect | undefined, deps: DriveDeps) {
  if (m.direction === "to_app" && file) await unlink(partialPath(m, file)).catch(() => {});
  if (m.direction === "to_drive") {
    const [fresh] = await db.select({ id: moves.newDriveFileId, status: moves.status }).from(moves).where(eq(moves.id, m.id));
    if (fresh && fresh.status !== "done") await trashLeftovers(m, fresh.id, deps).catch(() => {});
  }
}
async function trashDriveCopy(m: FileMove, driveId: string, deps: DriveDeps) {
  const [who] = await db.select({ id: users.id, workspaceId: users.workspaceId, email: users.email }).from(users).where(eq(users.id, m.requestedBy));
  if (!who) return;
  await driveRequest(ctxOf({ ...who, role: "member" }), `/files/${encodeURIComponent(driveId)}`, { method: "PATCH", need: "save", json: { trashed: true } }, deps);
  await db.update(moves).set({ newDriveFileId: null }).where(eq(moves.id, m.id));
}

/** Drive files carrying this move's marker in its target folder (not trashed). */
async function markedCopies(m: FileMove, who: Actor | Pick<Actor, "id" | "workspaceId" | "email">, deps: DriveDeps) {
  const q = `'${(m.targetFolderId ?? "").replace(/['\\]/g, "")}' in parents and appProperties has { key='${MARKER}' and value='${m.id}' } and trashed = false`;
  const r = await driveJson<{ files?: { id: string; size?: string; md5Checksum?: string }[] }>(ctxOf(who as Actor), "/files", { query: { q, fields: "files(id,size,md5Checksum)", includeItemsFromAllDrives: true, corpora: "allDrives" }, need: "save" }, deps);
  if (r.status >= 300) throw driveFailure(r.status, r.body);
  return r.body.files ?? [];
}

/** A failed or cancelled move leaves nothing in Drive: the saved id, and anything marked (an upload whose answer never came). */
async function trashLeftovers(m: FileMove, saved: string | null, deps: DriveDeps) {
  if (saved) return trashDriveCopy(m, saved, deps);
  if (!m.attempt) return; // never ran
  const [who] = await db.select({ id: users.id, workspaceId: users.workspaceId, email: users.email }).from(users).where(eq(users.id, m.requestedBy));
  if (who) for (const f of await markedCopies(m, who, deps)) await trashDriveCopy(m, f.id, deps);
}

/** The page's blocks follow the file, with the requester's rights as they are now. A trashed page is left as it is. */
async function switchBlocks(m: FileMove, file: typeof files.$inferSelect, who: Actor, edit: (doc: Y.Doc) => void, deps: MoveDeps) {
  if (!file.pageId) return;
  try {
    const [p] = await db.select({ deletedAt: pages.deletedAt }).from(pages).where(eq(pages.id, file.pageId));
    if (!p || p.deletedAt) return;
    await mustStillEdit(who.id, file);
    await (deps.editPage ?? withDoc)(file.pageId, edit);
  } catch (e) {
    console.error("[drive-moves] page not updated", e instanceof Error ? e.message : e);
    await notifyFailure(m, file, "The file was saved, but the page couldn't be updated.");
  }
}

async function notifyFailure(m: FileMove, file: typeof files.$inferSelect | undefined, message: string) {
  let pageId = file?.pageId ?? null;
  if (!pageId) pageId = (await db.select({ id: pages.id }).from(pages).where(and(eq(pages.workspaceId, m.workspaceId), eq(pages.ownerId, m.requestedBy))).limit(1))[0]?.id ?? null;
  if (!pageId) return;
  const locale = await localesFor(db, [m.requestedBy]);
  const t = translator(locale(m.requestedBy).language, "server.google");
  const name = file?.name ?? t("theFile");
  const subject = m.direction === "to_drive" ? t("moveFailed", { file: name }) : t("copyFailed", { file: name });
  await db.insert(notifications).values({ workspaceId: m.workspaceId, userId: m.requestedBy, actorId: null, pageId, kind: "drive_move_failed", sourceId: `drive-move:${m.id}`, detail: { subject, message, label: "Google Drive", href: `/p/${pageId}` } as never }).onConflictDoNothing();
}

/** A person removed, or without edit access to the page any more, ends the job (GW-13 logic 13). A trashed page doesn't. */
async function mustStillEdit(userId: string, file: typeof files.$inferSelect) {
  const a = await accessNow((db as unknown as { $client: Sql }).$client, userId, file.pageId ?? "");
  const ok = a.personOk && (file.pageId ? !!a.level && atLeast(a.level, "edit") : file.createdBy === userId);
  if (!ok) throw new Permanent("NO_ACCESS", "You can't change this file any more.");
}

/* To Drive ------------------------------------------------------------------------------------------------------- */

async function md5OfFile(full: string) {
  const h = createHash("md5");
  for await (const c of createReadStream(full)) h.update(c as Buffer);
  return h.digest("hex");
}

async function toDrive(m: FileMove, file: typeof files.$inferSelect, who: Actor, tick: (n: number) => Promise<void>, deps: MoveDeps) {
  const ctx = ctxOf(who);
  if (!m.sourceStorageKey || !m.targetFolderId) throw new Permanent("VALIDATION", "This move is missing its file or folder.");
  const full = path.join(uploadDir(), m.sourceStorageKey);
  const st = await stat(full).catch(() => null);
  if (!st?.isFile()) throw new Permanent("NOT_FOUND", "The file's bytes are no longer in the app.");
  let driveId = m.newDriveFileId;
  if (driveId) {
    // A retry: the copy may already be in Drive. Check it instead of uploading again.
    const r = await driveJson<{ md5Checksum?: string; size?: string; trashed?: boolean }>(ctx, `/files/${encodeURIComponent(driveId)}`, { query: { fields: "id,md5Checksum,size,trashed" } }, deps);
    if (r.status === 404 || r.body.trashed) driveId = null;
    else if (r.status >= 300) throw driveFailure(r.status, r.body);
    else if (Number(r.body.size) !== st.size || r.body.md5Checksum !== (await md5OfFile(full))) {
      await trashDriveCopy(m, driveId, deps);
      throw new Permanent("CHECKSUM", "Google's copy doesn't match the original. Nothing was changed.");
    }
  }
  if (!driveId && m.attempt > 1) {
    // An earlier try may have uploaded the file and never heard back.
    const md5 = await md5OfFile(full);
    for (const f of await markedCopies(m, who, deps)) {
      if (!driveId && Number(f.size) === st.size && f.md5Checksum === md5) {
        driveId = f.id;
        await db.update(moves).set({ newDriveFileId: driveId, md5Checksum: md5 }).where(eq(moves.id, m.id));
      } else await trashDriveCopy(m, f.id, deps);
    }
  }
  if (!driveId) {
    try {
      const up = await uploadToDrive(ctx, { name: file.name, mime: file.mime, size: st.size, folderId: m.targetFolderId, appProperties: { [MARKER]: m.id }, source: () => Readable.toWeb(createReadStream(full)) as ReadableStream<Uint8Array>, onProgress: tick, onCreated: async (id) => void (await db.update(moves).set({ newDriveFileId: id }).where(eq(moves.id, m.id))) }, deps);
      driveId = up.id;
      await db.update(moves).set({ md5Checksum: up.md5, bytesDone: st.size }).where(eq(moves.id, m.id));
    } catch (e) {
      if (e instanceof DriveUploadMismatch) {
        if (e.id) await trashDriveCopy(m, e.id, deps).catch(() => {});
        throw new Permanent("CHECKSUM", "Google's copy doesn't match the original. Nothing was changed.");
      }
      throw e;
    }
  }
  const { linkId } = await linkDriveItem(who, driveId, deps);
  await db.transaction(async (tx) => {
    // Asked first: a person removed during the upload must not leave the link on the page.
    await mustStillEdit(who.id, file);
    if (file.pageId) await attachLinkToPage(linkId, file.pageId, who.workspaceId);
    const done = await tx.update(moves).set({ status: "done", bytesDone: st.size, finishedAt: new Date(), updatedAt: new Date() }).where(and(eq(moves.id, m.id), eq(moves.status, "running"))).returning({ id: moves.id });
    if (!done.length) throw new Cancelled(); // cancelled while we finished: roll back, cleanup trashes the Drive copy
    await tx.update(files).set({ storage: "drive", driveFileId: driveId, driveLinkId: linkId, storageKey: null }).where(eq(files.id, file.id));
  });
  invalidateFolder(m.targetFolderId);
  const card = { fileId: file.id, linkId, name: file.name };
  await switchBlocks(m, file, who, (doc) => fileBlocksToDriveCard(doc, card), deps);
  // Only now do the app bytes go, and only if no other file row points at them.
  // Any organisation's row, or a removed file still waiting, keeps the bytes (FL-6). This row's key is already null.
  const other = await keyInUse(m.sourceStorageKey);
  if (!other) await unlink(full).catch(() => {});
}

/* To the app ----------------------------------------------------------------------------------------------------- */

// The key comes from when the move was made, so a retry, the cleanup and the final rename all agree even across a month end.
const keyFor = (m: FileMove, file: { id: string }) => storageKeyFor(file.id, m.createdAt);
const partialPath = (m: FileMove, file: { id: string }) => path.join(uploadDir(), `${keyFor(m, file)}.part`);

async function toApp(m: FileMove, file: typeof files.$inferSelect, who: Actor, tick: (n: number) => Promise<void>, deps: MoveDeps) {
  const ctx = ctxOf(who);
  const driveId = m.sourceDriveFileId ?? file.driveFileId;
  if (!driveId) throw new Permanent("NOT_FOUND", "That Drive file isn't available.");
  const meta = await driveJson<{ mimeType: string; size?: string; md5Checksum?: string; trashed?: boolean }>(ctx, `/files/${encodeURIComponent(driveId)}`, { query: { fields: "id,mimeType,size,md5Checksum,trashed" } }, deps);
  if (meta.status >= 300 || meta.body.trashed) throw new DriveError("NOT_FOUND", "You can't open that file in Google Drive.");
  const native = meta.body.mimeType.startsWith(NATIVE);
  const { bytes: max } = await uploadLimit(file.workspaceId);
  if (!native && Number(meta.body.size ?? 0) > max) throw tooBig(Number(meta.body.size), max);
  const res = native
    ? await driveRequest(ctx, `/files/${encodeURIComponent(driveId)}/export`, { query: { mimeType: file.mime }, signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) }, deps)
    : await driveRequest(ctx, `/files/${encodeURIComponent(driveId)}`, { query: { alt: "media" }, signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) }, deps);
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: { errors?: { reason?: string }[] } };
    if (res.status === 403 && body.error?.errors?.some((x) => x.reason === "exportSizeLimitExceeded")) throw new Permanent("LIMIT", "Google can export up to 10 MB. Open it in Google and download it from there.");
    throw driveFailure(res.status, body);
  }
  const key = keyFor(m, file);
  const part = partialPath(m, file);
  await mkdir(path.dirname(part), { recursive: true });
  const md5 = createHash("md5");
  let n = 0;
  let head = Buffer.alloc(0); // first bytes, to sniff the real type (the 7.1 rule: a disguised file is never shown inline)
  try {
    // pipeline: one chunk in memory at a time, and a disk error fails the job instead of crashing the process
    await pipeline(
      Readable.fromWeb(res.body as never),
      async function* (source: AsyncIterable<Buffer>) {
        for await (const c of source) {
          if (head.length < 256) head = Buffer.concat([head, c.subarray(0, 256 - head.length)]);
          n += c.length;
          if (n > max) throw tooBig(n, max);
          md5.update(c);
          await tick(n);
          yield c;
        }
      },
      createWriteStream(part, { flags: "w" }),
    );
  } catch (e) {
    await unlink(part).catch(() => {});
    throw e;
  }
  if (!native && meta.body.md5Checksum && meta.body.md5Checksum !== md5.digest("hex")) {
    await unlink(part).catch(() => {});
    throw new Permanent("CHECKSUM", "The copy doesn't match the Drive file. Nothing was changed.");
  }
  await mustStillEdit(who.id, file);
  await rename(part, path.join(uploadDir(), key));
  try {
    await db.transaction(async (tx) => {
      const done = await tx.update(moves).set({ status: "done", bytesDone: n, bytesTotal: n, sourceDriveFileId: driveId, finishedAt: new Date(), updatedAt: new Date() }).where(and(eq(moves.id, m.id), eq(moves.status, "running"))).returning({ id: moves.id });
      if (!done.length) throw new Cancelled();
      await tx.update(files).set({ storage: "app", storageKey: key, size: n, mime: native ? file.mime : resolveMime(head, meta.body.mimeType), driveFileId: null, driveLinkId: null }).where(eq(files.id, file.id));
    });
  } catch (e) {
    await unlink(path.join(uploadDir(), key)).catch(() => {});
    throw e;
  }
  // From a Drive card (`file` is the row as it was, with its link): the card becomes the file.
  const { driveLinkId: linkId } = file;
  if (m.targetFolderId && linkId) await switchBlocks(m, file, who, (doc) => driveCardToFile(doc, { blockId: m.targetFolderId!, linkId, fileId: file.id, name: file.name, exported: native }), deps);
}
