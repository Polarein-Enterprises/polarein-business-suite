"use server";
/*
 * 7.5 GW-5 server actions: map, clear and read the Drive folder of a teamspace or a page. Teamspace changes need an owner or an
 * organisation admin (checked again inside setDriveFolderMapping); page changes need Edit on the page. Names and ids only.
 */
import { z } from "zod";
import { isDriveId } from "@/lib/drive";
import { driveAction, type DriveResult } from "./google/drive-action";
import { clearDriveFolderMapping, getDriveFolderMapping, resolveTeamspaceFolder, resolveUploadFolder, setDriveFolderMapping, type FolderScope, type ResolvedFolder } from "./google/drive-folders";
import { requirePage, requireTeamspace } from "./pages";

const uuid = z.string().uuid();
const folder = z.object({ id: z.string().refine(isDriveId, "That folder isn't valid.") });
export type OwnFolder = { name: string; path: string } | null;

export async function setTeamspaceDriveFolder(input: { teamspaceId: string; folder: { id: string } }): Promise<DriveResult<OwnFolder>> {
  return driveAction(async (u) => {
    const i = z.object({ teamspaceId: uuid, folder }).parse(input);
    const m = await setDriveFolderMapping(u, { scope: "teamspace", teamspaceId: i.teamspaceId }, i.folder);
    return { name: m.folderName, path: m.folderPath };
  });
}
export async function setPageDriveFolder(input: { pageId: string; folder: { id: string } }): Promise<DriveResult<OwnFolder>> {
  return driveAction(async (u) => {
    const i = z.object({ pageId: uuid, folder }).parse(input);
    await requirePage(u, i.pageId, "edit");
    const m = await setDriveFolderMapping(u, { scope: "page", pageId: i.pageId }, i.folder);
    return { name: m.folderName, path: m.folderPath };
  });
}
export async function clearDriveFolder(input: { teamspaceId: string } | { pageId: string }): Promise<DriveResult<null>> {
  return driveAction(async (u) => {
    const scope: FolderScope = "teamspaceId" in input ? { scope: "teamspace", teamspaceId: uuid.parse(input.teamspaceId) } : { scope: "page", pageId: uuid.parse(input.pageId) };
    if (scope.scope === "page") await requirePage(u, scope.pageId, "edit");
    await clearDriveFolderMapping(u, scope);
    return null;
  });
}
/** What this page itself maps (no Drive call), for the page menu's "Remove" row. */
export async function getPageDriveFolder(pageId: string): Promise<DriveResult<OwnFolder>> {
  return driveAction(async (u) => {
    const id = uuid.parse(pageId);
    await requirePage(u, id, "view");
    const m = await getDriveFolderMapping({ scope: "page", pageId: id });
    return m ? { name: m.folderName, path: m.folderPath } : null;
  });
}
/** The picker's "Jump to default folder": checked with the asking person's own Google access. */
export async function resolveDefaultFolder(input: { pageId?: string | null; teamspaceId?: string | null }): Promise<DriveResult<ResolvedFolder | null>> {
  return driveAction(async (u) => {
    const i = z.object({ pageId: uuid.nullish(), teamspaceId: uuid.nullish() }).parse(input);
    if (i.pageId) {
      await requirePage(u, i.pageId, "view");
      return resolveUploadFolder(u, i.pageId);
    }
    if (!i.teamspaceId) return null;
    await requireTeamspace(u, i.teamspaceId, "view");
    return resolveTeamspaceFolder(u, i.teamspaceId);
  });
}
