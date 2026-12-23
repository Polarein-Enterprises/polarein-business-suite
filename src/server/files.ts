import "server-only";
/*
 * WS-6 file storage and access.
 * ponytail: local disk only (UPLOAD_DIR, default <repo>/uploads). Saving to Drive comes with 7.5;
 * swap saveFile/openFile then, the rows and routes stay.
 * Copies, deleting for good and the 7 days before bytes go: src/server/file-rows.ts.
 * ponytail: a file merely removed from a page keeps its row and bytes until the page is deleted for good
 * (form uploads that never got a page are swept). Page-less signed-in uploads are also teamspace icons and covers.
 * ponytail: no virus scanning. Types are checked by content and risky ones download as attachments.
 */
import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import { fileIdOf, ICON_IMAGE_TYPES, isFileUrl } from "@/lib/teamspace-icon";
import { crossOrg, db, schema } from "./db";
import { isClient } from "@/lib/access";
import { AppError, myTeamspaceIds, pageAccess, requirePage } from "./pages";
import type { CurrentUser } from "./session";
import { dropFiles, removalOf } from "./file-rows";
import { storageKeyFor, uploadDir } from "./upload-paths";


/** Low-level file persistence shared by signed-in uploads and public form submissions. */
export async function saveFileBytes(workspaceId: string, createdBy: string, input: { bytes: Uint8Array; name: string; mime: string; pageId: string | null }, keyPrefix = "") {
  const id = randomUUID();
  const now = new Date();
  const storageKey = `${keyPrefix}${storageKeyFor(id, now)}`;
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

/** Deletes file rows and their bytes (a failed form submission's uploads, which nothing else links to). */
export async function deleteFiles(ids: string[]) {
  if (!ids.length) return;
  const rows = await db.delete(schema.files).where(inArray(schema.files.id, ids)).returning({ storageKey: schema.files.storageKey });
  await Promise.all(rows.filter((r) => r.storageKey).map((r) => unlink(path.join(uploadDir(), r.storageKey!)).catch(() => {})));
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
    .select({ id: schema.files.id, workspaceId: schema.files.workspaceId })
    .from(schema.files)
    .where(sql`${schema.files.pageId} is null and ${schema.files.storageKey} like 'forms/%' and ${schema.files.createdAt} < now() - interval '24 hours'`)
    .limit(500);
  for (const ws of new Set(rows.map((r) => r.workspaceId))) await db.transaction((tx) => dropFiles(tx, ws, rows.filter((r) => r.workspaceId === ws).map((r) => r.id)));
}

/** Writes the bytes under yyyy/mm/<uuid> (no user-supplied path parts) and adds the row. */
export async function saveFile(user: CurrentUser, input: { bytes: Uint8Array; name: string; mime: string; pageId: string | null }) {
  if (input.pageId) {
    const page = await requirePage(user, input.pageId);
    if (page.deletedAt) throw new AppError("VALIDATION", "This page is in Trash. Restore it to add files.");
  }
  return saveFileBytes(user.workspaceId, user.id, input);
}

/**
 * A page-less file the person may see because something they can open shows it: a teamspace icon or cover (open
 * teamspaces and their own), a colleague's profile photo, the organisation logo, or a page's cover they can open.
 */
async function shownToEveryone(user: CurrentUser, id: string) {
  const url = `/api/files/${id}`;
  const { teamspaces: ts, users: u, workspaces: w, pages: p } = schema;
  const mine = await myTeamspaceIds(user);
  const [[logo], [space], [person], covered] = await Promise.all([
    db.select({ id: w.id }).from(w).where(and(eq(w.id, user.workspaceId), sql`${w.settings} -> 'org' ->> 'logoUrl' = ${url}`)),
    db
      .select({ id: ts.id })
      .from(ts)
      .where(and(eq(ts.workspaceId, user.workspaceId), or(eq(ts.iconUrl, url), eq(ts.coverUrl, url)), or(eq(ts.visibility, "open"), mine.length ? inArray(ts.id, mine) : undefined))),
    db.select({ id: u.id }).from(u).where(and(eq(u.workspaceId, user.workspaceId), sql`${u.settings} ->> 'avatarUrl' = ${url}`)),
    db.select({ id: p.id }).from(p).where(and(eq(p.workspaceId, user.workspaceId), eq(p.coverUrl, url))).limit(20),
  ]);
  if (logo || space || person) return true;
  for (const c of covered) if ((await pageAccess(user, c.id))?.level) return true;
  return false;
}

/**
 * The file row if the person may see it: its page is visible to them; or it has no page and they uploaded it, or
 * something they can open shows it (shownToEveryone). Page-less files are never open to the whole workspace.
 * R34-6: the right comes from this row and its page alone, never from another row of the same bytes.
 */
export async function requireFile(user: CurrentUser, id: string) {
  const [file] = await db.select().from(schema.files).where(and(eq(schema.files.id, id), eq(schema.files.workspaceId, user.workspaceId)));
  // A file kept without its page (file-rows.ts).
  const removed = file?.pageId ? undefined : await removalOf(user.workspaceId, id);
  if (!file) throw new AppError("NOT_FOUND", "This file doesn't exist or you can't open it.");
  if (file.pageId) {
    const page = await requirePage(user, file.pageId, "view");
    // 7.6 AC-11: a client opens only what their own copy of the page shows, never a file attached to an internal comment.
    if (isClient(user) && !(await (await import("./client-shell")).clientMayOpenFile(user, page, id))) throw new AppError("NOT_FOUND", "This file doesn't exist or you can't open it.");
  }
  // Kept without its page: only those who could open it on that page, whatever else shows it now; never someone who became a client since (R38-3).
  else if (removed ? isClient(user) || !removed.viewers?.includes(user.id) : file.createdBy !== user.id && !(await shownToEveryone(user, id))) throw new AppError("NOT_FOUND", "This file doesn't exist or you can't open it.");
  return file;
}

/** Size and a stream of the stored bytes (optionally a byte range), or null if the bytes are gone from disk. */
export async function openFile(storageKey: string | null) {
  if (!storageKey) return null; // Drive-stored file: no bytes on disk
  const full = path.join(uploadDir(), storageKey);
  const s = await stat(full).catch(() => null);
  if (!s?.isFile()) return null;
  return { size: s.size, stream: (range?: { start: number; end: number }) => Readable.toWeb(createReadStream(full, range)) as ReadableStream<Uint8Array> };
}

/**
 * A cover, icon, photo or logo shows its file to everyone who sees that place, so changing one to a file of ours needs
 * someone who may open the file (R38-4, R38-7). Forms send the old value along: what is already there stays.
 */
export async function requireNewFile(user: CurrentUser, next: string | null | undefined, current: string | null | undefined) {
  if (next && next !== current && isFileUrl(next)) await requireFile(user, fileIdOf(next));
}

/** The file if it's the logo (Settings ▸ Organisation ▸ General) of an organisation this email is an active member of; else null. */
export async function orgLogoFile(email: string | null, id: string) {
  if (!email) return null;
  const { files: f, workspaces: w, users: u } = schema;
  const [file] = await crossOrg(db, (q) => q // the switcher shows my other organisations' logos
    .select({ file: f })
    .from(f)
    .innerJoin(w, eq(w.id, f.workspaceId))
    .innerJoin(u, and(eq(u.workspaceId, w.id), eq(u.email, email), eq(u.active, true)))
    .where(and(eq(f.id, id), sql`${w.settings} -> 'org' ->> 'logoUrl' = ${`/api/files/${id}`}`))
    .limit(1));
  return file?.file ?? null;
}

/** An uploaded icon or logo ("/api/files/<uuid>") must be an image file in this workspace. */
export async function checkIconFile(workspaceId: string, url: string | null | undefined) {
  if (!url) return;
  const [f] = await db.select({ mime: schema.files.mime }).from(schema.files).where(and(eq(schema.files.id, fileIdOf(url)), eq(schema.files.workspaceId, workspaceId)));
  if (!f || !ICON_IMAGE_TYPES.includes(f.mime)) throw new AppError("VALIDATION", "Use a PNG, JPEG, WebP or GIF image.");
}
