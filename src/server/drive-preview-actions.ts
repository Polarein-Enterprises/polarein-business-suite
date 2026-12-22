"use server";
/* 7.5 GW-9: the Google viewer address for one linked file, for this viewer only (state `open` or no address). */
import { z } from "zod";
import { driveAction, type DriveResult } from "./google/drive-action";
import { getDrivePreviewUrl, type PreviewAnswer } from "./google/drive-preview";

export async function previewUrl(input: { pageId: string; linkId: string; fresh?: boolean }): Promise<DriveResult<PreviewAnswer | null>> {
  return driveAction((u) => {
    const i = z.object({ pageId: z.string().uuid(), linkId: z.string().uuid(), fresh: z.boolean().optional() }).parse(input);
    return getDrivePreviewUrl(u, i.linkId, { pageId: i.pageId, fresh: i.fresh });
  });
}
