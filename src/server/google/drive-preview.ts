/*
 * 7.5 GW-9 / GW-12: what a viewer may SEE of a linked Drive file. Both functions start with the viewer's own access check
 * (resolveDriveLinks, their token) and give nothing unless it says `open`: no address, no bytes. Nothing is stored. Content is
 * streamed with the viewer's token only; a user id is never a parameter. No "server-only": tests load it.
 */
import { and, eq } from "drizzle-orm";
import { DRIVE_CONTENT_MAX_BYTES, drivePreviewAddress, isInlineImage, type DriveCardState } from "../../lib/drive";
import { db, schema } from "../db";
import { driveJson, driveRequest, type DriveDeps } from "./drive-client";
import { resolveDriveLinks, type LinkUser } from "./drive-links";

export type PreviewAnswer = { state: DriveCardState; url: string | null };

/** The Google viewer address, only for a viewer whose check says `open`. Others get their state and no address. */
export async function getDrivePreviewUrl(user: LinkUser, linkId: string, o: { pageId: string; fresh?: boolean }, deps: DriveDeps = {}): Promise<PreviewAnswer | null> {
  const [card] = await resolveDriveLinks(user, [linkId], o, deps);
  if (!card) return null;
  if (card.state !== "open" || !card.open) return { state: card.state, url: null };
  const email = card.open.openUrl ? new URL(card.open.openUrl).searchParams.get("authuser") : null;
  return { state: "open", url: drivePreviewAddress(card.open.previewKind, card.open.driveFileId, email) };
}

const refuse = (state: DriveCardState | "not_found", status: number) => Response.json({ state }, { status, headers: { "Cache-Control": "private, no-store" } });
const THUMB_HOST = /^https:\/\/[a-z0-9-]+\.googleusercontent\.com\//i;
/** The headers on every byte answer: nosniff, inline (only ever for the four raster types), private cache for 5 minutes. */
const bytesHeaders = (type: string) => ({ "Content-Type": type, "X-Content-Type-Options": "nosniff", "Content-Disposition": "inline", "Cache-Control": "private, max-age=300" });

export async function serveDriveContent(user: LinkUser, linkId: string, variant: "full" | "thumb", pageId: string, deps: DriveDeps = {}): Promise<Response> {
  const [card] = await resolveDriveLinks(user, [linkId], { pageId }, deps);
  if (!card) return refuse("not_found", 404);
  if (card.state !== "open") return refuse(card.state, 403); // the state and no bytes, even for a link id that exists
  const [link] = await db.select().from(schema.driveFileLinks).where(and(eq(schema.driveFileLinks.id, linkId), eq(schema.driveFileLinks.workspaceId, user.workspaceId)));
  if (!link || link.kind !== "file") return refuse("not_found", 404);
  const ctx = { workspaceId: user.workspaceId, userId: user.id, email: user.email };
  const gone = (s: number) => s === 403 || s === 404;

  if (variant === "full" && isInlineImage(link.mimeType) && (link.sizeBytes ?? 0) <= DRIVE_CONTENT_MAX_BYTES) {
    const res = await driveRequest(ctx, `/files/${encodeURIComponent(link.driveFileId)}`, { query: { alt: "media" } }, deps);
    if (gone(res.status)) return refuse("no_access", 403);
    const len = Number(res.headers.get("content-length")); // no length (chunked) is NaN: never streamed whole
    if (res.ok && res.body && len > 0 && len <= DRIVE_CONTENT_MAX_BYTES) return new Response(res.body, { headers: bytesHeaders(link.mimeType.split(";")[0]) });
    await res.body?.cancel();
  }
  // SVG, HEIC, anything over 25 MB, or a failed stream: Google's own thumbnail, fetched with the viewer's token.
  const meta = await driveJson<{ thumbnailLink?: string }>(ctx, `/files/${encodeURIComponent(link.driveFileId)}`, { query: { fields: "thumbnailLink" } }, deps);
  if (gone(meta.status)) return refuse("no_access", 403);
  const thumb = meta.body.thumbnailLink;
  if (!thumb || !THUMB_HOST.test(thumb)) return refuse("not_found", 404);
  const res = await driveRequest(ctx, thumb.replace(/=s\d+$/, "") + "=s1600", {}, deps);
  const type = (res.headers.get("content-type") ?? "").split(";")[0];
  if (!res.ok || !res.body || !isInlineImage(type)) {
    await res.body?.cancel();
    return refuse("not_found", 404);
  }
  return new Response(res.body, { headers: bytesHeaders(type) });
}
