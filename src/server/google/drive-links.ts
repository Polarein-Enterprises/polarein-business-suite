/*
 * 7.5 GW-6 / GW-7: Drive files linked on pages and in table cells. A link row holds only the Google id, the name, the type and
 * Google's own address. What a viewer sees comes from asking Google as THAT viewer (checkDriveAccess); only an `open` answer carries
 * details (driveCard). The link is never a copy and never changes who can open the file in Google. Google not answering fails
 * closed: the card shows the name only. No "server-only": tests load it.
 */
import { and, count, eq, gt, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import { driveCard, openInGoogle, previewKindOf, FOLDER_MIME, SHORTCUT_MIME, type DriveCard, type DriveLinkFacts } from "../../lib/drive";
import { googleCaps } from "../../lib/google-scopes";
import { db, schema } from "../db";
import type { PlatformCtx } from "../meetings/platforms";
import { driveFailure, driveJson, DriveError, type DriveDeps } from "./drive-client";
import { translator } from "../../i18n/translator";
import { localesFor } from "../recipient-words";

const { driveFileLinks: links, driveAccessCache: cache, driveAccessRequests: requests, userConnections: uc, users, notifications } = schema;
const OPEN_MS = 5 * 60_000;
const CLOSED_MS = 60_000;
const META_MS = 10 * 60_000;
const DAY = 24 * 3600_000;
const MAX_REQUESTS_PER_DAY = 20; // per person, across all files, on top of one per file per day
const FILE_FIELDS = "id,name,mimeType,size,modifiedTime,webViewLink,driveId,shortcutDetails,trashed,capabilities(canEdit,canComment,canAddChildren)";
const CHECK_FIELDS = "id,name,mimeType,size,modifiedTime,webViewLink,driveId,trashed,capabilities(canEdit,canComment,canAddChildren)";

type Raw = { id: string; name: string; mimeType: string; size?: string; modifiedTime?: string; webViewLink?: string; driveId?: string; trashed?: boolean; shortcutDetails?: { targetId?: string; targetMimeType?: string }; capabilities?: { canEdit?: boolean; canComment?: boolean; canAddChildren?: boolean } };
export type LinkUser = { id: string; workspaceId: string; email: string; role: string };
const ctxOf = (u: LinkUser): PlatformCtx => ({ workspaceId: u.workspaceId, userId: u.id, email: u.email });
export type Link = typeof links.$inferSelect;
const factsOf = (l: Link): DriveLinkFacts => ({ id: l.id, name: l.name, kind: l.kind, previewKind: l.previewKind, sizeBytes: l.sizeBytes, driveModifiedAt: l.driveModifiedAt, webViewLink: l.webViewLink, driveFileId: l.driveFileId });

/** Google's address for a file, falling back to the standard one if Google sent nothing usable. */
const addressOf = (r: Raw) => (openInGoogle(r.webViewLink, null) ? r.webViewLink! : `https://drive.google.com/${r.mimeType === FOLDER_MIME ? "drive/folders" : "file/d"}/${r.id}${r.mimeType === FOLDER_MIME ? "" : "/view"}`);

async function myConnection(userId: string) {
  const [c] = await db.select({ id: uc.id, status: uc.status, scopes: uc.scopes, email: uc.accountEmail }).from(uc).where(and(eq(uc.userId, userId), eq(uc.provider, "google")));
  return c ?? null;
}

/* Which page shows a link ------------------------------------------------------------------------------------------ */

/** Records that `pageId` (or a table row's page) holds this link. Link ids resolve only through a page the viewer can open. */
export async function attachLinkToPage(linkId: string, pageId: string, workspaceId: string): Promise<void> {
  await db.insert(schema.driveLinkPages).values({ linkId, pageId, workspaceId }).onConflictDoNothing();
}

/**
 * A pasted or copied Drive block has no row for its new page. An editor of that page may attach the link only if THEIR OWN Google
 * check says open, so nothing is shown to anyone who couldn't already open the file. Otherwise NOT_FOUND, with no name.
 */
export async function attachDriveLinkHere(user: LinkUser, pageId: string, linkId: string, deps: DriveDeps = {}, now = new Date()): Promise<void> {
  if (user.role === "guest") throw new DriveError("FORBIDDEN", "Google Drive isn't available to guests.");
  const { requirePage } = await import("../pages");
  await requirePage(user as never, pageId, "edit");
  const [link] = await db.select().from(links).where(and(eq(links.id, linkId), eq(links.workspaceId, user.workspaceId)));
  const conn = link ? await myConnection(user.id) : null;
  const ok = !!conn && conn.status === "connected" && googleCaps(conn.scopes).driveRead && (await checkDriveAccess(ctxOf(user), conn.id, link!.driveFileId, {}, deps, now)).state === "open";
  if (!link || !ok) throw new DriveError("NOT_FOUND", "That file isn't available.");
  await attachLinkToPage(linkId, pageId, user.workspaceId);
}

/**
 * The ids among `linkIds` this viewer may be shown on `pageId`: none unless they can open the page, then only links recorded for it.
 */
export async function linkIdsOnPage(user: LinkUser, pageId: string, linkIds: string[]): Promise<string[]> {
  if (!z.uuid().safeParse(pageId).success || !linkIds.length) return [];
  const { requirePage } = await import("../pages");
  try {
    await requirePage(user as never, pageId, "view");
  } catch {
    return [];
  }
  const have = new Set((await db.select({ id: schema.driveLinkPages.linkId }).from(schema.driveLinkPages).where(and(eq(schema.driveLinkPages.pageId, pageId), inArray(schema.driveLinkPages.linkId, linkIds)))).map((r) => r.id));
  return linkIds.filter((id) => have.has(id));
}

/* Link ----------------------------------------------------------------------------------------------------------- */

/**
 * Links a Drive file or folder the person can open (GW-6 logic 1). A file they can't open, or a trashed one, is refused. A shortcut
 * is replaced by its target. Returns the link and what the person sees of it. `drive_read` is enforced by driveRequest.
 */
export async function linkDriveItem(user: LinkUser, driveFileId: string, deps: DriveDeps = {}): Promise<{ linkId: string; card: DriveCard }> {
  if (user.role === "guest") throw new DriveError("FORBIDDEN", "Google Drive isn't available to guests.");
  const ctx = ctxOf(user);
  const get = async (id: string) => {
    const r = await driveJson<Raw>(ctx, `/files/${encodeURIComponent(id)}`, { query: { fields: FILE_FIELDS } }, deps);
    if (r.status === 404 || r.status === 403) throw new DriveError("VALIDATION", "You can only link files you can open.");
    if (r.status >= 300) throw driveFailure(r.status, r.body);
    return r.body;
  };
  let f = await get(driveFileId);
  if (f.mimeType === SHORTCUT_MIME && f.shortcutDetails?.targetId) f = await get(f.shortcutDetails.targetId);
  if (f.trashed) throw new DriveError("VALIDATION", "That file is in Google's trash.");
  if (f.mimeType === SHORTCUT_MIME) throw new DriveError("VALIDATION", "That shortcut doesn't point to anything you can open.");
  const v = {
    workspaceId: user.workspaceId,
    driveFileId: f.id,
    driveId: f.driveId ?? null,
    kind: f.mimeType === FOLDER_MIME ? ("folder" as const) : ("file" as const),
    name: f.name.slice(0, 255),
    mimeType: f.mimeType,
    previewKind: previewKindOf(f.mimeType),
    sizeBytes: f.size ? Number(f.size) : null,
    driveModifiedAt: f.modifiedTime ? new Date(f.modifiedTime) : null,
    webViewLink: addressOf(f),
    metaRefreshedAt: new Date(),
    updatedAt: new Date(),
  };
  const [row] = await db.insert(links).values({ ...v, firstLinkedBy: user.id }).onConflictDoUpdate({ target: [links.workspaceId, links.driveFileId], set: v }).returning();
  const conn = await myConnection(user.id);
  if (conn) await saveAccess(conn.id, f.id, "open", { canEdit: !!f.capabilities?.canEdit, canComment: !!f.capabilities?.canComment, canAddChildren: !!f.capabilities?.canAddChildren });
  return { linkId: row.id, card: driveCard(factsOf(row), "open", { email: conn?.email }) };
}

/* Access --------------------------------------------------------------------------------------------------------- */

export type Access = { state: "open" | "no_access" | "trashed"; canEdit: boolean; canComment: boolean; canAddChildren: boolean; /** set when Google was asked just now */ fresh?: Raw };

async function saveAccess(connectionId: string, driveFileId: string, state: Access["state"], caps: { canEdit?: boolean; canComment?: boolean; canAddChildren?: boolean }, now = new Date()) {
  const v = { connectionId, driveFileId, state, canEdit: !!caps.canEdit, canComment: !!caps.canComment, canAddChildren: !!caps.canAddChildren, checkedAt: now, expiresAt: new Date(now.getTime() + (state === "open" ? OPEN_MS : CLOSED_MS)), updatedAt: now };
  await db.insert(cache).values(v).onConflictDoUpdate({ target: [cache.connectionId, cache.driveFileId], set: v });
}

/**
 * Can this person open this file right now? Answers from drive_access_cache while it is fresh (5 minutes open, 60 seconds otherwise),
 * else asks Google with THEIR token. Google reports a file that isn't shared as "not found", so no_access covers both. Throws
 * DriveError for connection problems (not connected, needs reconnect, scope missing, Google unavailable): callers show those as card states.
 */
export async function checkDriveAccess(ctx: PlatformCtx, connectionId: string, driveFileId: string, o: { force?: boolean } = {}, deps: DriveDeps = {}, now = new Date()): Promise<Access> {
  if (!o.force) {
    const [hit] = await db.select().from(cache).where(and(eq(cache.connectionId, connectionId), eq(cache.driveFileId, driveFileId)));
    if (hit && hit.expiresAt > now) return { state: hit.state, canEdit: hit.canEdit, canComment: hit.canComment, canAddChildren: hit.canAddChildren };
  }
  const r = await driveJson<Raw>(ctx, `/files/${encodeURIComponent(driveFileId)}`, { query: { fields: CHECK_FIELDS } }, deps);
  if (r.status === 404 || r.status === 403) {
    await saveAccess(connectionId, driveFileId, "no_access", {}, now);
    return { state: "no_access", canEdit: false, canComment: false, canAddChildren: false };
  }
  if (r.status >= 300) throw driveFailure(r.status, r.body);
  const state = r.body.trashed ? "trashed" : "open";
  const caps = { canEdit: !!r.body.capabilities?.canEdit, canComment: !!r.body.capabilities?.canComment, canAddChildren: !!r.body.capabilities?.canAddChildren };
  await saveAccess(connectionId, driveFileId, state, state === "open" ? caps : {}, now);
  return { state, ...(state === "open" ? caps : { canEdit: false, canComment: false, canAddChildren: false }), fresh: r.body };
}

/** Only a person who just proved they can open the file may update what is stored about it (GW-6 logic 7). */
export async function refreshDriveLinkMeta(link: Link, f: Raw, now = new Date()): Promise<Link> {
  if (now.getTime() - link.metaRefreshedAt.getTime() < META_MS) return link;
  const [row] = await db.update(links).set({ name: f.name.slice(0, 255), mimeType: f.mimeType, previewKind: previewKindOf(f.mimeType), sizeBytes: f.size ? Number(f.size) : null, driveModifiedAt: f.modifiedTime ? new Date(f.modifiedTime) : null, webViewLink: addressOf(f), metaRefreshedAt: now, updatedAt: now }).where(eq(links.id, link.id)).returning();
  return row ?? link;
}

/* Resolve -------------------------------------------------------------------------------------------------------- */

async function pool<T, R>(items: T[], size: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    for (let k = i++; k < items.length; k = i++) out[k] = await fn(items[k]);
  }));
  return out;
}

