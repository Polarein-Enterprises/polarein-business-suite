"use server";
/* 7.7 SN-10/11 settings screen helpers: pickers, per-token activity and the API switches. Owners and admins only. */
import { and, asc, desc, eq, isNull } from "drizzle-orm";
import { canManageOrg } from "@/lib/org";
import { db, schema } from "@/server/db";
import { AppError } from "@/server/pages";
import { getPlatformSettings, updatePlatformSettings } from "@/server/platform-settings";
import { getCurrentUser } from "@/server/session";

async function requireAdmin() {
  const me = await getCurrentUser();
  if (!canManageOrg(me.role)) throw new AppError("FORBIDDEN", "Only owners and admins can manage API tokens.");
  return me;
}

/** Owners, tables and teamspaces a token can be given. */
export async function apiPickerData() {
  const me = await requireAdmin();
  const [people, tables, spaces] = await Promise.all([
    db.select({ id: schema.users.id, name: schema.users.name }).from(schema.users).where(and(eq(schema.users.workspaceId, me.workspaceId), eq(schema.users.active, true), isNull(schema.users.removedAt))).orderBy(asc(schema.users.name)),
    db.select({ id: schema.pages.id, title: schema.pages.title }).from(schema.pages).where(and(eq(schema.pages.workspaceId, me.workspaceId), eq(schema.pages.kind, "database"), isNull(schema.pages.deletedAt))).orderBy(asc(schema.pages.title)).limit(500),
    db.select({ id: schema.teamspaces.id, name: schema.teamspaces.name }).from(schema.teamspaces).where(eq(schema.teamspaces.workspaceId, me.workspaceId)).orderBy(asc(schema.teamspaces.name)),
  ]);
  // Guests can't own tokens: the server refuses them, so drop them here too.
  const guests = new Set((await db.select({ id: schema.users.id }).from(schema.users).where(and(eq(schema.users.workspaceId, me.workspaceId), eq(schema.users.role, "guest")))).map((g) => g.id));
  return { people: people.filter((p) => !guests.has(p.id)), tables: tables.map((t) => ({ id: t.id, label: t.title || "Untitled" })), spaces: spaces.map((s) => ({ id: s.id, label: s.name })), me: me.id };
}

/** The latest calls a token made. No bodies are stored, so this is operation, status and time. */
export async function apiTokenActivity(tokenId: string) {
  const me = await requireAdmin();
  const rows = await db
    .select({ at: schema.apiCallLog.createdAt, operation: schema.apiCallLog.operation, method: schema.apiCallLog.method, path: schema.apiCallLog.path, status: schema.apiCallLog.statusCode, error: schema.apiCallLog.errorCode })
    .from(schema.apiCallLog)
    .where(and(eq(schema.apiCallLog.workspaceId, me.workspaceId), eq(schema.apiCallLog.tokenId, tokenId)))
    .orderBy(desc(schema.apiCallLog.createdAt))
    .limit(25);
  return rows.map((r) => ({ ...r, at: r.at.toISOString() }));
}

export async function apiSwitches() {
  const me = await requireAdmin();
  const s = await getPlatformSettings(me.workspaceId);
  return { apiEnabled: s.apiEnabled, defaultTokenExpiryDays: s.defaultTokenExpiryDays };
}

export async function saveApiSwitches(patch: { apiEnabled?: boolean; defaultTokenExpiryDays?: number }) {
  const me = await requireAdmin();
  const s = await updatePlatformSettings(me, patch);
  return { apiEnabled: s.apiEnabled, defaultTokenExpiryDays: s.defaultTokenExpiryDays };
}
