/*
 * 7.5 GW-11: a blank Google Doc, Sheet or Slides file made in a chosen Drive folder, as the person (their token only, driveRequest).
 * The new file becomes a normal link and gets one google_created_files row. Sharing is never read or set: the file inherits the
 * folder's sharing in Google, and driveRequest refuses any permissions path. No "server-only": tests load it.
 */
import { isDriveId } from "../../lib/drive";
import { schema, db } from "../db";
import { DriveError, driveFailure, driveJson, type DriveDeps } from "./drive-client";
import { invalidateFolder, rememberRecentFolder } from "./drive-list";
import { attachLinkToPage, linkDriveItem, type LinkUser } from "./drive-links";

export const NEW_FILE_KINDS = { doc: "application/vnd.google-apps.document", sheet: "application/vnd.google-apps.spreadsheet", slides: "application/vnd.google-apps.presentation" } as const;
export type NewFileKind = keyof typeof NEW_FILE_KINDS;
export type CreateInput = { kind: NewFileKind; name: string; folderId: string; folderName: string; pageId?: string | null };

export async function createGoogleFile(user: LinkUser, input: CreateInput, deps: DriveDeps = {}) {
  const ctx = { workspaceId: user.workspaceId, userId: user.id, email: user.email };
  if (user.role === "guest") throw new DriveError("FORBIDDEN", "Google Drive isn't available to guests.");
  const mime = NEW_FILE_KINDS[input.kind];
  const name = input.name.trim();
  if (!mime) throw new DriveError("VALIDATION", "Pick Doc, Sheet or Slides.");
  if (!name || name.length > 255) throw new DriveError("VALIDATION", "Give the file a name of up to 255 characters.");
  if (!isDriveId(input.folderId)) throw new DriveError("VALIDATION", "Pick a folder.");
  const r = await driveJson<{ id?: string; driveId?: string }>(ctx, "/files", { method: "POST", need: "save", json: { name, mimeType: mime, parents: [input.folderId] }, query: { fields: "id,name,mimeType,webViewLink,driveId,parents" } }, deps);
  if (r.status === 403 || r.status === 404) throw new DriveError("FORBIDDEN", "You can't add files to that folder.");
  if (r.status >= 300 || !r.body.id) throw driveFailure(r.status, r.body);
  invalidateFolder(input.folderId);
  const { linkId, card } = await linkDriveItem(user, r.body.id, deps);
  if (input.pageId) await attachLinkToPage(linkId, input.pageId, user.workspaceId);
  const folderName = input.folderName.trim().slice(0, 255) || "Folder";
  await db.insert(schema.googleCreatedFiles).values({ workspaceId: user.workspaceId, linkId, kind: input.kind, name: name.slice(0, 255), parentFolderId: input.folderId, parentFolderName: folderName, inSharedDrive: !!r.body.driveId, pageId: input.pageId ?? null, createdBy: user.id }).onConflictDoNothing();
  await rememberRecentFolder(ctx, { id: input.folderId, driveId: r.body.driveId ?? null, name: folderName, path: folderName });
  return { linkId, card, inSharedDrive: !!r.body.driveId };
}
