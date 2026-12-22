"use server";
/* 7.5 GW-3: what the "Where should this go?" dialog offers for a page. The upload itself is POST /api/drive/upload. */
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "./db";
import { driveAction, type DriveResult } from "./google/drive-action";
import { getUploadDestinationOptions, type UploadOptions } from "./google/drive-upload-dest";

export async function uploadDestinationOptions(pageId: string): Promise<DriveResult<UploadOptions>> {
  return driveAction((u) => getUploadDestinationOptions(u, z.string().uuid().parse(pageId)), { guests: true }); // a client is answered "app only"
}

/** Whether to show Drive entries at all: the person has a Google connection (working or needing a reconnect). Never connected or revoked: false. */
export async function googleConnectionShown(): Promise<DriveResult<boolean>> {
  return driveAction(async (u) => {
    const [c] = await db.select({ status: schema.userConnections.status }).from(schema.userConnections).where(and(eq(schema.userConnections.userId, u.id), eq(schema.userConnections.provider, "google")));
    return !!c && c.status !== "revoked";
  });
}
