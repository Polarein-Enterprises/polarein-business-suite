/*
 * Leave, transfer ownership and delete an organisation (docs/org-settings-spec.md §2.6): the database side. Not
 * server-only, and every function takes the query handle, so src/server/org-lifecycle.db.test.ts runs them inside a
 * rolled-back transaction. The server actions (org-lifecycle-actions.ts) add who-is-asking, cookies and redirects.
 * Each change returns null when done, or the refusal (checked before anything is written).
 */
import { and, asc, eq, getTableColumns, isNull, or, sql } from "drizzle-orm";
import { DELETE_GRACE_DAYS, leaveError, transferError } from "@/lib/org-lifecycle";
import type { OrgRole } from "@/lib/org";
import { crossOrg, db, schema } from "./db";

const { users, workspaces, teamMembers, auditLog } = schema;
type Q = Pick<typeof db, "select" | "insert" | "update" | "delete" | "execute">;
type Me = { id: string; workspaceId: string };

/**
 * This email's active users rows, one per organisation. An organisation pending deletion is hidden from everyone
 * but its owners, and comes last, so the default pick (no pbs_ws cookie) is a live one. Then oldest first.
 */
export const membershipRows = (email: string, q: Pick<typeof db, "select"> = db) =>
  crossOrg(q, (q) => q
    .select(getTableColumns(users))
    .from(users)
    .innerJoin(workspaces, eq(workspaces.id, users.workspaceId))
    .where(and(eq(users.email, email), eq(users.active, true), or(isNull(workspaces.deletedAt), eq(users.role, "owner"))))
    .orderBy(sql`${workspaces.deletedAt} is not null`, asc(users.createdAt)));

/** The organisation's people (not removed), locked, so two owners leaving or transferring at once can't both win. */
const lockPeople = (workspaceId: string, q: Q) =>
  q.select({ id: users.id, role: users.role, active: users.active }).from(users).where(and(eq(users.workspaceId, workspaceId), isNull(users.removedAt))).for("update");

/**
 * Leave: the same as being removed (my row goes inactive with removed_at, so an admin can invite me back as before), out
 * of my teams and the teamspaces I'm in, except where I'm a teamspace's only owner. What happens outside the database
 * transaction is handleUserRemoved (user-removed.ts), which every caller runs after the commit.
 */
export async function leaveOrg(me: Me, q: Q): Promise<string | null> {
  const rows = await lockPeople(me.workspaceId, q);
  const mine = rows.find((r) => r.id === me.id);
  if (!mine?.active) return "You're not in this organisation.";
  const err = leaveError({ role: mine.role as OrgRole, activeOwners: rows.filter((r) => r.role === "owner" && r.active).length });
  if (err) return err;
  await q.update(users).set({ active: false, removedAt: new Date() }).where(eq(users.id, me.id));
  await q.delete(teamMembers).where(eq(teamMembers.userId, me.id));
  await q.execute(sql`delete from teamspace_members m where m.user_id = ${me.id} and not (m.role = 'owner' and (select count(*) from teamspace_members o where o.teamspace_id = m.teamspace_id and o.role = 'owner') = 1)`);
  await q.insert(auditLog).values({ workspaceId: me.workspaceId, actorId: me.id, action: "org.leave", detail: {} });
  return null;
}

/** Transfer ownership: the target becomes an owner; I become an admin unless I keep it ("Make owner"). */
export async function transferOwnership(me: Me, targetId: string, keepMe: boolean, q: Q): Promise<string | null> {
  const rows = await lockPeople(me.workspaceId, q);
  const mine = rows.find((r) => r.id === me.id);
  const target = rows.find((r) => r.id === targetId);
  const err = transferError({
    actor: mine?.active ? (mine.role as OrgRole) : "guest",
    self: targetId === me.id,
    target: target ? { role: target.role as OrgRole, active: target.active, removed: false } : null,
  });
  if (err) return err;
  await q.update(users).set({ role: "owner", customRoleId: null }).where(eq(users.id, targetId));
  if (!keepMe) await q.update(users).set({ role: "admin" }).where(eq(users.id, me.id));
  await q.insert(auditLog).values({ workspaceId: me.workspaceId, actorId: me.id, action: "org.transfer", detail: { userId: targetId, keepMe } });
  return null;
}

/**
 * Delete organisation (deleted_at = now) or cancel it (null). Nothing is ever hard-deleted here. 7.8 GP-4: a new delete also sets
 * purge_after (the end of the grace period), which only the opt-in purge reads; cancel clears it. Deleted before 7.8: stays null.
 */
export async function setOrgDeleted(me: Me, deleted: boolean, q: Q): Promise<void> {
  const purgeAfter = sql`case when ${workspaces.deletedAt} is null then now() + make_interval(days => ${DELETE_GRACE_DAYS}) else ${workspaces.purgeAfter} end`;
  await q.update(workspaces).set({ deletedAt: deleted ? sql`coalesce(${workspaces.deletedAt}, now())` : null, purgeAfter: deleted ? purgeAfter : null }).where(eq(workspaces.id, me.workspaceId));
  // D-2: nothing was pushed to Google meanwhile (calendar/push.ts); the next pick-up backfills.
  if (!deleted) await q.execute(sql`update calendar_sources set push_status = 'backfilling', updated_at = now() where workspace_id = ${me.workspaceId} and push_enabled and deleted_at is null and push_status = 'active'`);
  await q.insert(auditLog).values({ workspaceId: me.workspaceId, actorId: me.id, action: deleted ? "org.delete" : "org.restore", detail: {} });
}

/** What Delete organisation lists: teamspaces, pages (not in Trash) and active people. */
export async function orgCounts(workspaceId: string, q: Pick<typeof db, "execute"> = db) {
  const r = await q.execute<{ teamspaces: number; pages: number; members: number }>(sql`select
    (select count(*)::int from teamspaces where workspace_id = ${workspaceId}) as teamspaces,
    (select count(*)::int from pages where workspace_id = ${workspaceId} and deleted_at is null) as pages,
    (select count(*)::int from users where workspace_id = ${workspaceId} and active) as members`);
  return [...r][0];
}

/** A deleted organisation is closed to everyone but its owners (who can restore it): sockets, API tokens and connected apps too. */
export async function closedByDeletion(workspaceId: string, role: string, q: Pick<typeof db, "select"> = db): Promise<boolean> {
  if (role === "owner") return false;
  const [ws] = await q.select({ deletedAt: workspaces.deletedAt }).from(workspaces).where(eq(workspaces.id, workspaceId));
  return Boolean(ws?.deletedAt);
}
