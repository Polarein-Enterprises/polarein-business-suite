/*
 * Settings ▸ Organisation ▸ Security, enforced on the server (rules in src/lib/org-security.ts): public share
 * links and public forms resolve only while the organisation allows them (off hides them, nothing is deleted),
 * and export needs "Allow page export" or an owner/admin. Not server-only, and `q` takes a transaction, so
 * src/server/security.db.test.ts can run them.
 */
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { canExport, readSecurity } from "@/lib/org-security";
import { db, schema } from "./db";
import type { CurrentUser } from "./session";

const { shareLinks, pages, workspaces, databaseForms } = schema;
type Q = Pick<typeof db, "select">;

export async function orgSecurity(workspaceId: string, q: Q = db) {
  const [ws] = await q.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, workspaceId));
  return readSecurity(ws?.settings);
}

export const EXPORT_OFF = "Your organisation lets only owners and admins export. Ask one of them.";
export const LINKS_OFF = "Your organisation has turned off public links (Settings ▸ Security).";
export const FORMS_OFF = "Your organisation has turned off public forms (Settings ▸ Security).";

export const exportAllowed = async (user: Pick<CurrentUser, "workspaceId" | "role">) => canExport(await orgSecurity(user.workspaceId), user.role);

/** Not revoked, not expired. */
export const live = () => and(isNull(shareLinks.revokedAt), or(isNull(shareLinks.expiresAt), sql`${shareLinks.expiresAt} > now()`));

/**
 * The live link of a page, or the live link with this token (and a live page). By token is the public path, so
 * it also needs "Allow public share links" on.
 */
export async function liveLink(pageId: string | null, token?: string, q: Q = db) {
  const [row] = await q
    .select({ id: shareLinks.id, token: shareLinks.token, pageId: shareLinks.pageId, level: shareLinks.level, expiresAt: shareLinks.expiresAt, workspaceId: pages.workspaceId, settings: workspaces.settings })
    .from(shareLinks)
    .innerJoin(pages, eq(pages.id, shareLinks.pageId))
    .innerJoin(workspaces, eq(workspaces.id, pages.workspaceId))
    .where(and(pageId ? eq(shareLinks.pageId, pageId) : eq(shareLinks.token, token ?? ""), live(), isNull(pages.deletedAt)))
    .limit(1);
  if (!row || (!pageId && !readSecurity(row.settings).publicLinks)) return null;
  const { settings, ...link } = row;
  void settings;
  return link;
}

/** The form with this token (any status, table in Trash or not), while "Allow public forms" is on and the form isn't deleted; else null. */
export async function findForm(token: string, q: Q = db) {
  const [row] = await q
    .select({ form: databaseForms, table: pages, settings: workspaces.settings })
    .from(databaseForms)
    .innerJoin(pages, eq(pages.id, databaseForms.databasePageId))
    .innerJoin(workspaces, eq(workspaces.id, pages.workspaceId))
    .where(and(eq(databaseForms.token, token), isNull(databaseForms.deletedAt)));
  if (!row || row.table.kind !== "database" || !readSecurity(row.settings).publicForms) return null;
  return { form: row.form, table: row.table };
}

/** An open form with this token on a live table; else null. */
export async function liveForm(token: string, q: Q = db) {
  const row = await findForm(token, q);
  return row && row.form.status === "open" && !row.table.deletedAt ? row : null;
}
