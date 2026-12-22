/*
 * 7.5 GW-5: the Drive folder a teamspace or a page uses by default. One row per scope in `drive_folder_mappings`; a teamspace's row
 * is mirrored onto `teamspaces.default_drive_folder_*` in the SAME transaction (only this file writes the mirror). Nothing is
 * created in Drive: a person maps a folder they can already open (the plan's "map only"). `resolveUploadFolder` is what uploads
 * (phase 8) and the picker's "Jump to default folder" ask: the page's own folder, then an ancestor page's, then the teamspace's,
 * then the person's most recent folder. A mapped folder is checked with the ASKING person's token every time: no access gives
 * `access: "no_access"` and the stored name only, never a listing. Opening a mapped folder also refreshes its stored name and path
 * if Google says it was renamed or moved. No "server-only": tests load it.
 */
import { and, eq, inArray, isNull } from "drizzle-orm";
import { FOLDER_MIME, isDriveId } from "../../lib/drive";
import { db, schema } from "../db";
import type { PlatformCtx } from "../meetings/platforms";
import { manageTeamspaceError } from "../teamspace-access";
import { driveFailure, driveJson, DriveError, type DriveDeps } from "./drive-client";
import { getDriveAncestors } from "./drive-list";

const { driveFolderMappings: maps, teamspaces, pages, userConnections: uc } = schema;
export type FolderUser = { id: string; workspaceId: string; email: string; role: "owner" | "admin" | "member" | "guest" };
const ctxOf = (u: FolderUser): PlatformCtx => ({ workspaceId: u.workspaceId, userId: u.id, email: u.email });

export type FolderScope = { scope: "teamspace"; teamspaceId: string } | { scope: "page"; pageId: string };
export type FolderRef = { id: string; driveId?: string | null; name?: string; path?: string };
export type Mapping = typeof maps.$inferSelect;
/** Where a resolved folder came from; "ancestor" is a parent page's folder (`fromPageId` names it). */
export type FolderSource = "page" | "ancestor" | "teamspace" | "recent";
export type ResolvedFolder = { source: FolderSource; folderId: string; driveId: string | null; name: string; path: string; fromPageId: string | null; teamspaceId: string | null; access: "open" | "no_access" };

type Raw = { id: string; name: string; mimeType: string; driveId?: string; trashed?: boolean; parents?: string[] };
const FIELDS = "id,name,mimeType,driveId,trashed,parents";
const where = (s: FolderScope) => (s.scope === "teamspace" ? and(eq(maps.teamspaceId, s.teamspaceId), isNull(maps.deletedAt)) : and(eq(maps.pageId, s.pageId), isNull(maps.deletedAt)));

/** The folder as Google shows it to this person, or null when they can't open it (or it is trashed). */
async function readFolder(ctx: PlatformCtx, id: string, deps: DriveDeps): Promise<Raw | null> {
  if (!isDriveId(id)) throw new DriveError("VALIDATION", "That folder isn't valid.");
  const r = await driveJson<Raw>(ctx, `/files/${encodeURIComponent(id)}`, { query: { fields: FIELDS } }, deps);
  if (r.status === 403 || r.status === 404) return null;
  if (r.status >= 300) throw driveFailure(r.status, r.body);
  return r.body.trashed ? null : r.body;
}
/** "Parent / Folder" from the folder's ancestors, with the folder's own fresh name last (ancestors are cached, a rename isn't in the cache yet). */
async function pathOf(ctx: PlatformCtx, f: Raw, deps: DriveDeps): Promise<string> {
  try {
    const chain = (await getDriveAncestors(ctx, f.id, deps)).map((a) => a.name);
    chain[chain.length - 1] = f.name;
    return chain.join(" / ");
  } catch {
    return f.name; // an ancestor this person can't read: the name alone
  }
}

/* Write ------------------------------------------------------------------------------------------------------------- */

/** Maps a folder the person can open. Teamspace scope: owners and organisation admins only. Page scope: the caller has checked Edit on the page. */
export async function setDriveFolderMapping(user: FolderUser, scope: FolderScope, folder: FolderRef, deps: DriveDeps = {}): Promise<Mapping> {
  if (user.role === "guest") throw new DriveError("FORBIDDEN", "Google Drive isn't available to guests.");
  await assertScope(user, scope);
  const ctx = ctxOf(user);
  const f = await readFolder(ctx, folder.id, deps);
  if (!f) throw new DriveError("VALIDATION", "You can only choose a folder you can open.");
  if (f.mimeType !== FOLDER_MIME) throw new DriveError("VALIDATION", "Choose a folder, not a file.");
  const v = { workspaceId: user.workspaceId, driveFolderId: f.id, driveId: f.driveId ?? null, folderName: f.name.slice(0, 255), folderPath: (await pathOf(ctx, f, deps)).slice(0, 500), setBy: user.id };
  return db.transaction(async (tx) => {
    await tx.update(maps).set({ deletedAt: new Date() }).where(where(scope));
    const [row] = await tx.insert(maps).values(scope.scope === "teamspace" ? { ...v, scopeType: "teamspace", teamspaceId: scope.teamspaceId } : { ...v, scopeType: "page", pageId: scope.pageId }).returning();
    if (scope.scope === "teamspace") await tx.update(teamspaces).set({ defaultDriveFolderId: row.driveFolderId, defaultDriveFolderName: row.folderName }).where(eq(teamspaces.id, scope.teamspaceId));
    return row;
  });
}

