/*
 * 7.8 GP-12: the one upload limit. Stored once, as platform_settings.max_upload_mb (7.7, default 25), at most 100 (Q8).
 * Every general upload path asks here before it reads a body. Images with their own cap (icons, photos) and meeting
 * recordings keep their own limits. No "server-only": the Drive move worker loads this in the collab process.
 */
import { eq } from "drizzle-orm";
import { MAX_UPLOAD_BYTES, MAX_UPLOAD_CEILING_MB } from "../../lib/files";
import { db, schema } from "../db";

export async function uploadLimit(workspaceId: string): Promise<{ mb: number; bytes: number }> {
  const t = schema.platformSettings;
  const [row] = await db.select({ mb: t.maxUploadMb }).from(t).where(eq(t.workspaceId, workspaceId)).limit(1);
  const mb = Math.min(row?.mb ?? MAX_UPLOAD_BYTES / 1024 / 1024, MAX_UPLOAD_CEILING_MB);
  return { mb, bytes: mb * 1024 * 1024 };
}
