import "server-only";
/*
 * 7.6 AC-14: what a client's sidebar and home list: the pages shared with them on exactly that page (never inherited, never a
 * table or a row, never trashed, not expired) and the table views shared with them (/cv/<view share id>), newest first.
 * "Shared with" is the person or a group of theirs. Everything is filtered to their organisation. Members never call this.
 */
import { and, desc, eq, gt, inArray, isNotNull, isNull, or } from "drizzle-orm";
import * as Y from "yjs";
import { isClient } from "@/lib/access";
import { deriveClientState, needsOf } from "@/lib/client-doc";
import { db, schema } from "./db";
import type { CurrentUser } from "./session";

const NIL = "00000000-0000-0000-0000-000000000000";
const { pageShares, pages, users, teamMembers, viewShares, clientViewScopes, databaseViews } = schema;

export type ClientNav = {
  pages: { id: string; title: string; iconEmoji: string | null; sharedBy: string | null; sharedAt: string }[];
  /** A table view shared with the client: label is "Table · View". Opens /cv/<id>. */
  views: { id: string; label: string; sharedAt: string }[];
};

/** The client's shares as a plain list. For anyone who is not a client: nothing. */
export async function listClientNav(user: CurrentUser): Promise<ClientNav> {
  if (!isClient(user)) return { pages: [], views: [] };
  const teamIds = (await db.select({ id: teamMembers.teamId }).from(teamMembers).where(eq(teamMembers.userId, user.id))).map((t) => t.id);
  const live = (col: typeof pageShares.expiresAt | typeof viewShares.expiresAt) => or(isNull(col), gt(col, new Date()));
  const [shares, vshares] = await Promise.all([
    db
      .select({ pageId: pageShares.pageId, at: pageShares.createdAt, by: pageShares.createdBy })
      .from(pageShares)
      .where(and(live(pageShares.expiresAt), or(eq(pageShares.userId, user.id), teamIds.length ? inArray(pageShares.teamId, teamIds) : undefined))),
    db
      .select({ id: viewShares.id, at: viewShares.createdAt, table: pages.title, view: databaseViews.name })
      .from(viewShares)
      .innerJoin(clientViewScopes, eq(clientViewScopes.viewShareId, viewShares.id))
      .innerJoin(databaseViews, eq(databaseViews.id, viewShares.viewId))
      .innerJoin(pages, eq(pages.id, databaseViews.databasePageId))
      .where(
        and(
          eq(viewShares.workspaceId, user.workspaceId),
          eq(pages.workspaceId, user.workspaceId),
          eq(pages.kind, "database"),
          isNull(pages.deletedAt),
          isNull(databaseViews.ownerId),
          live(viewShares.expiresAt),
          or(eq(viewShares.userId, user.id), teamIds.length ? inArray(viewShares.teamId, teamIds) : undefined),
        ),
      )
      .orderBy(desc(viewShares.createdAt)),
  ]);
  const ids = [...new Set(shares.map((s) => s.pageId))];
  const rows = ids.length ? await db.select({ id: pages.id, title: pages.title, iconEmoji: pages.iconEmoji, kind: pages.kind, parentId: pages.parentId }).from(pages).where(and(inArray(pages.id, ids), eq(pages.workspaceId, user.workspaceId), isNull(pages.deletedAt))) : [];
  const parents = [...new Set(rows.map((r) => r.parentId).filter((x): x is string => Boolean(x)))];
  const tableParents = new Set(parents.length ? (await db.select({ id: pages.id }).from(pages).where(and(inArray(pages.id, parents), eq(pages.kind, "database")))).map((p) => p.id) : []);
  const byId = new Map(rows.filter((r) => r.kind === "page" && !(r.parentId && tableParents.has(r.parentId))).map((r) => [r.id, r]));
  const by = [...new Set(shares.map((s) => s.by))];
  const names = new Map((by.length ? await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, by)) : []).map((u) => [u.id, u.name]));
  const seen = new Set<string>();
  const out = shares
    .filter((s) => byId.has(s.pageId))
    .sort((a, b) => b.at.getTime() - a.at.getTime())
    .filter((s) => (seen.has(s.pageId) ? false : (seen.add(s.pageId), true)))
    .map((s) => ({ id: s.pageId, title: byId.get(s.pageId)!.title || "Untitled", iconEmoji: byId.get(s.pageId)!.iconEmoji, sharedBy: names.get(s.by) ?? null, sharedAt: s.at.toISOString() }));
  return { pages: out, views: vshares.map((v) => ({ id: v.id, label: `${v.table || "Untitled"} · ${v.view}`, sharedAt: v.at.toISOString() })) };
}

