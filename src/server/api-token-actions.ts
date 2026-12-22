"use server";
/*
 * 7.7 SN-11: create, list, edit, revoke and reassign API tokens. Owners and admins only (a token itself runs as a Member, so it can't
 * reach these). The secret is returned once, by createApiToken, and only its hash and 8-character prefix are stored. Every change writes
 * an audit line in the same transaction; no line ever holds a secret.
 */
import { and, asc, eq, inArray, isNull, ne } from "drizzle-orm";
import { z } from "zod";
import { generateToken } from "@/lib/api/token";
import { canManageOrg } from "@/lib/org";
import { writeAudit } from "./audit";
import { db, schema } from "./db";
import { AppError, myTeamspaceIds, requirePage } from "./pages";
import { getPlatformSettings } from "./platform-settings";
import { getCurrentUser, type CurrentUser } from "./session";

const { apiTokens, apiTokenScopes, pages, teamspaces, users } = schema;

const scopeSchema = z.strictObject({ type: z.enum(["table", "teamspace"]), id: z.string().uuid() });
const fields = {
  name: z.string().trim().min(1, "Give the token a name.").max(80),
  description: z.string().trim().max(280, "Keep the description under 280 characters.").nullable().optional(),
  mode: z.enum(["read", "write"]),
  scopes: z.array(scopeSchema).min(1, "Pick at least one table or teamspace.").max(50, "A token reaches at most 50 tables or teamspaces."),
  rateLimitPerMin: z.number().int().min(10).max(600),
  expiresInDays: z.number().int().min(1).max(365).nullable(), // null = never expires
  ownerId: z.string().uuid(),
};
const createSchema = z.strictObject({ ...fields, rateLimitPerMin: fields.rateLimitPerMin.default(120), expiresInDays: fields.expiresInDays.optional(), ownerId: fields.ownerId.optional() });
const patchSchema = z.strictObject({ name: fields.name, description: fields.description, mode: fields.mode, scopes: fields.scopes, rateLimitPerMin: fields.rateLimitPerMin, expiresInDays: fields.expiresInDays }).partial();
const idSchema = z.string().uuid();

export type ApiTokenView = {
  id: string; name: string; description: string | null; prefix: string; mode: "read" | "write"; status: "active" | "paused" | "revoked";
  ownerId: string; ownerName: string | null; createdBy: string | null; expiresAt: Date | null; rateLimitPerMin: number;
  lastUsedAt: Date | null; lastUsedIp: string | null; useCount: number; pauseReason: string | null; revokedAt: Date | null; createdAt: Date;
  scopes: { type: "table" | "teamspace"; id: string; label: string }[];
};

async function requireApiAdmin(): Promise<CurrentUser> {
  const me = await getCurrentUser();
  if (!canManageOrg(me.role)) throw new AppError("FORBIDDEN", "Only owners and admins can manage API tokens.");
  return me;
}
const parse = <T extends z.ZodType>(s: T, v: unknown): z.output<T> => {
  const r = s.safeParse(v);
  if (!r.success) throw new AppError("VALIDATION", r.error.issues[0]?.message ?? "That isn't valid.");
  return r.data;
};
const addDays = (d: number) => new Date(Date.now() + d * 86_400_000);

/** The owner must be an active, non-guest member of this organisation. */
async function requireOwner(workspaceId: string, ownerId: string) {
  const [o] = await db.select({ id: users.id, name: users.name, role: users.role }).from(users).where(and(eq(users.id, ownerId), eq(users.workspaceId, workspaceId), eq(users.active, true), isNull(users.removedAt))).limit(1);
  if (!o) throw new AppError("NOT_FOUND", "That person isn't an active member.");
  if (o.role === "guest") throw new AppError("VALIDATION", "A guest can't own an API token.");
  return o;
}

/** Scopes must be live tables and teamspaces of this organisation. */
async function checkScopes(workspaceId: string, scopes: { type: "table" | "teamspace"; id: string }[]) {
  const dedup = [...new Map(scopes.map((s) => [`${s.type}:${s.id}`, s])).values()];
  const tIds = dedup.filter((s) => s.type === "table").map((s) => s.id);
  const sIds = dedup.filter((s) => s.type === "teamspace").map((s) => s.id);
  const tables = tIds.length ? await db.select({ id: pages.id }).from(pages).where(and(inArray(pages.id, tIds), eq(pages.workspaceId, workspaceId), eq(pages.kind, "database"), isNull(pages.deletedAt))) : [];
  const spaces = sIds.length ? await db.select({ id: teamspaces.id }).from(teamspaces).where(and(inArray(teamspaces.id, sIds), eq(teamspaces.workspaceId, workspaceId))) : [];
  if (tables.length !== tIds.length || spaces.length !== sIds.length) throw new AppError("NOT_FOUND", "One of those tables or teamspaces wasn't found.");
  return dedup;
}