/** Removes the mapping (the Drive folder itself is untouched). */
export async function clearDriveFolderMapping(user: FolderUser, scope: FolderScope): Promise<void> {
  await assertScope(user, scope);
  await db.transaction(async (tx) => {
    await tx.update(maps).set({ deletedAt: new Date() }).where(where(scope));
    if (scope.scope === "teamspace") await tx.update(teamspaces).set({ defaultDriveFolderId: null, defaultDriveFolderName: null }).where(eq(teamspaces.id, scope.teamspaceId));
  });
}

async function assertScope(user: FolderUser, scope: FolderScope) {
  if (scope.scope === "teamspace") {
    const err = await manageTeamspaceError(user, scope.teamspaceId);
    if (err) throw new DriveError("FORBIDDEN", err);
    return;
  }
  const [p] = await db.select({ id: pages.id }).from(pages).where(and(eq(pages.id, scope.pageId), eq(pages.workspaceId, user.workspaceId), isNull(pages.deletedAt)));
  if (!p) throw new DriveError("NOT_FOUND", "That page doesn't exist.");
}

/** The stored mapping for exactly this scope (no Drive call), or null. */
export async function getDriveFolderMapping(scope: FolderScope): Promise<Mapping | null> {
  const [m] = await db.select().from(maps).where(where(scope));
  return m ?? null;
}

/* Read -------------------------------------------------------------------------------------------------------------- */

/** Checks a mapping with this person's token; a rename or move in Google updates the row and the teamspace mirror together. */
async function openMapping(user: FolderUser, m: Mapping, deps: DriveDeps): Promise<Mapping | null> {
  const ctx = ctxOf(user);
  const f = await readFolder(ctx, m.driveFolderId, deps);
  if (!f) return null;
  const path = await pathOf(ctx, f, deps);
  if (f.name === m.folderName && path === m.folderPath) return m;
  return db.transaction(async (tx) => {
    const [row] = await tx.update(maps).set({ folderName: f.name.slice(0, 255), folderPath: path.slice(0, 500), updatedAt: new Date() }).where(eq(maps.id, m.id)).returning();
    if (m.scopeType === "teamspace" && m.teamspaceId) await tx.update(teamspaces).set({ defaultDriveFolderName: row.folderName }).where(and(eq(teamspaces.id, m.teamspaceId), eq(teamspaces.defaultDriveFolderId, row.driveFolderId)));
    return row;
  });
}
const shown = (m: Mapping, source: FolderSource, access: "open" | "no_access", fromPageId: string | null): ResolvedFolder => ({ source, folderId: m.driveFolderId, driveId: m.driveId, name: m.folderName, path: access === "open" ? m.folderPath : m.folderName, fromPageId, teamspaceId: m.teamspaceId, access });

/** The teamspace's own folder as this person sees it. */
export async function resolveTeamspaceFolder(user: FolderUser, teamspaceId: string, deps: DriveDeps = {}): Promise<ResolvedFolder | null> {
  const m = await getDriveFolderMapping({ scope: "teamspace", teamspaceId });
  if (!m) return null;
  const open = await openMapping(user, m, deps);
  return shown(open ?? m, "teamspace", open ? "open" : "no_access", null);
}

/**
 * Where a file added on this page should go: the page's own folder, else the nearest ancestor page's, else its teamspace's, else the
 * person's latest recent folder, else null. The caller has checked the person can open the page.
 */
export async function resolveUploadFolder(user: FolderUser, pageId: string, deps: DriveDeps = {}): Promise<ResolvedFolder | null> {
  const chain: string[] = [];
  let cur: string | null = pageId;
  let teamspaceId: string | null = null;
  for (let i = 0; cur && i < 50; i++) {
    const [p]: { parentId: string | null; teamspaceId: string | null }[] = await db.select({ parentId: pages.parentId, teamspaceId: pages.teamspaceId }).from(pages).where(and(eq(pages.id, cur), eq(pages.workspaceId, user.workspaceId)));
    if (!p) break;
    chain.push(cur);
    teamspaceId ??= p.teamspaceId;
    cur = p.parentId;
  }
  if (!chain.length) return null;
  const rows = await db.select().from(maps).where(and(inArray(maps.pageId, chain), isNull(maps.deletedAt)));
  const near = chain.map((id) => rows.find((r) => r.pageId === id)).find(Boolean);
  if (near) {
    const open = await openMapping(user, near, deps);
    return shown(open ?? near, near.pageId === pageId ? "page" : "ancestor", open ? "open" : "no_access", near.pageId);
  }
  if (teamspaceId) {
    const t = await resolveTeamspaceFolder(user, teamspaceId, deps);
    if (t) return t;
  }
  const [c] = await db.select({ recent: uc.recentFolders }).from(uc).where(and(eq(uc.userId, user.id), eq(uc.provider, "google")));
  const r = c?.recent[0];
  return r ? { source: "recent", folderId: r.id, driveId: r.driveId, name: r.name, path: r.path, fromPageId: null, teamspaceId: null, access: "open" } : null;
}