/**
 * The names a client's comment panel can resolve: themselves, whoever shared with them, and the authors of the comment threads on the
 * pages they can open (read from each page's document, as clientMayOpenFile does). Never the whole staff list.
 */
export async function clientPeople(user: CurrentUser) {
  const nav = await listClientNav(user);
  const teamIds = (await db.select({ id: teamMembers.teamId }).from(teamMembers).where(eq(teamMembers.userId, user.id))).map((t) => t.id);
  const sharers = await db
    .select({ by: pageShares.createdBy })
    .from(pageShares)
    .where(and(or(eq(pageShares.userId, user.id), teamIds.length ? inArray(pageShares.teamId, teamIds) : undefined), inArray(pageShares.pageId, nav.pages.map((p) => p.id).concat(NIL))));
  const docs = nav.pages.length ? await db.select({ state: schema.pageDocs.state }).from(schema.pageDocs).where(inArray(schema.pageDocs.pageId, nav.pages.map((p) => p.id))) : [];
  const ids = new Set<string>([user.id, ...sharers.map((s) => s.by)]);
  for (const d of docs) if (d.state?.length) for (const a of needsOf(d.state).authors) if (/^[0-9a-f-]{36}$/.test(a)) ids.add(a);
  const rows = await db.select({ id: users.id, name: users.name }).from(users).where(and(eq(users.workspaceId, user.workspaceId), eq(users.active, true), inArray(users.id, [...ids])));
  return rows.map((r) => ({ id: r.id, name: r.name }));
}

/**
 * AC-11: may this client open this file of a page they can read? Only if it is the page's cover, or the client's own copy of the
 * page (src/lib/client-doc.ts) shows it: a file attached to an internal comment is in no client-visible text, so it is refused
 * even with its id.
 */
export async function clientMayOpenFile(user: CurrentUser, page: { id: string; coverUrl: string | null }, fileId: string): Promise<boolean> {
  const url = `/api/files/${fileId}`;
  if (page.coverUrl === url) return true;
  const [row] = await db.select({ state: schema.pageDocs.state }).from(schema.pageDocs).where(eq(schema.pageDocs.pageId, page.id));
  if (!row?.state?.length) return false;
  const need = needsOf(row.state);
  const authors = [...need.authors].filter((a) => /^[0-9a-f-]{36}$/.test(a));
  const [clients, nav] = await Promise.all([
    authors.length ? db.select({ id: users.id }).from(users).where(and(inArray(users.id, authors), eq(users.role, "guest"), isNotNull(users.clientCompanyId))) : [],
    listClientNav(user),
  ]);
  const clientIds = new Set([...clients.map((c) => c.id), ...[...need.authors].filter((a) => !/^[0-9a-f-]{36}$/.test(a))]);
  const derived = new Y.Doc();
  try {
    Y.applyUpdate(derived, deriveClientState(row.state, { viewerId: user.id, clientIds, openPages: new Set(nav.pages.map((p) => p.id)) }));
    return JSON.stringify([derived.getXmlFragment("document-store").toString(), derived.getMap("threads").toJSON()]).includes(fileId);
  } finally {
    derived.destroy();
  }
}
