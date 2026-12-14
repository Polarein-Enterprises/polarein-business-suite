import "server-only";
/*
 * WS-6 file storage and access.
 * ponytail: local disk only (UPLOAD_DIR, default <repo>/uploads). Saving to Drive comes with 7.5;
 * swap saveFile/openFile then, the rows and routes stay.
 * ponytail: orphan cleanup covers public form uploads only (storage_key "forms/...", sweepFormUploads). Any
 * other file removed from a page, or whose page is deleted for good, keeps its row (page_id set null) and its
 * bytes: page-less signed-in uploads are also teamspace icons and covers. Add a sweep against page_docs when disk use matters.
 * ponytail: no virus scanning. Types are checked by content and risky ones download as attachments.
 */
import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "./db";
import { AppError, requirePage } from "./pages";
import type { CurrentUser } from "./session";

const uploadDir = () => path.resolve(process.env.UPLOAD_DIR || path.join(process.cwd(), "uploads"));

/** Low-level file persistence shared by signed-in uploads and public form submissions. */
export async function saveFileBytes(workspaceId: string, createdBy: string, input: { bytes: Uint8Array; name: string; mime: string; pageId: string | null }, keyPrefix = "") {
  const id = randomUUID();
  const now = new Date();
  const storageKey = `${keyPrefix}${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, "0")}/${id}`;
  const full = path.join(uploadDir(), storageKey);
  await mkdir(path.dirname(full), { recursive: true });
  await writeFile(full, input.bytes, { flag: "wx" });
  try {
    const [row] = await db
      .insert(schema.files)
      .values({ id, workspaceId, pageId: input.pageId, name: input.name, mime: input.mime, size: input.bytes.byteLength, storageKey, createdBy })
      .returning();
    return row;
  } catch (e) {
    await unlink(full).catch(() => {});
    throw e;
  }
}

/** Deletes file rows and their bytes (a failed form submission's uploads). */
export async function deleteFiles(ids: string[]) {
  if (!ids.length) return;
  const rows = await db.delete(schema.files).where(inArray(schema.files.id, ids)).returning({ storageKey: schema.files.storageKey });
  await Promise.all(rows.map((r) => unlink(path.join(uploadDir(), r.storageKey)).catch(() => {})));
}

let lastSweep = 0;
/**
 * Form uploads still without a row a day later (the submission died between saving and its transaction).
 * Runs at most once an hour per process, from the form submit route.
 */
export async function sweepFormUploads(now = Date.now()) {
  if (now - lastSweep < 3_600_000) return;
  lastSweep = now;
  const rows = await db
    .select({ id: schema.files.id })
    .from(schema.files)
    .where(sql`${schema.files.pageId} is null and ${schema.files.storageKey} like 'forms/%' and ${schema.files.createdAt} < now() - interval '24 hours'`)
    .limit(500);
  await deleteFiles(rows.map((r) => r.id));
}

/** Writes the bytes under yyyy/mm/<uuid> (no user-supplied path parts) and adds the row. */
export async function saveFile(user: CurrentUser, input: { bytes: Uint8Array; name: string; mime: string; pageId: string | null }) {
  if (input.pageId) {
    const page = await requirePage(user, input.pageId);
    if (page.deletedAt) throw new AppError("VALIDATION", "This page is in Trash. Restore it to add files.");
  }
  return saveFileBytes(user.workspaceId, user.id, input);
}

/** The file row if the person may see it: its page is visible to them, or it has no page and is in their workspace. */
export async function requireFile(user: CurrentUser, id: string) {
  const [file] = await db.select().from(schema.files).where(and(eq(schema.files.id, id), eq(schema.files.workspaceId, user.workspaceId)));
  if (!file) throw new AppError("NOT_FOUND", "This file doesn't exist or you can't open it.");
  if (file.pageId) await requirePage(user, file.pageId, "view");
  return file;
}

/** Size and a stream of the stored bytes (optionally a byte range), or null if the bytes are gone from disk. */
export async function openFile(storageKey: string) {
  const full = path.join(uploadDir(), storageKey);
  const s = await stat(full).catch(() => null);
  if (!s?.isFile()) return null;
  return { size: s.size, stream: (range?: { start: number; end: number }) => Readable.toWeb(createReadStream(full, range)) as ReadableStream<Uint8Array> };
}
