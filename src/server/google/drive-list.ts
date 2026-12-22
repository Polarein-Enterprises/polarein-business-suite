/*
 * 7.5 GW-4 / GW-10: browsing Drive for the picker (and, later, the folder block): roots, a folder, search, ancestors, a new folder.
 * Every call is the signed-in person's own (driveRequest). Only the fields shown are requested, 50 rows come first, and answers
 * are kept 60 seconds in memory per person, folder, cursor, mode and sort; the entry for a folder is dropped when this app
 * writes into it. Each call logs `drive_list_ms`. Google decides what a person sees: two people get different rows. No "server-only".
 */
import { escapeDriveQuery, FOLDER_MIME, isDriveId, SHORTCUT_MIME, type DriveItem, type DriveListing, type DriveRoots } from "../../lib/drive";
import { db, schema } from "../db";
import type { PlatformCtx } from "../meetings/platforms";
import { and, eq } from "drizzle-orm";
import { driveFailure, driveJson, DriveError, type DriveDeps } from "./drive-client";

const FIELDS = "nextPageToken,files(id,name,mimeType,modifiedTime,size,driveId,webViewLink,shortcutDetails,capabilities/canAddChildren)";
export const FIRST_PAGE = 50;
export const NEXT_PAGE = 100;
const CACHE_MS = 60_000;
const CACHE_MAX = 500;

type Raw = { id: string; name: string; mimeType: string; modifiedTime?: string; size?: string; driveId?: string; webViewLink?: string; shortcutDetails?: { targetId?: string; targetMimeType?: string }; capabilities?: { canAddChildren?: boolean } };

const cache = new Map<string, { at: number; value: unknown }>();
const keyOf = (userId: string, ...parts: (string | number | boolean | null | undefined)[]) => `${userId}|${parts.map((p) => p ?? "").join("|")}`;
function remember<T>(key: string, value: T, now: number): T {
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string); // oldest first (Map keeps insertion order)
  cache.set(key, { at: now, value });
  return value;
}
/** Drops everything cached for a folder (any person, any page): called after this app uploads, creates or makes a folder in it. */
export function invalidateFolder(folderId: string) {
  for (const k of cache.keys()) if (k.split("|")[1] === `folder:${folderId}`) cache.delete(k);
}
export const resetDriveListCache = () => cache.clear();
/** Drops this person's cached listings (account switch, disconnect, broken connection). */
export function clearListCacheFor(userId: string) {
  for (const k of cache.keys()) if (k.startsWith(`${userId}|`)) cache.delete(k);
}

const logMs = (what: string, started: number) => console.log(`drive_list_ms ${what} ${Math.round(performance.now() - started)}`);

/** Folders are not given a size; shortcuts are shown with the target's id so a pick returns the target (GW-4 logic 4). */
export function toItem(r: Raw, shortcutOk = true): DriveItem {
  const sc = r.mimeType === SHORTCUT_MIME;
  const mimeType = sc ? (r.shortcutDetails?.targetMimeType ?? "application/octet-stream") : r.mimeType;
  const id = sc ? (r.shortcutDetails?.targetId ?? r.id) : r.id;
  return { id, name: r.name, mimeType, isFolder: mimeType === FOLDER_MIME, modifiedAt: r.modifiedTime ?? null, size: r.size ? Number(r.size) : null, driveId: r.driveId ?? null, shortcut: sc, unavailable: sc && (!r.shortcutDetails?.targetId || !shortcutOk), canAddChildren: r.capabilities?.canAddChildren ?? false, webViewLink: r.webViewLink ?? null };
}

async function ok<T>(p: Promise<{ status: number; body: T }>): Promise<T> {
  const r = await p;
  if (r.status >= 300) throw driveFailure(r.status, r.body);
  return r.body;
}
const safeId = (id: string) => {
  if (!isDriveId(id) && id !== "root") throw new DriveError("VALIDATION", "That folder isn't valid.");
  return id;
};

/** My Drive, the shared drives and this person's recent folders (three Drive calls at once, GW-4 logic 2). */
export async function listDriveRoots(ctx: PlatformCtx, deps: DriveDeps = {}, now: () => number = Date.now): Promise<DriveRoots> {
  const t0 = performance.now();
  const key = keyOf(ctx.userId, "roots");
  const hit = cache.get(key);
  if (hit && now() - hit.at < CACHE_MS) return hit.value as DriveRoots;
  const [root, drives, conn] = await Promise.all([
    ok(driveJson<{ id: string; name: string; capabilities?: { canAddChildren?: boolean } }>(ctx, "/files/root", { query: { fields: "id,name,capabilities/canAddChildren" } }, deps)),
    ok(driveJson<{ drives?: { id: string; name: string; capabilities?: { canAddChildren?: boolean } }[] }>(ctx, "/drives", { query: { pageSize: 100, fields: "drives(id,name,capabilities/canAddChildren),nextPageToken" } }, deps)),
    db.select({ recent: schema.userConnections.recentFolders }).from(schema.userConnections).where(and(eq(schema.userConnections.userId, ctx.userId), eq(schema.userConnections.provider, "google"))).catch(() => []),
  ]);
  logMs("roots", t0);
  return remember(key, { myDrive: { id: root.id, name: root.name || "My Drive", canAddChildren: root.capabilities?.canAddChildren ?? true }, sharedDrives: (drives.drives ?? []).map((d) => ({ id: d.id, name: d.name, canAddChildren: d.capabilities?.canAddChildren ?? false })), recent: (conn[0]?.recent ?? []).slice(0, 8) }, now());
}

export type ListOptions = { mode?: "folder" | "file" | "any"; cursor?: string | null; sort?: "name" | "modified"; fresh?: boolean; driveId?: string | null; sharedWithMe?: boolean };