/**
 * What the viewer sees for each link id (GW-7) on the page `o.pageId`: only links that page holds, and only if the viewer can open it. A client (guest)
 * never gets a Google call: name and "Open in Google" (state `external`). Others: not connected, needs a reconnect, permission
 * missing, or Google's answer for them, five checks at a time. A viewer whose check says open also settles access requests they made.
 */
export async function resolveDriveLinks(user: LinkUser, linkIds: string[], o: { pageId: string; fresh?: boolean }, deps: DriveDeps = {}, now = new Date()): Promise<DriveCard[]> {
  const ids = await linkIdsOnPage(user, o.pageId, [...new Set(linkIds)].slice(0, 200));
  if (!ids.length) return [];
  const rows = await db.select().from(links).where(and(eq(links.workspaceId, user.workspaceId), inArray(links.id, ids)));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const ordered = ids.map((id) => byId.get(id)).filter((r): r is Link => !!r);
  if (user.role === "guest") return ordered.map((l) => driveCard(factsOf(l), "external"));
  const conn = await myConnection(user.id);
  const caps = conn ? googleCaps(conn.scopes) : null;
  const gate = (l: Link): DriveCard | null => (!conn || conn.status === "revoked" ? driveCard(factsOf(l), "not_connected") : conn.status !== "connected" ? driveCard(factsOf(l), "needs_reconnect") : !caps?.driveRead ? driveCard(factsOf(l), "scope_missing") : null);
  const asked = await myRequests(user.id, ordered.map((l) => l.id), now);
  const ctx = ctxOf(user);
  return pool(ordered, 5, async (l0) => {
    const blocked = gate(l0);
    if (blocked) return blocked;
    try {
      const a = await checkDriveAccess(ctx, conn!.id, l0.driveFileId, { force: o.fresh }, deps, now);
      if (a.state === "open") {
        const l = a.fresh ? await refreshDriveLinkMeta(l0, a.fresh, now) : l0;
        await settleRequests(user, l);
        return driveCard(factsOf(l), "open", { canEdit: a.canEdit, canComment: a.canComment, email: conn!.email });
      }
      return driveCard(factsOf(l0), a.state, { requestTo: asked.get(l0.id) });
    } catch (e) {
      if (e instanceof DriveError) {
        const s = e.code === "NOT_CONNECTED" ? "not_connected" : e.code === "NEEDS_RECONNECT" ? "needs_reconnect" : e.code === "SCOPE_MISSING" ? "scope_missing" : "unavailable";
        return driveCard(factsOf(l0), s);
      }
      throw e;
    }
  });
}

