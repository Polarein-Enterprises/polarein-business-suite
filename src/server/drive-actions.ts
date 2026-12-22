"use server";
/*
 * 7.5 Drive picker actions (GW-4, GW-10). Each one checks the session, refuses guests and validates its input; Google is asked
 * with the person's own token only (src/server/google/drive-client.ts). Results hold names and ids, never a token.
 */
import { z } from "zod";
import { isDriveId, type DriveCard, type DriveItem, type DriveListing, type DriveRoots } from "@/lib/drive";
import { driveAction, ctxOf, type DriveResult } from "./google/drive-action";
import { requirePage } from "./pages";
import { attachDriveLinkHere, attachLinkToPage, linkDriveItem, requestDriveAccess, resolveDriveLinks, type AccessRequestResult } from "./google/drive-links";
import { listFolderBlockItems, type FolderBlockResult } from "./google/drive-folder-block";
import { createDriveFolder, getDriveAncestors, listDriveFolder, listDriveRoots, rememberRecentFolder, searchDrive } from "./google/drive-list";

const id = z.string().refine((v) => v === "shared" || isDriveId(v), "That folder isn't valid.");
const mode = z.enum(["folder", "file", "any"]).default("any");

export async function pickerRoots(): Promise<DriveResult<DriveRoots>> {
  return driveAction((u) => listDriveRoots(ctxOf(u)));
}
export async function pickerFolder(input: { folderId: string; mode?: "folder" | "file" | "any"; cursor?: string | null; sort?: "name" | "modified"; fresh?: boolean; driveId?: string | null }): Promise<DriveResult<DriveListing>> {
  return driveAction((u) => {
    const i = z.object({ folderId: id, mode, cursor: z.string().max(500).nullish(), sort: z.enum(["name", "modified"]).default("name"), fresh: z.boolean().default(false), driveId: z.string().max(100).nullish() }).parse(input);
    return listDriveFolder(ctxOf(u), i.folderId, i);
  });
}
export async function pickerSearch(input: { text: string; folderId?: string | null; mode?: "folder" | "file" | "any"; cursor?: string | null }): Promise<DriveResult<DriveListing>> {
  return driveAction((u) => {
    const i = z.object({ text: z.string().max(200), folderId: id.nullish(), mode, cursor: z.string().max(500).nullish() }).parse(input);
    return searchDrive(ctxOf(u), i.text, i);
  });
}
export async function pickerAncestors(folderId: string): Promise<DriveResult<{ id: string; name: string }[]>> {
  return driveAction((u) => getDriveAncestors(ctxOf(u), id.parse(folderId)));
}
export async function pickerNewFolder(parentId: string, name: string): Promise<DriveResult<DriveItem>> {
  return driveAction((u) => createDriveFolder(ctxOf(u), id.parse(parentId), z.string().max(300).parse(name)));
}
/** The picker calls this when a folder is confirmed for an upload, move or new file: it goes to the front of Recent. */
export async function pickerChose(input: { id: string; driveId: string | null; name: string; path: string }): Promise<DriveResult<null>> {
  return driveAction(async (u) => {
    const i = z.object({ id, driveId: z.string().max(100).nullable(), name: z.string().max(255), path: z.string().max(500) }).parse(input);
    await rememberRecentFolder(ctxOf(u), i);
    return null;
  });
}

/* Links (GW-6, GW-7) ---------------------------------------------------------------------------------------- */

const uuid = z.string().uuid();
/** Links a Drive file the person can open onto a page (or a table row's page). Needs Edit on that page. */
export async function linkDriveFile(input: { pageId: string; driveFileId: string }): Promise<DriveResult<{ linkId: string; card: DriveCard }>> {
  return driveAction(async (u) => {
    const i = z.object({ pageId: uuid, driveFileId: z.string().refine(isDriveId, "That file isn't valid.") }).parse(input);
    await requirePage(u, i.pageId, "edit");
    const l = await linkDriveItem(u, i.driveFileId);
    await attachLinkToPage(l.linkId, i.pageId, u.workspaceId);
    return l;
  });
}
/** An editor's pasted or copied Drive block re-links on this page, only when they can open the file in Google themselves. */
export async function attachLinkHere(input: { pageId: string; linkId: string }): Promise<DriveResult<null>> {
  return driveAction(async (u) => {
    const i = z.object({ pageId: uuid, linkId: uuid }).parse(input);
    await attachDriveLinkHere(u, i.pageId, i.linkId);
    return null;
  });
}
/** What this viewer is shown for each link id (names only unless Google lets them open it). `fresh` is "Check again". */
export async function resolveLinks(input: { pageId: string; linkIds: string[]; fresh?: boolean }): Promise<DriveResult<DriveCard[]>> {
  const i = z.object({ pageId: uuid, linkIds: z.array(uuid).max(200), fresh: z.boolean().optional() }).safeParse(input);
  if (!i.success) return { ok: false, error: "Those links aren't valid.", code: "VALIDATION" };
  const ids = i.data.linkIds;
  return driveAction(async (u) => {
    return resolveDriveLinks(u, ids, { pageId: i.data.pageId, fresh: i.data.fresh });
  }, { guests: true }); // a client gets the name and "Open in Google", never a Google call
}
export async function requestAccess(input: { pageId: string; linkId: string; message?: string | null }): Promise<DriveResult<AccessRequestResult>> {
  return driveAction(async (u) => {
    const i = z.object({ pageId: uuid, linkId: uuid, message: z.string().max(300).nullish() }).parse(input);
    return requestDriveAccess(u, i.pageId, i.linkId, i.message ?? null);
  });
}

/* Drive folder block (GW-8) ---------------------------------------------------------------------------------- */

/** One page of the folder linked by a `drive_folder` block (or of a subfolder inside it), as this viewer. Clients get the name only. */
export async function listFolderBlock(input: { pageId: string; linkId: string; subfolderId?: string | null; cursor?: string | null; sort?: "name" | "modified"; fresh?: boolean }): Promise<DriveResult<FolderBlockResult>> {
  const i = z.object({ pageId: uuid, linkId: uuid, subfolderId: id.nullish(), cursor: z.string().max(500).nullish(), sort: z.enum(["name", "modified"]).default("name"), fresh: z.boolean().default(false) }).safeParse(input);
  if (!i.success) return { ok: false, error: "That folder isn't valid.", code: "VALIDATION" };
  return driveAction((u) => listFolderBlockItems(u, i.data.linkId, i.data), { guests: true });
}