/** Every scope must be something this person can open: a table they can view, a teamspace they belong to. Same message as "not found" so nothing is probed. */
async function requireCanOpen(who: CurrentUser, scopes: { type: "table" | "teamspace"; id: string }[]) {
  const mine = scopes.some((s) => s.type === "teamspace") ? await myTeamspaceIds(who) : [];
  for (const s of scopes) {
    const ok = s.type === "teamspace" ? mine.includes(s.id) : await requirePage(who, s.id, "view").then(() => true, () => false);
    if (!ok) throw new AppError("NOT_FOUND", "One of those tables or teamspaces wasn't found.");
  }
}

const scopeRows = (tokenId: string, scopes: { type: "table" | "teamspace"; id: string }[]) =>
  scopes.map((s) => ({ tokenId, scopeType: s.type, tableId: s.type === "table" ? s.id : null, teamspaceId: s.type === "teamspace" ? s.id : null }));

async function nameTaken(workspaceId: string, name: string, exceptId?: string) {
  const rows = await db.select({ id: apiTokens.id, name: apiTokens.name }).from(apiTokens).where(and(eq(apiTokens.workspaceId, workspaceId), ne(apiTokens.status, "revoked"), exceptId ? ne(apiTokens.id, exceptId) : undefined));
  if (rows.some((r) => r.name.toLowerCase() === name.toLowerCase())) throw new AppError("CONFLICT", "A token with that name already exists.");
}
const dup = (e: unknown) => (e as { code?: string })?.code === "23505" || (e as { cause?: { code?: string } })?.cause?.code === "23505";

async function load(me: CurrentUser, id: string) {
  const [t] = await db.select().from(apiTokens).where(and(eq(apiTokens.id, parse(idSchema, id)), eq(apiTokens.workspaceId, me.workspaceId))).limit(1);
  if (!t) throw new AppError("NOT_FOUND", "That token wasn't found.");
  return t;
}

/** Returns the secret exactly once. */
export async function createApiToken(input: z.input<typeof createSchema>): Promise<{ id: string; token: string; prefix: string }> {
  const me = await requireApiAdmin();
  const v = parse(createSchema, input);
  // A token acts as its owner, so an admin makes tokens for themself only; handing one on is "Reassign" (PRD 7.7), which re-checks the scopes.
  if (v.ownerId && v.ownerId !== me.id) throw new AppError("FORBIDDEN", "You can only create a token for yourself. Reassign it afterwards.");
  const owner = await requireOwner(me.workspaceId, me.id);
  const scopes = await checkScopes(me.workspaceId, v.scopes);
  await requireCanOpen(me, scopes);
  await nameTaken(me.workspaceId, v.name);
  const days = v.expiresInDays !== undefined ? v.expiresInDays : (await getPlatformSettings(me.workspaceId)).defaultTokenExpiryDays;
  const { token, hash, prefix8 } = generateToken();
  try {
    const id = await db.transaction(async (tx) => {
      const [row] = await tx.insert(apiTokens).values({ workspaceId: me.workspaceId, name: v.name, description: v.description ?? null, tokenPrefix: prefix8, tokenHash: hash, mode: v.mode, createdBy: me.id, ownerId: owner.id, expiresAt: days === null ? null : addDays(days), rateLimitPerMin: v.rateLimitPerMin }).returning({ id: apiTokens.id });
      await tx.insert(apiTokenScopes).values(scopeRows(row.id, scopes));
      await writeAudit(tx, { workspaceId: me.workspaceId, actorId: me.id, actorLabel: me.name, action: "api_token.created", targetType: "api_token", targetId: row.id, targetLabel: v.name, detail: { mode: v.mode, scopes: scopes.length, owner: owner.name, expiresInDays: days } });
      return row.id;
    });
    return { id, token, prefix: prefix8 };
  } catch (e) {
    if (dup(e)) throw new AppError("CONFLICT", "A token with that name already exists.");
    throw e;
  }
}

/** Everyone's tokens in the organisation. Never a hash or secret. */
export async function listApiTokens(): Promise<ApiTokenView[]> {
  const me = await requireApiAdmin();
  const rows = await db.select({ t: apiTokens, ownerName: users.name }).from(apiTokens).leftJoin(users, eq(users.id, apiTokens.ownerId)).where(eq(apiTokens.workspaceId, me.workspaceId)).orderBy(asc(apiTokens.status), asc(apiTokens.name));
  if (!rows.length) return [];
  const sc = await db
    .select({ tokenId: apiTokenScopes.tokenId, type: apiTokenScopes.scopeType, tableId: apiTokenScopes.tableId, teamspaceId: apiTokenScopes.teamspaceId, tableTitle: pages.title, tsName: teamspaces.name })
    .from(apiTokenScopes)
    .leftJoin(pages, eq(pages.id, apiTokenScopes.tableId))
    .leftJoin(teamspaces, eq(teamspaces.id, apiTokenScopes.teamspaceId))
    .where(inArray(apiTokenScopes.tokenId, rows.map((r) => r.t.id)));
  return rows.map(({ t, ownerName }) => ({
    id: t.id, name: t.name, description: t.description, prefix: t.tokenPrefix, mode: t.mode, status: t.status, ownerId: t.ownerId, ownerName, createdBy: t.createdBy,
    expiresAt: t.expiresAt, rateLimitPerMin: t.rateLimitPerMin, lastUsedAt: t.lastUsedAt, lastUsedIp: t.lastUsedIp, useCount: t.useCount, pauseReason: t.pauseReason, revokedAt: t.revokedAt, createdAt: t.createdAt,
    scopes: sc.filter((s) => s.tokenId === t.id).map((s) => (s.type === "table" ? { type: "table" as const, id: s.tableId!, label: s.tableTitle || "Untitled" } : { type: "teamspace" as const, id: s.teamspaceId!, label: s.tsName ?? "Teamspace" })),
  }));
}