/** One page of a folder (or "Shared with me" when `folderId` is "shared"). `fresh` skips the 60 s cache. */
export async function listDriveFolder(ctx: PlatformCtx, folderId: string, o: ListOptions = {}, deps: DriveDeps = {}, now: () => number = Date.now): Promise<DriveListing> {
  const t0 = performance.now();
  const shared = folderId === "shared";
  if (!shared) safeId(folderId);
  const mode = o.mode ?? "any";
  const sort = o.sort ?? "name";
  const key = keyOf(ctx.userId, `folder:${folderId}`, o.cursor, mode, sort);
  const hit = cache.get(key);
  if (!o.fresh && hit && now() - hit.at < CACHE_MS) return hit.value as DriveListing;
  const parts = [shared ? "sharedWithMe = true" : `'${folderId}' in parents`, "trashed = false"];
  if (mode === "folder") parts.push(`mimeType = '${FOLDER_MIME}'`);
  const body = await ok(
    driveJson<{ files?: Raw[]; nextPageToken?: string }>(
      ctx,
      "/files",
      { query: { q: parts.join(" and "), orderBy: sort === "modified" ? "folder,modifiedTime desc" : "folder,name_natural", pageSize: o.cursor ? NEXT_PAGE : FIRST_PAGE, pageToken: o.cursor ?? undefined, fields: FIELDS, includeItemsFromAllDrives: true, ...(o.driveId && isDriveId(o.driveId) ? { corpora: "drive", driveId: o.driveId } : { corpora: "user" }) } },
      deps,
    ),
  );
  const out: DriveListing = { items: (body.files ?? []).map((r) => toItem(r)), next: body.nextPageToken ?? null };
  logMs(`folder:${folderId}`, t0);
  return remember(key, out, now());
}

/** Names matching `text` in one folder, or everywhere when `folderId` is null. Never cached (typed text). */
export async function searchDrive(ctx: PlatformCtx, text: string, o: { folderId?: string | null; mode?: "folder" | "file" | "any"; cursor?: string | null } = {}, deps: DriveDeps = {}): Promise<DriveListing> {
  const t0 = performance.now();
  const clean = text.trim().slice(0, 100);
  if (!clean) return { items: [], next: null };
  const parts = [`name contains '${escapeDriveQuery(clean)}'`, "trashed = false"];
  if (o.folderId) parts.push(`'${safeId(o.folderId)}' in parents`);
  if ((o.mode ?? "any") === "folder") parts.push(`mimeType = '${FOLDER_MIME}'`);
  const body = await ok(driveJson<{ files?: Raw[]; nextPageToken?: string }>(ctx, "/files", { query: { q: parts.join(" and "), orderBy: "folder,name_natural", pageSize: FIRST_PAGE, pageToken: o.cursor ?? undefined, fields: FIELDS, includeItemsFromAllDrives: true, corpora: "user" } }, deps));
  logMs("search", t0);
  return { items: (body.files ?? []).map((r) => toItem(r)), next: body.nextPageToken ?? null };
}

/** The folders above a folder, nearest last, at most 20 levels; cached 10 minutes. Used for the breadcrumb after a jump. */
export async function getDriveAncestors(ctx: PlatformCtx, folderId: string, deps: DriveDeps = {}, now: () => number = Date.now): Promise<{ id: string; name: string }[]> {
  safeId(folderId);
  const key = keyOf(ctx.userId, `anc:${folderId}`);
  const hit = cache.get(key);
  if (hit && now() - hit.at < 600_000) return hit.value as { id: string; name: string }[];
  const chain: { id: string; name: string }[] = [];
  let cur: string | undefined = folderId;
  for (let i = 0; i < 20 && cur; i++) {
    const r: { id: string; name: string; parents?: string[] } = await ok(driveJson(ctx, `/files/${cur}`, { query: { fields: "id,name,parents" } }, deps));
    chain.unshift({ id: r.id, name: r.name });
    cur = r.parents?.[0];
  }
  return remember(key, chain, now());
}

/** A folder named `name` (1 to 255 characters) inside `parentId`. Needs saving to Drive. */
export async function createDriveFolder(ctx: PlatformCtx, parentId: string, name: string, deps: DriveDeps = {}): Promise<DriveItem> {
  safeId(parentId);
  const clean = name.trim();
  if (!clean || clean.length > 255) throw new DriveError("VALIDATION", "Give the folder a name of up to 255 characters.");
  const r = await driveJson<Raw>(ctx, "/files", { method: "POST", need: "save", json: { name: clean, mimeType: FOLDER_MIME, parents: [parentId] }, query: { fields: "id,name,mimeType,modifiedTime,driveId,webViewLink,capabilities/canAddChildren" } }, deps);
  if (r.status === 403 || r.status === 404) throw new DriveError("FORBIDDEN", "You can't add folders here.");
  if (r.status >= 300) throw driveFailure(r.status, r.body);
  invalidateFolder(parentId);
  return toItem(r.body);
}

/** The folder goes to the front of this person's recent folders (eight kept, no duplicates). */
export async function rememberRecentFolder(ctx: PlatformCtx, f: { id: string; driveId: string | null; name: string; path: string }): Promise<void> {
  const uc = schema.userConnections;
  const [c] = await db.select({ recent: uc.recentFolders }).from(uc).where(and(eq(uc.userId, ctx.userId), eq(uc.provider, "google")));
  if (!c) return;
  const next = [f, ...c.recent.filter((r) => r.id !== f.id)].slice(0, 8);
  cache.delete(keyOf(ctx.userId, "roots"));
  await db.update(uc).set({ recentFolders: next }).where(and(eq(uc.userId, ctx.userId), eq(uc.provider, "google")));
}