/** My requests from the last 24 hours, by link, with the name of who was told (null when nobody could be). */
async function myRequests(userId: string, linkIds: string[], now: Date): Promise<Map<string, string | null>> {
  const rs = await db.select({ linkId: requests.linkId, to: users.name }).from(requests).leftJoin(users, eq(users.id, requests.notifiedUserId)).where(and(eq(requests.requesterUserId, userId), inArray(requests.linkId, linkIds), gt(requests.createdAt, new Date(now.getTime() - DAY))));
  return new Map(rs.map((r) => [r.linkId, r.to]));
}

/** The viewer can now open the file: their earlier requests are resolved and they are told once (GW-7 logic 8). */
async function settleRequests(user: LinkUser, l: Link) {
  const done = await db.update(requests).set({ status: "resolved", resolvedAt: new Date(), updatedAt: new Date() }).where(and(eq(requests.linkId, l.id), eq(requests.requesterUserId, user.id), inArray(requests.status, ["sent", "no_recipient"]))).returning({ id: requests.id, pageId: requests.pageId });
  if (!done.length) return;
  const pageId = done[0].pageId ?? (await db.select({ id: schema.pages.id }).from(schema.pages).where(and(eq(schema.pages.workspaceId, user.workspaceId), eq(schema.pages.ownerId, user.id), isNull(schema.pages.deletedAt))).limit(1))[0]?.id;
  if (!pageId) return;
  const locale = await localesFor(db, [user.id]);
  const t = translator(locale(user.id).language, "server.google");
  await db.insert(notifications).values({ workspaceId: user.workspaceId, userId: user.id, actorId: null, pageId, kind: "drive_access_granted", sourceId: `drive-granted:${done[0].id}`, detail: { subject: t("canOpen", { name: l.name }), label: "Google Drive", href: `/p/${pageId}` } as never }).onConflictDoNothing();
}

