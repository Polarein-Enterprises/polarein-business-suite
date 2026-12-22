/*
 * 7.7 SN-14 alerts and SN-8 follow-by-default, as called from server actions. Each runs after the change committed and never
 * fails it: a lost alert is logged.
 */
import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "../db";
import { autoFollow, notify } from "../notify";
import type { CurrentUser } from "../session";

const log = (what: string) => (e: unknown) => console.error(`[${what}]`, e instanceof Error ? e.message : e);

/** SN-8 rule 1: people who start a page follow it (guests never; an earlier Mute or "Not following" stays). */
export const followAsCreator = (user: CurrentUser, pageId: string) => autoFollow(db.$client, { workspaceId: user.workspaceId, userId: user.id, pageId, reason: "creator" }).catch(log("follow"));

/** teamspace.member_added: tell each person who was added (never the one adding). */
export async function tellAdded(actor: CurrentUser, teamspaceId: string, userIds: string[]) {
  if (!userIds.length) return;
  const [t] = await db.select({ name: schema.teamspaces.name }).from(schema.teamspaces).where(eq(schema.teamspaces.id, teamspaceId));
  if (!t) return;
  for (const userId of userIds)
    await notify(db.$client, { workspaceId: actor.workspaceId, userId, event: "teamspace.member_added", sourceId: `teamspace:${teamspaceId}:${randomUUID()}`, actorId: actor.id, title: t.name }).catch(log("notify"));
}

/** user.removed: every active owner and admin hears which of the person's API tokens is now paused. */
export async function tellTokenPaused(workspaceId: string, person: { id: string; name: string }, token: { id: string; name: string }) {
  const { users } = schema;
  const admins = await db.select({ id: users.id }).from(users).where(and(eq(users.workspaceId, workspaceId), eq(users.active, true), inArray(users.role, ["owner", "admin"])));
  for (const a of admins)
    await notify(db.$client, { workspaceId, userId: a.id, event: "user.removed", sourceId: `token:${token.id}:paused:${randomUUID()}`, actorId: person.id, actorLabel: person.name, title: token.name }).catch(log("notify"));
}
