"use server";
/*
 * 7.5 Drive picker actions (GW-4, GW-10). Each one checks the session, refuses guests and validates its input; Google is asked
 * with the person's own token only (src/server/google/drive-client.ts). Results hold names and ids, never a token.
 */
import { z } from "zod";
import type { DriveItem, DriveListing, DriveRoots } from "@/lib/drive";
import { driveAction, ctxOf, type DriveResult } from "./google/drive-action";
import { createDriveFolder, getDriveAncestors, listDriveFolder, listDriveRoots, rememberRecentFolder, searchDrive } from "./google/drive-list";

const id = z.string().regex(/^(?:[A-Za-z0-9_-]{1,100}|shared)$/, "That folder isn't valid.");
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