export async function updateApiToken(id: string, patch: z.input<typeof patchSchema>): Promise<void> {
  const me = await requireApiAdmin();
  const t = await load(me, id);
  if (t.status === "revoked") throw new AppError("CONFLICT", "A revoked token can't be edited.");
  const v = parse(patchSchema, patch);
  if (v.name !== undefined) await nameTaken(me.workspaceId, v.name, t.id);
  const scopes = v.scopes ? await checkScopes(me.workspaceId, v.scopes) : null;
  if (scopes) {
    await requireCanOpen(me, scopes);
    const [ownerRow] = await db.select().from(users).where(eq(users.id, t.ownerId)).limit(1);
    if (ownerRow) await requireCanOpen(ownerRow, scopes);
  }
  try {
    await db.transaction(async (tx) => {
      const set: Partial<typeof apiTokens.$inferInsert> = { updatedAt: new Date() };
      if (v.name !== undefined) set.name = v.name;
      if (v.description !== undefined) set.description = v.description;
      if (v.mode !== undefined) set.mode = v.mode;
      if (v.rateLimitPerMin !== undefined) set.rateLimitPerMin = v.rateLimitPerMin;
      if (v.expiresInDays !== undefined) set.expiresAt = v.expiresInDays === null ? null : addDays(v.expiresInDays);
      await tx.update(apiTokens).set(set).where(eq(apiTokens.id, t.id));
      if (scopes) {
        await tx.delete(apiTokenScopes).where(eq(apiTokenScopes.tokenId, t.id));
        await tx.insert(apiTokenScopes).values(scopeRows(t.id, scopes));
      }
      await writeAudit(tx, { workspaceId: me.workspaceId, actorId: me.id, actorLabel: me.name, action: "api_token.updated", targetType: "api_token", targetId: t.id, targetLabel: v.name ?? t.name, detail: { changed: Object.keys(v), ...(v.mode && v.mode !== t.mode ? { mode: { from: t.mode, to: v.mode } } : {}) } });
    });
  } catch (e) {
    if (dup(e)) throw new AppError("CONFLICT", "A token with that name already exists.");
    throw e;
  }
}

/** Takes effect on the token's next request. */
export async function revokeApiToken(id: string): Promise<void> {
  const me = await requireApiAdmin();
  const t = await load(me, id);
  if (t.status === "revoked") return;
  await db.transaction(async (tx) => {
    await tx.update(apiTokens).set({ status: "revoked", revokedAt: new Date(), revokedBy: me.id, updatedAt: new Date() }).where(eq(apiTokens.id, t.id));
    await writeAudit(tx, { workspaceId: me.workspaceId, actorId: me.id, actorLabel: me.name, action: "api_token.revoked", targetType: "api_token", targetId: t.id, targetLabel: t.name });
  });
}

/** Hands the token to another active, non-guest member; a paused token (its owner left) becomes active again. */
export async function reassignApiToken(id: string, newOwnerId: string): Promise<void> {
  const me = await requireApiAdmin();
  const t = await load(me, id);
  if (t.status === "revoked") throw new AppError("CONFLICT", "A revoked token can't be reassigned.");
  const owner = await requireOwner(me.workspaceId, parse(idSchema, newOwnerId));
  // The new owner must be able to open everything the token reaches (the admin who hands it over can too).
  const held = await db.select({ type: apiTokenScopes.scopeType, tableId: apiTokenScopes.tableId, teamspaceId: apiTokenScopes.teamspaceId }).from(apiTokenScopes).where(eq(apiTokenScopes.tokenId, t.id));
  const heldScopes = held.map((s) => (s.type === "table" ? { type: "table" as const, id: s.tableId! } : { type: "teamspace" as const, id: s.teamspaceId! }));
  await requireCanOpen(me, heldScopes);
  const [ownerUser] = await db.select().from(users).where(eq(users.id, owner.id)).limit(1);
  await requireCanOpen(ownerUser, heldScopes);
  await db.transaction(async (tx) => {
    await tx.update(apiTokens).set({ ownerId: owner.id, status: "active", pauseReason: null, updatedAt: new Date() }).where(eq(apiTokens.id, t.id));
    await writeAudit(tx, { workspaceId: me.workspaceId, actorId: me.id, actorLabel: me.name, action: "api_token.reassigned", targetType: "api_token", targetId: t.id, targetLabel: t.name, detail: { to: owner.name, resumed: t.status === "paused" } });
  });
}
