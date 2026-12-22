import "server-only";
/*
 * 7.1: who may be given access, checked on the server wherever access is granted (invite, approving a request): the
 * person must still be active in this workspace, and an organisation guest (client) only where the organisation lets
 * this person share with clients, at no more than its client maximum (Settings ▸ Security).
 */
import { and, eq, inArray, isNull } from "drizzle-orm";
import { atLeast, type Level } from "@/lib/access";
import { sql } from "drizzle-orm";
import { canShareWithClients } from "@/lib/org-security";
import { db, schema } from "./db";
import { orgSecurity } from "./org-security";
import { AppError } from "./pages";
import type { CurrentUser } from "./session";

export async function grantableUsers(actor: CurrentUser, userIds: string[], level: Level) {
  if (!userIds.length) return [];
  const rows = await db
    .select({ id: schema.users.id, name: schema.users.name, email: schema.users.email, role: schema.users.role, settings: schema.users.settings, clientCompanyId: schema.users.clientCompanyId })
    .from(schema.users)
    .where(and(inArray(schema.users.id, userIds), eq(schema.users.workspaceId, actor.workspaceId), eq(schema.users.active, true), isNull(schema.users.removedAt)));
  if (rows.length !== new Set(userIds).size) throw new AppError("VALIDATION", "Someone you picked isn't an active member of this workspace.");
  if (rows.some((r) => r.role === "guest")) {
    const sec = await orgSecurity(actor.workspaceId);
    if (!canShareWithClients(sec, actor.role)) throw new AppError("FORBIDDEN", "Your organisation doesn't let you share with guests (Settings ▸ Security).");
    if (!atLeast(sec.clientMaxLevel, level)) throw new AppError("VALIDATION", `Guests can have at most ${sec.clientMaxLevel === "view" ? "Viewer" : sec.clientMaxLevel === "comment" ? "Commenter" : "Editor"} access in this organisation.`);
  }
  // 7.6 Q9: a client (a guest with a client company) never gets more than Comment, whatever the organisation's maximum says.
  if (rows.some((r) => r.role === "guest" && r.clientCompanyId) && !atLeast("comment", level)) throw new AppError("VALIDATION", CLIENT_MAX);
  return rows;
}

const CLIENT_MAX = "Clients can have at most Commenter access.";
/** 7.6 AC-4: shares on one page, people and teams together (the 200-share cap). */
export const MAX_SHARES_PER_PAGE = 200;
/** Include-subpages shares at most this many pages at once. */
export const MAX_SUBPAGES = 100;

/**
 * Teams of this workspace that may be given access at this level. A team picked from another workspace answers like one that
 * doesn't exist. A clients team, or a team with a guest in it, follows the same client rules as sharing with that guest.
 */
export async function grantableTeams(actor: CurrentUser, teamIds: string[], level: Level) {
  if (!teamIds.length) return [];
  const rows = await db
    .select({ id: schema.teams.id, kind: schema.teams.kind })
    .from(schema.teams)
    .where(and(inArray(schema.teams.id, teamIds), eq(schema.teams.workspaceId, actor.workspaceId)));
  if (rows.length !== new Set(teamIds).size) throw new AppError("VALIDATION", "A team you picked isn't in this workspace.");
  const guests = await db
    .select({ company: schema.users.clientCompanyId })
    .from(schema.teamMembers)
    .innerJoin(schema.users, eq(schema.users.id, schema.teamMembers.userId))
    .where(and(inArray(schema.teamMembers.teamId, teamIds), eq(schema.users.role, "guest"), eq(schema.users.active, true), isNull(schema.users.removedAt)));
  if (rows.some((r) => r.kind === "clients") || guests.length) {
    const sec = await orgSecurity(actor.workspaceId);
    if (!canShareWithClients(sec, actor.role)) throw new AppError("FORBIDDEN", "Your organisation doesn't let you share with guests (Settings ▸ Security).");
    if (!atLeast(sec.clientMaxLevel, level)) throw new AppError("VALIDATION", `Guests can have at most ${sec.clientMaxLevel === "view" ? "Viewer" : sec.clientMaxLevel === "comment" ? "Commenter" : "Editor"} access in this organisation.`);
    if ((rows.some((r) => r.kind === "clients") || guests.some((g) => g.company)) && !atLeast("comment", level)) throw new AppError("VALIDATION", CLIENT_MAX);
  }
  return rows;
}

/**
 * Pages under this one that exist now and could be shared with a client: plain pages and meetings only (never a table, a row,
 * a dashboard or a page in Trash), in this workspace. Newer subpages are not included. One more than the cap, so callers can refuse.
 */
export async function subpageIds(workspaceId: string, pageId: string): Promise<string[]> {
  const rows = await db.execute<{ id: string }>(sql`
    with recursive d as (
      select id, 1 as depth from pages where parent_id = ${pageId} and workspace_id = ${workspaceId} and deleted_at is null and kind in ('page','meeting')
      union all
      select p.id, d.depth + 1 from pages p join d on p.parent_id = d.id
      where p.workspace_id = ${workspaceId} and p.deleted_at is null and p.kind in ('page','meeting') and d.depth < 20
    ) select id from d limit ${MAX_SUBPAGES + 1}`);
  return [...rows].map((r) => r.id);
}
