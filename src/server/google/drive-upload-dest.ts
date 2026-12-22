/*
 * 7.5 GW-3 / GW-14: save an upload to Drive instead of the app. `getUploadDestinationOptions` tells the "Where should this go?"
 * dialog what to offer (clients only ever get the app, E4; saving off greys Drive with "Allow saving to Drive"); `uploadFileToDrive`
 * streams the bytes through the one resumable uploader (drive-upload.ts), links the new file and writes the `files` row
 * (storage 'drive', no bytes in the app). The size cap is checked before any byte is read. Page access is checked here. No
 * "server-only": tests load it (they stub that module for pages.ts).
 */
import { and, eq } from "drizzle-orm";
import { MAX_UPLOAD_BYTES } from "../../lib/files";
import { googleCaps } from "../../lib/google-scopes";
import { db, schema } from "../db";
import { requirePage } from "../pages";
import { driveJson, driveRequest, DriveError, type DriveDeps } from "./drive-client";
import { resolveUploadFolder } from "./drive-folders";
import { linkDriveItem, type LinkUser } from "./drive-links";
import { DriveUploadMismatch, uploadToDrive, type UploadSource } from "./drive-upload";

type Folder = { id: string; name: string; path: string };
export type UploadOptions = {
  /** false for clients and for people without a working Google connection: the app is the only place, so there is nothing to ask. */
  canDrive: boolean;
  /** The Drive "save" permission is granted; false greys Save to Drive with "Allow saving to Drive" (GW-14). */
  saveOn: boolean;
  default: "app" | "drive";
  folder: (Folder & { source: "page" | "ancestor" | "teamspace" | "recent"; access: "open" | "no_access" }) | null;
  recent: Folder[];
};
const APP_ONLY: UploadOptions = { canDrive: false, saveOn: false, default: "app", folder: null, recent: [] };
const mb = MAX_UPLOAD_BYTES / 1024 / 1024;
export const UPLOAD_TOO_BIG = `Files can be up to ${mb} MB.`;

export async function getUploadDestinationOptions(user: LinkUser, pageId: string, deps: DriveDeps = {}): Promise<UploadOptions> {
  if (user.role === "guest") return APP_ONLY; // clients: the app only, whatever the page (E4)
  await requirePage(user as never, pageId, "edit");
  const uc = schema.userConnections;
  const [c] = await db.select({ status: uc.status, scopes: uc.scopes, recent: uc.recentFolders }).from(uc).where(and(eq(uc.userId, user.id), eq(uc.provider, "google")));
  if (!c || c.status !== "connected") return APP_ONLY;
  const saveOn = googleCaps(c.scopes).driveWrite;
  const folder = await resolveUploadFolder(user as never, pageId, deps).catch(() => null);
  const open = saveOn && folder?.access === "open" && folder.source !== "recent";
  return {
    canDrive: true,
    saveOn,
    default: open ? "drive" : "app",
    folder: folder ? { id: folder.folderId, name: folder.name, path: folder.path, source: folder.source, access: folder.access } : null,
    recent: c.recent.slice(0, 5).map((r) => ({ id: r.id, name: r.name, path: r.path })),
  };
}

export type DriveUploadInput = { pageId: string; folderId: string; name: string; mime: string; size: number; source: UploadSource };
export type DriveUploaded = { fileId: string; url: string; linkId: string; name: string; mime: string; size: number; folderName: string };

export async function uploadFileToDrive(user: LinkUser, input: DriveUploadInput, deps: DriveDeps = {}): Promise<DriveUploaded> {
  if (user.role === "guest") throw new DriveError("FORBIDDEN", "Google Drive isn't available to guests.");
  if (input.size > MAX_UPLOAD_BYTES) throw new DriveError("LIMIT", UPLOAD_TOO_BIG); // before any byte is read or sent
  if (input.size <= 0) throw new DriveError("VALIDATION", "This file is empty.");
  const page = await requirePage(user as never, input.pageId, "edit");
  if (page.deletedAt) throw new DriveError("VALIDATION", "This page is in Trash. Restore it to add files.");
  const ctx = { workspaceId: user.workspaceId, userId: user.id, email: user.email };
  const f = await driveJson<{ name?: string; mimeType?: string; capabilities?: { canAddChildren?: boolean } }>(ctx, `/files/${encodeURIComponent(input.folderId)}`, { query: { fields: "id,name,mimeType,capabilities(canAddChildren)" }, need: "save" }, deps);
  if (f.status >= 300 || f.body.mimeType !== "application/vnd.google-apps.folder" || !f.body.capabilities?.canAddChildren) throw new DriveError("VALIDATION", "You can't add files to that folder.");
  const trash = (id: string) => driveRequest(ctx, `/files/${encodeURIComponent(id)}`, { method: "PATCH", need: "save", json: { trashed: true } }, deps).catch(() => {});
  let created = "";
  try {
    const up = await uploadToDrive(ctx, { name: input.name, mime: input.mime, size: input.size, folderId: input.folderId, source: input.source, onCreated: (id) => void (created = id) }, deps);
    const { linkId } = await linkDriveItem(user, up.id, deps);
    const [row] = await db.insert(schema.files).values({ workspaceId: user.workspaceId, pageId: input.pageId, name: input.name, mime: input.mime, size: input.size, storage: "drive", driveFileId: up.id, driveLinkId: linkId, createdBy: user.id }).returning();
    return { fileId: row.id, url: `/api/files/${row.id}`, linkId, name: row.name, mime: row.mime, size: row.size, folderName: f.body.name ?? "Drive" };
  } catch (e) {
    if (created) await trash(created); // nothing in the app points at it, so it must not linger in the person's Drive
    if (e instanceof DriveUploadMismatch) throw new DriveError("VALIDATION", "Google's copy doesn't match the original. Nothing was saved.");
    throw e;
  }
}
