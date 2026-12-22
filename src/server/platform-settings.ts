/*
 * 7.7 SN-7, SN-10, SN-12: the organisation's platform switches (API, MCP, email, upload cap). One row per workspace, created on
 * first save; with no row the defaults below apply. Only owners and admins change them, and each change writes an audit line
 * in the same transaction. Every query is scoped to the caller's workspace.
 */
import "server-only";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { MAX_UPLOAD_CEILING_MB } from "@/lib/files";
import { canManageOrg } from "@/lib/org";
import { writeAudit } from "./audit";
import { db, schema } from "./db";
import { revokeGrantsWhere } from "./mcp/grants";
import { AppError } from "./pages";
import type { CurrentUser } from "./session";

export type PlatformSettings = {
  apiEnabled: boolean;
  mcpEnabled: boolean;
  mcpAllowWrite: boolean;
  defaultTokenExpiryDays: number;
  defaultEmailDelayMinutes: number;
  emailEnabled: boolean;
  maxUploadMb: number;
};

/** Matches the column defaults in docs/migrations/7.7-platform.sql: the API is on, MCP is off until an admin turns it on. */
export const PLATFORM_DEFAULTS: PlatformSettings = {
  apiEnabled: true,
  mcpEnabled: false,
  mcpAllowWrite: true,
  defaultTokenExpiryDays: 90,
  defaultEmailDelayMinutes: 30,
  emailEnabled: true,
  maxUploadMb: 25,
};

// Limits mirror the table's CHECK constraints.
export const platformPatchSchema = z
  .strictObject({
    apiEnabled: z.boolean(),
    mcpEnabled: z.boolean(),
    mcpAllowWrite: z.boolean(),
    defaultTokenExpiryDays: z.number().int().min(1).max(365),
    defaultEmailDelayMinutes: z.number().int().min(0).max(1440),
    emailEnabled: z.boolean(),
    maxUploadMb: z.number().int().min(1).max(MAX_UPLOAD_CEILING_MB),
  })
  .partial();
export type PlatformPatch = z.input<typeof platformPatchSchema>;

export async function getPlatformSettings(workspaceId: string): Promise<PlatformSettings> {
  const [row] = await db.select().from(schema.platformSettings).where(eq(schema.platformSettings.workspaceId, workspaceId)).limit(1);
  if (!row) return { ...PLATFORM_DEFAULTS };
  return {
    apiEnabled: row.apiEnabled,
    mcpEnabled: row.mcpEnabled,
    mcpAllowWrite: row.mcpAllowWrite,
    defaultTokenExpiryDays: row.defaultTokenExpiryDays,
    defaultEmailDelayMinutes: row.defaultEmailDelayMinutes,
    emailEnabled: row.emailEnabled,
    maxUploadMb: row.maxUploadMb,
  };
}

export async function updatePlatformSettings(user: Pick<CurrentUser, "id" | "name" | "role" | "workspaceId">, patch: PlatformPatch): Promise<PlatformSettings> {
  if (!canManageOrg(user.role)) throw new AppError("FORBIDDEN", "Only owners and admins can change these settings.");
  const parsed = platformPatchSchema.safeParse(patch);
  if (!parsed.success) throw new AppError("VALIDATION", parsed.error.issues[0]?.message ?? "Those settings aren't valid.");
  const values = parsed.data;
  const keys = Object.keys(values) as (keyof PlatformSettings)[];
  if (!keys.length) return getPlatformSettings(user.workspaceId);

  const saved = await db.transaction(async (tx) => {
    const [before] = await tx.select().from(schema.platformSettings).where(eq(schema.platformSettings.workspaceId, user.workspaceId)).limit(1);
    const old: PlatformSettings = before ?? PLATFORM_DEFAULTS;
    const changed = keys.filter((k) => values[k] !== old[k]);
    if (changed.length) {
      await tx
        .insert(schema.platformSettings)
        .values({ workspaceId: user.workspaceId, ...values })
        .onConflictDoUpdate({ target: schema.platformSettings.workspaceId, set: { ...values, updatedAt: new Date() } });
      await writeAudit(tx, {
        workspaceId: user.workspaceId,
        actorId: user.id,
        actorLabel: user.name,
        action: "platform.updated",
        targetType: "platform_settings",
        detail: { changes: Object.fromEntries(changed.map((k) => [k, { from: old[k], to: values[k] }])) },
      });
    }
    return { ...old, ...values } as PlatformSettings;
  });
  // Switching the connector off ends every live grant now (the endpoint also refuses while it is off, but a later switch-on must not revive them).
  if (values.mcpEnabled === false) await revokeGrantsWhere(user.workspaceId, "mcp_disabled", undefined, { id: user.id, name: user.name });
  return saved;
}
