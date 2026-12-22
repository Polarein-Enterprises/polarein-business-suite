"use server";
/*
 * 7.7 SN-12 (phase 10c): the Settings screens for the Claude connector. Thin wrappers: each takes the signed-in person with
 * getCurrentUser and hands it to grants.ts / platform-settings.ts, which decide who may do what. Nothing here returns a secret.
 * Placed in src/server/mcp by the build brief; it is the one file here that reads the session, because it serves a browser, not a token.
 */
import { canManageOrg } from "@/lib/org";
import { isClient } from "@/lib/access";
import { mcpResource } from "./mcp/oauth";
import { disconnectGrant, listGrants, type GrantRow } from "./mcp/grants";
import { appOrigin } from "./app-url";
import { AppError } from "./pages";
import { getPlatformSettings, updatePlatformSettings } from "./platform-settings";
import { getCurrentUser } from "./session";

export type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };
const fail = (e: unknown): { ok: false; error: string } => ({ ok: false, error: e instanceof AppError ? e.message : "Something went wrong." });

/** My connections; for owners and admins with `all`, everyone's. */
export async function listMcpGrants(scope: "mine" | "all" = "mine"): Promise<Result<{ grants: GrantRow[] }>> {
  const me = await getCurrentUser();
  try {
    return { ok: true, grants: await listGrants(me, scope) };
  } catch (e) {
    return fail(e);
  }
}

export async function disconnectMcpGrant(grantId: string): Promise<Result> {
  const me = await getCurrentUser();
  try {
    await disconnectGrant(me, String(grantId));
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export type ConnectorState = { mcpEnabled: boolean; mcpAllowWrite: boolean; address: string | null };

/** Admin panel data: the two switches and the connector address (null while APP_URL isn't set). */
export async function getConnectorState(): Promise<Result<{ state: ConnectorState }>> {
  const me = await getCurrentUser();
  if (isClient(me) || !canManageOrg(me.role)) return { ok: false, error: "Only owners and admins can see this." };
  const s = await getPlatformSettings(me.workspaceId);
  const origin = await appOrigin();
  return { ok: true, state: { mcpEnabled: s.mcpEnabled, mcpAllowWrite: s.mcpAllowWrite, address: origin ? mcpResource(origin) : null } };
}

export async function setConnectorSwitch(patch: { mcpEnabled?: boolean; mcpAllowWrite?: boolean }): Promise<Result<{ state: ConnectorState }>> {
  const me = await getCurrentUser();
  try {
    const clean: { mcpEnabled?: boolean; mcpAllowWrite?: boolean } = {};
    if (typeof patch.mcpEnabled === "boolean") clean.mcpEnabled = patch.mcpEnabled;
    if (typeof patch.mcpAllowWrite === "boolean") clean.mcpAllowWrite = patch.mcpAllowWrite;
    await updatePlatformSettings(me, clean);
    return getConnectorState();
  } catch (e) {
    return fail(e);
  }
}
