/*
 * GET /api/drive/content/[linkId]?v=thumb: a linked Drive image for the person signed in, with THEIR Google token (7.5 GW-12).
 * No user id is read from the request. Any state but `open` answers { state } with 403 and no bytes.
 */
import { z } from "zod";
import { DriveError } from "@/server/google/drive-client";
import { serveDriveContent } from "@/server/google/drive-preview";
import { getCurrentUser } from "@/server/session";

export async function GET(request: Request, ctx: { params: Promise<{ linkId: string }> }) {
  const { linkId } = await ctx.params;
  if (!z.uuid().safeParse(linkId).success) return Response.json({ state: "not_found" }, { status: 404 });
  const pageId = z.uuid().safeParse(new URL(request.url).searchParams.get("pageId"));
  if (!pageId.success) return Response.json({ state: "not_found" }, { status: 404 });
  const user = await getCurrentUser();
  try {
    return await serveDriveContent(user, linkId, new URL(request.url).searchParams.get("v") === "thumb" ? "thumb" : "full", pageId.data);
  } catch (e) {
    if (e instanceof DriveError) return Response.json({ state: "unavailable" }, { status: e.code === "GOOGLE_UNAVAILABLE" ? 502 : 403 });
    throw e;
  }
}