/* Request access ------------------------------------------------------------------------------------------------- */

export type AccessRequestResult = { already: boolean; to: string | null; googleUrl: string | null };

/**
 * "Request access" (GW-7 logic 9). The card must be on a page the person can open (`pageId`, which also gives the Inbox notice somewhere
 * to hang). The link has to be no_access for them right now. One request per person per file per 24 hours. The linker is told in PBS,
 * or the page's owner if the linker has left; PBS never tries to grant access itself. The returned Google address is the file's own
 * page, where Google asks the file's owner too.
 */
export async function requestDriveAccess(user: LinkUser, pageId: string, linkId: string, message: string | null, deps: DriveDeps = {}, now = new Date()): Promise<AccessRequestResult> {
  if (user.role === "guest") throw new DriveError("FORBIDDEN", "Google Drive isn't available to guests.");
  const { requirePage } = await import("../pages");
  const page = await requirePage(user as never, pageId, "view");
  const [link] = (await linkIdsOnPage(user, pageId, [linkId])).length ? await db.select().from(links).where(and(eq(links.id, linkId), eq(links.workspaceId, user.workspaceId))) : [];
  if (!link) throw new DriveError("NOT_FOUND", "That file isn't linked here.");
  const googleUrl = openInGoogle(link.webViewLink, null);
  const [prev] = await db.select({ id: requests.id, to: users.name }).from(requests).leftJoin(users, eq(users.id, requests.notifiedUserId)).where(and(eq(requests.linkId, linkId), eq(requests.requesterUserId, user.id), gt(requests.createdAt, new Date(now.getTime() - DAY)))).limit(1);
  if (prev) return { already: true, to: prev.to, googleUrl };
  const [{ n: today }] = await db.select({ n: count() }).from(requests).where(and(eq(requests.requesterUserId, user.id), gt(requests.createdAt, new Date(now.getTime() - DAY))));
  if (today >= MAX_REQUESTS_PER_DAY) throw new DriveError("LIMIT", "You've asked for access a lot today. Try again tomorrow.");
  const conn = await myConnection(user.id);
  if (conn?.status === "connected" && googleCaps(conn.scopes).driveRead) {
    const a = await checkDriveAccess(ctxOf(user), conn.id, link.driveFileId, { force: true }, deps, now);
    if (a.state === "open") throw new DriveError("CONFLICT", "You can already open this file.");
  }
  const [linkerRow] = await db.select().from(users).where(and(eq(users.id, link.firstLinkedBy), eq(users.active, true), isNull(users.removedAt)));
  // A linker who can no longer open the page is treated like one who has left: the page's owner is told instead.
  const linker = linkerRow && (await requirePage(linkerRow, pageId, "view").then(() => true, () => false)) ? linkerRow : null;
  const { listPageOwners } = await import("../access-summary");
  const owner = linker ? null : ((await listPageOwners(user as never, pageId).catch(() => []))[0]?.id ?? null);
  const notified = linker?.id ?? owner;
  const [req] = await db.insert(requests).values({ linkId, pageId: page.id, requesterUserId: user.id, notifiedUserId: notified, message: message?.trim().slice(0, 300) || null, status: linker ? "sent" : "no_recipient" }).returning();
  if (notified && notified !== user.id) {
    const locale = await localesFor(db, [notified]);
    const t = translator(locale(notified).language, "server.google");
    await db.insert(notifications).values({ workspaceId: user.workspaceId, userId: notified, actorId: user.id, pageId: page.id, kind: "drive_access_request", sourceId: `drive-request:${req.id}`, detail: { subject: t("wantsToOpen", { name: await nameOf(user.id), file: link.name }), message: req.message ?? t("shareItThere"), label: "Google Drive", href: `/p/${page.id}` } as never }).onConflictDoNothing();
  }
  return { already: false, to: linker?.name ?? (notified ? await nameOf(notified) : null), googleUrl };
}
async function nameOf(id: string) {
  const [u] = await db.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, id));
  return u?.name || u?.email || "Someone";
}
