/*
 * Settings ▸ Organisation ▸ Security, enforced on the server (rules in src/lib/org-security.ts): public share
 * links and public forms resolve only while the organisation allows them (off hides them, nothing is deleted),
 * and export needs "Allow page export" or an owner/admin. Not server-only, and `q` takes a transaction, so
 * src/server/security.db.test.ts can run them.
 */
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { CREATE_ORG_WHO, canCreateOrganisation, canExport, readSecurity, securitySchema, type CreateOrgRule, type Security } from "@/lib/org-security";
import { crossOrg, db, schema } from "./db";
import type { CurrentUser } from "./session";

type Tx = Pick<typeof db, "select" | "update" | "insert">;

const { shareLinks, pages, workspaces, databaseForms, users } = schema;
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
 * it also needs "Allow public share links" on, and an organisation that isn't being deleted.
 */
/** 7.6 AC-12: a link opens a page only, never a table or a row (one made before the rule stops working). */
const linkable = () => and(sql`${pages.kind} <> 'database'`, sql`not exists (select 1 from pages up where up.id = ${pages.parentId} and up.kind = 'database')`);

export async function liveLink(pageId: string | null, token?: string, q: Q = db) {
  // A token says nothing about its organisation until it is looked up.
  const [row] = await crossOrg(q, (q) => q
    .select({ id: shareLinks.id, token: shareLinks.token, pageId: shareLinks.pageId, level: shareLinks.level, expiresAt: shareLinks.expiresAt, workspaceId: pages.workspaceId, settings: workspaces.settings })
    .from(shareLinks)
    .innerJoin(pages, eq(pages.id, shareLinks.pageId))
    .innerJoin(workspaces, eq(workspaces.id, pages.workspaceId))
    .where(and(pageId ? eq(shareLinks.pageId, pageId) : eq(shareLinks.token, token ?? ""), live(), isNull(pages.deletedAt), token ? linkable() : undefined, token ? isNull(workspaces.deletedAt) : undefined))
    .limit(1));
  if (!row || (!pageId && !readSecurity(row.settings).publicLinks)) return null;
  const { settings, ...link } = row;
  void settings;
  return link;
}

/** The form with this token (any status, table in Trash or not), while "Allow public forms" is on and the form isn't deleted; else null. */
export async function findForm(token: string, q: Q = db) {
  const [row] = await crossOrg(q, (q) => q
    .select({ form: databaseForms, table: pages, settings: workspaces.settings })
    .from(databaseForms)
    .innerJoin(pages, eq(pages.id, databaseForms.databasePageId))
    .innerJoin(workspaces, eq(workspaces.id, pages.workspaceId))
    .where(and(eq(databaseForms.token, token), isNull(databaseForms.deletedAt), isNull(workspaces.deletedAt)))); // S-1: nor while the organisation is being deleted
  if (!row || row.table.kind !== "database" || !readSecurity(row.settings).publicForms) return null;
  return { form: row.form, table: row.table };
}

/** An open form with this token on a live table; else null. */
export async function liveForm(token: string, q: Q = db) {
  const row = await findForm(token, q);
  return row && row.form.status === "open" && !row.table.deletedAt ? row : null;
}

/**
 * May this email start a new organisation? Strictest wins: every organisation where they are an active, non-guest
 * member must allow their role there, so a throwaway organisation can't be used to escape a restriction. Someone who
 * is only a guest (or nowhere) is refused. `error` is the message to show.
 */
export async function organisationCreation(email: string, q: Q = db): Promise<{ ok: true } | { ok: false; error: string }> {
  // 7.8 GP-3: a dedicated install holds one firm; the setup wizard made its organisation.
  if (process.env.DEPLOYMENT === "dedicated") return { ok: false, error: "This server holds one organisation." };
  const rows = await crossOrg(q, (q) => q
    .select({ role: users.role, settings: workspaces.settings })
    .from(users)
    .innerJoin(workspaces, eq(workspaces.id, users.workspaceId))
    .where(and(eq(users.email, email), eq(users.active, true), isNull(users.removedAt), isNull(workspaces.deletedAt))));
  const real = rows.filter((r) => r.role !== "guest");
  if (!real.length) return { ok: false, error: "Guests can't create new organisations. Ask an owner." };
  const blocking = real.filter((r) => !canCreateOrganisation(readSecurity(r.settings), r.role)).map((r) => readSecurity(r.settings).createOrganisations);
  if (!blocking.length) return { ok: true };
  const strictest = (["owners", "admins", "members"] as CreateOrgRule[]).find((k) => blocking.includes(k))!;
  return { ok: false, error: `Your organisation only lets ${CREATE_ORG_WHO[strictest]} create new organisations. Ask an owner.` };
}

/** The body of saveSecurity (security-actions.ts): merge into workspaces.settings["org.security"], keep other keys, one audit row. Call inside a transaction, as an owner. */
export async function applySecurityPatch(user: Pick<CurrentUser, "id" | "workspaceId">, patch: Partial<Security>, tx: Tx) {
  const [ws] = await tx.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, user.workspaceId)).for("update");
  const before = readSecurity(ws?.settings);
  // Validate the merged whole (strict: unknown keys refused); a partial schema would fill defaults in.
  const next = securitySchema.parse({ ...before, ...patch });
  const changed = Object.fromEntries(Object.entries(next).filter(([k, v]) => before[k as keyof Security] !== v));
  if (!Object.keys(changed).length) return;
  await tx
    .update(workspaces)
    .set({ settings: sql`${workspaces.settings} || ${JSON.stringify({ "org.security": next })}::jsonb` })
    .where(eq(workspaces.id, user.workspaceId));
  await tx.insert(schema.auditLog).values({ workspaceId: user.workspaceId, actorId: user.id, action: "org.security", detail: changed });
}
