"use server";
/*
 * 7.5 GW-13 actions: Move to Drive, Copy to app, the toast's poll and Cancel. Each needs edit access to the file's page (a file with
 * no page: its uploader). The work itself runs in the collab process (server/drive-moves.ts).
 */
import { z } from "zod";
import { isDriveId } from "@/lib/drive";
import { cancelFileMove, copyFileToApp, getFileMove, moveFileToDrive, type FileMoveView } from "./google/drive-moves";
import { driveAction, type DriveResult, type DriveUser } from "./google/drive-action";
import { AppError, requirePage } from "./pages";
import { requireFile } from "./files";
import { requireClientsConfirmed } from "./access-summary";

const uuid = z.string().uuid();
async function mayEdit(user: DriveUser, fileId: string) {
  const f = await requireFile(user, fileId);
  if (f.pageId) await requirePage(user, f.pageId, "edit");
  else if (f.createdBy !== user.id) throw new AppError("FORBIDDEN", "You can't change this file.");
  return f;
}

export async function startMoveToDrive(input: { fileId: string; folder: { id: string; name: string }; clientsConfirmed?: boolean }): Promise<DriveResult<{ moveId: string }>> {
  return driveAction(async (u) => {
    const i = z.object({ fileId: uuid, folder: z.object({ id: z.string().refine(isDriveId), name: z.string().max(300) }), clientsConfirmed: z.boolean().optional() }).parse(input);
    const f = await mayEdit(u, i.fileId);
    if (f.pageId) await requireClientsConfirmed(u, f.pageId, i.clientsConfirmed);
    return moveFileToDrive(u, i);
  });
}
/** A Drive file saved as a file row (`fileId`), or a Drive card on a page (`linkId` + `pageId`). Docs, Sheets and Slides take a `format`. */
export async function startCopyToApp(input: { fileId?: string; linkId?: string; pageId?: string; format?: "pdf" | "office" }): Promise<DriveResult<{ moveId: string; fileId: string }>> {
  return driveAction(async (u) => {
    const i = z.object({ fileId: uuid.optional(), linkId: uuid.optional(), pageId: uuid.optional(), format: z.enum(["pdf", "office"]).optional() }).refine((x) => x.fileId || (x.linkId && x.pageId), "Choose a file.").parse(input);
    if (i.fileId) await mayEdit(u, i.fileId);
    else await requirePage(u, i.pageId!, "edit");
    return copyFileToApp(u, i);
  });
}
export async function pollFileMove(moveId: string): Promise<DriveResult<FileMoveView>> {
  return driveAction((u) => getFileMove(u, uuid.parse(moveId)));
}
export async function stopFileMove(moveId: string): Promise<DriveResult<{ cancelled: boolean }>> {
  return driveAction((u) => cancelFileMove(u, uuid.parse(moveId)));
}
