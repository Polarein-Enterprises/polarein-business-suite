"use server";
/*
 * 7.5 GW-11 server actions: what the new-file dialog needs (is saving on, where it would go by default, the teamspace's folder
 * kind for the My Drive warning) and the create itself. Edit on the page is required; guests are refused by driveAction.
 */
import { z } from "zod";
import { db, schema } from "./db";
import { eq } from "drizzle-orm";
import { googleCaps } from "../lib/google-scopes";
import { driveAction, type DriveResult } from "./google/drive-action";
import { createGoogleFile } from "./google/drive-create";
import { resolveTeamspaceFolder, resolveUploadFolder, type ResolvedFolder } from "./google/drive-folders";
import { requirePage } from "./pages";
import type { DriveCard } from "../lib/drive";

const uuid = z.string().uuid();
export type NewFileContext = { canSave: boolean; pageTitle: string; folder: ResolvedFolder | null; /** true: the page's teamspace keeps files in a Shared drive; false: in My Drive; null: no teamspace folder */ teamspaceShared: boolean | null };

/** Whether saving to Drive is on (no page needed: the slash menu asks this). */
export async function canSaveToDrive(): Promise<DriveResult<boolean>> {
  return driveAction(async (u) => {
    const [c] = await db.select({ scopes: schema.userConnections.scopes, status: schema.userConnections.status }).from(schema.userConnections).where(eq(schema.userConnections.userId, u.id));
    return !!c && c.status === "connected" && googleCaps(c.scopes).driveWrite;
  });
}

export async function getNewFileContext(pageId: string): Promise<DriveResult<NewFileContext>> {
  return driveAction(async (u) => {
    const id = uuid.parse(pageId);
    const page = await requirePage(u, id, "edit");
    const [c] = await db.select({ scopes: schema.userConnections.scopes, status: schema.userConnections.status }).from(schema.userConnections).where(eq(schema.userConnections.userId, u.id));
    const canSave = !!c && c.status === "connected" && googleCaps(c.scopes).driveWrite;
    const folder = canSave ? await resolveUploadFolder(u, id) : null;
    const ts = canSave && page.teamspaceId ? await resolveTeamspaceFolder(u, page.teamspaceId) : null;
    return { canSave, pageTitle: page.title ?? "", folder: folder?.access === "open" ? folder : null, teamspaceShared: ts ? !!ts.driveId : null };
  });
}

export async function createGoogleFileAction(input: { pageId: string; kind: "doc" | "sheet" | "slides"; name: string; folderId: string; folderName: string }): Promise<DriveResult<{ linkId: string; card: DriveCard; inSharedDrive: boolean }>> {
  return driveAction(async (u) => {
    const i = z.object({ pageId: uuid, kind: z.enum(["doc", "sheet", "slides"]), name: z.string().max(255), folderId: z.string().max(100), folderName: z.string().max(255) }).parse(input);
    await requirePage(u, i.pageId, "edit");
    return createGoogleFile(u, i);
  });
}
