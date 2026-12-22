/*
 * 7.5 GW-8: the live Drive folder block. The page stores only a link id; every list is asked of Google as the VIEWER. The linked
 * folder's own access check comes first (resolveDriveLinks): anything but `open` returns the name card and no listing. A subfolder
 * is only listed after proving it sits inside the linked folder (parents walked up, at most 20 levels, chain kept 10 minutes).
 * No "server-only": tests load it.
 */
import { and, eq } from "drizzle-orm";
import { isDriveId, type DriveCard, type DriveListing } from "../../lib/drive";
import { db, schema } from "../db";
import type { PlatformCtx } from "../meetings/platforms";
import { driveFailure, driveJson, DriveError, type DriveDeps } from "./drive-client";
import { clearListCacheFor, listDriveFolder } from "./drive-list";
import { resolveDriveLinks, type LinkUser } from "./drive-links";

export const MAX_DEPTH = 20;
const CHAIN_MS = 600_000;
const OUTSIDE = "That folder isn't inside this one.";

export type FolderCrumb = { id: string; name: string };
export type FolderBlockResult = { card: DriveCard; listing: DriveListing | null; /** from the linked folder (excluded) down to the one listed */ crumbs: FolderCrumb[] };

const chains = new Map<string, { at: number; value: FolderCrumb[] }>();
export const resetFolderChains = () => chains.clear();
/** Drops everything cached in memory for this person's Drive (listings and folder chains). */
export function clearDriveCachesFor(userId: string) {
  clearListCacheFor(userId);
  for (const k of chains.keys()) if (k.startsWith(`${userId}|`)) chains.delete(k);
}

/** The folders from just under `rootId` down to `subId`, or VALIDATION when `subId` isn't inside `rootId` (or is deeper than 20 levels). */
export async function proveInside(ctx: PlatformCtx, rootId: string, subId: string, deps: DriveDeps = {}, now = Date.now()): Promise<FolderCrumb[]> {
  if (!isDriveId(subId)) throw new DriveError("VALIDATION", OUTSIDE);
  const key = `${ctx.userId}|${rootId}|${subId}`;
  const hit = chains.get(key);
  if (hit && now - hit.at < CHAIN_MS) return hit.value;
  const chain: FolderCrumb[] = [];
  let cur: string | undefined = subId;
  for (let i = 0; i < MAX_DEPTH && cur; i++) {
    if (cur === rootId) {
      chains.size >= 500 && chains.delete(chains.keys().next().value as string);
      chains.set(key, { at: now, value: chain });
      return chain;
    }
    const r: { status: number; body: { id: string; name: string; mimeType?: string; parents?: string[] } } = await driveJson(ctx, `/files/${encodeURIComponent(cur)}`, { query: { fields: "id,name,mimeType,parents" } }, deps);
    if (r.status === 404 || r.status === 403) throw new DriveError("VALIDATION", OUTSIDE);
    if (r.status >= 300) throw driveFailure(r.status, r.body);
    chain.unshift({ id: r.body.id, name: r.body.name });
    cur = r.body.parents?.[0];
  }
  throw new DriveError("VALIDATION", OUTSIDE);
}

/** One page of the linked folder, or of a subfolder inside it, as this viewer. `fresh` skips the 60 s list cache and rechecks access. */
export async function listFolderBlockItems(user: LinkUser, linkId: string, o: { pageId: string; subfolderId?: string | null; cursor?: string | null; sort?: "name" | "modified"; fresh?: boolean }, deps: DriveDeps = {}, now = new Date()): Promise<FolderBlockResult> {
  const [card] = await resolveDriveLinks(user, [linkId], { pageId: o.pageId, fresh: o.fresh }, deps, now);
  if (!card) throw new DriveError("NOT_FOUND", "That folder isn't linked here."); // not on a page the viewer can open: no name
  const [link] = await db.select().from(schema.driveFileLinks).where(and(eq(schema.driveFileLinks.workspaceId, user.workspaceId), eq(schema.driveFileLinks.id, linkId)));
  if (!link || link.kind !== "folder") throw new DriveError("VALIDATION", "That isn't a linked Drive folder.");
  if (card.state !== "open" || user.role === "guest") return { card, listing: null, crumbs: [] }; // name only; never a Google list
  const ctx: PlatformCtx = { workspaceId: user.workspaceId, userId: user.id, email: user.email };
  const sub = o.subfolderId && o.subfolderId !== link.driveFileId ? o.subfolderId : null;
  const crumbs = sub ? await proveInside(ctx, link.driveFileId, sub, deps, now.getTime()) : [];
  const listing = await listDriveFolder(ctx, sub ?? link.driveFileId, { cursor: o.cursor, sort: o.sort, fresh: o.fresh, driveId: link.driveId }, deps, now.getTime.bind(now));
  return { card, listing, crumbs };
}
