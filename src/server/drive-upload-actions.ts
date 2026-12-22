"use server";
/* 7.5 GW-3: what the "Where should this go?" dialog offers for a page. The upload itself is POST /api/drive/upload. */
import { z } from "zod";
import { driveAction, type DriveResult } from "./google/drive-action";
import { getUploadDestinationOptions, type UploadOptions } from "./google/drive-upload-dest";

export async function uploadDestinationOptions(pageId: string): Promise<DriveResult<UploadOptions>> {
  return driveAction((u) => getUploadDestinationOptions(u, z.string().uuid().parse(pageId)), { guests: true }); // a client is answered "app only"
}
