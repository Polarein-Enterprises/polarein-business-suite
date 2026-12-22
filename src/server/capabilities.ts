/*
 * 7.6 AC-19/20: may this person use one of the six org capabilities? Built-in roles answer from ROLE_RULES (src/lib/org.ts),
 * which mirrors what each gate allowed before custom roles. A Member's custom role can only ADD capabilities; it never
 * removes one and never grants page access (the resolver owns that). Guests and clients never get any. The custom role is
 * read from the database for this workspace each time, so a deleted or changed role takes effect at once.
 */
import { and, eq, isNull } from "drizzle-orm";
import { canCreateTeamspace, canInvite, readSecurity } from "@/lib/org-security";
import { ORG_CAPABILITIES, ROLE_RULES, type OrgCapability, type OrgRole } from "@/lib/org";
import { db, schema } from "./db";
import type { CurrentUser } from "./session";

type Q = Pick<typeof db, "select">;
type Who = Pick<CurrentUser, "id" | "workspaceId" | "role">;
const { users, orgRoles, workspaces } = schema;

/** The capabilities a Member's custom role adds (none for anyone else, or when the role is gone). */
export async function customCapabilities(user: Who, q: Q = db): Promise<ReadonlySet<OrgCapability>> {
  if (user.role !== "member") return new Set();
  const [r] = await q
    .select({ caps: orgRoles.capabilities })
    .from(users)
    .innerJoin(orgRoles, and(eq(orgRoles.id, users.customRoleId), eq(orgRoles.workspaceId, users.workspaceId)))
    .where(and(eq(users.id, user.id), eq(users.workspaceId, user.workspaceId), eq(users.role, "member"), eq(users.active, true), isNull(users.removedAt)));
  return new Set((r?.caps ?? []).filter((c): c is OrgCapability => (ORG_CAPABILITIES as readonly string[]).includes(c)));
}

/** What the built-in role allows today; "own" (teamspace owners only) is decided per teamspace by the gate itself. */
export async function builtinAllows(user: Who, cap: OrgCapability, q: Q = db): Promise<boolean> {
  const cell = ROLE_RULES[user.role as OrgRole]?.[cap];
  if (cell === true) return true;
  if (cell !== "setting") return false;
  const [ws] = await q.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, user.workspaceId));
  const sec = readSecurity(ws?.settings);
  return cap === "invite" ? canInvite(sec, user.role) : canCreateTeamspace(sec, user.role);
}

export async function hasCapability(user: Who, cap: OrgCapability, q: Q = db): Promise<boolean> {
  if (await builtinAllows(user, cap, q)) return true;
  return (await customCapabilities(user, q)).has(cap);
}
