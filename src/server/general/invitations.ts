/*
 * 7.8 GP-6, GP-7: the invitation record beside a new invite, and how it ends (accepted, or expired or cancelled).
 * Access still comes from the users row, so ending an unused invitation deactivates that row; nothing is deleted.
 * People without an invitation row (everyone invited before 7.8) are never touched.
 * Not server-only and no import of org.ts (org.ts imports this). The admin actions are in invitation-actions.ts.
 */
import { and, asc, eq, inArray, lte, sql } from "drizzle-orm";
import { hashToken, newToken } from "@/lib/auth";
import { readGeneralSettings } from "@/lib/general-settings";
import { expiresAt } from "@/lib/invitations/expiry";
import { effectiveStatus } from "@/lib/invitations/state";
import { inviteDomainAllows } from "@/lib/setup/domain";
import type { OrgRole } from "@/lib/org";
import { crossOrg, db, schema } from "../db";
import { asSystem, withWorkspace } from "../db/tenant";
import { membershipRows } from "../org-lifecycle";

const { invitations, invitationTeamspaces, onboardingState, users, workspaces, auditLog } = schema;

export type Q = Pick<typeof db, "select" | "insert" | "update" | "delete" | "execute">;
export type Invitation = typeof invitations.$inferSelect;

export const auditInvitation = (q: Pick<typeof db, "insert">, inv: Pick<Invitation, "id" | "workspaceId" | "email">, action: string, actorId: string | null, detail: Record<string, unknown> = {}) =>
  q.insert(auditLog).values({ workspaceId: inv.workspaceId, actorId, actorLabel: actorId ? null : "PBS", action: `invitation.${action}`, targetType: "invitation", targetId: inv.id, targetLabel: inv.email, detail });

/**
 * Call in the same transaction, after the users rows are inserted or reactivated. A row made in this transaction gets
 * an invitation; so does a reactivated one whose earlier invitation was never used. Returns why the batch must be
 * refused (the firm's domain), or null.
 */
export async function recordInvitations(by: { id: string; workspaceId: string }, userIds: string[], { role, teamspaceIds }: { role: OrgRole; teamspaceIds: string[] }, q: Pick<typeof db, "select" | "insert" | "update">): Promise<string | null> {
  if (!userIds.length) return null;
  const people = await q
    .select({ id: users.id, email: users.email, isNew: sql<boolean>`${users.createdAt} = now()` })
    .from(users)
    .where(and(eq(users.workspaceId, by.workspaceId), inArray(users.id, userIds)));
  const prior = await q.select({ email: invitations.email, status: invitations.status }).from(invitations).where(and(eq(invitations.workspaceId, by.workspaceId), inArray(invitations.email, people.map((p) => p.email))));
  const due = people.filter((p) => {
    const had = prior.filter((i) => i.email === p.email);
    return p.isNew || (had.length > 0 && had.every((i) => i.status !== "accepted"));
  });
  if (!due.length) return null;
  const [ws] = await q.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, by.workspaceId));
  const settings = readGeneralSettings(ws?.settings);
  const domain = settings["workspace.googleDomain"];
  if (due.some((p) => !inviteDomainAllows(p.email, domain, role))) return `Use an address at ${domain}.`;

  const now = new Date();
  for (const p of due) {
    await q.update(invitations).set({ status: "revoked", revokedAt: now, revokedBy: by.id, updatedAt: now }).where(and(eq(invitations.workspaceId, by.workspaceId), eq(invitations.email, p.email), eq(invitations.status, "pending")));
    // The token is made when a link is first wanted (bulk invite, Resend, Copy link); until then nobody holds one.
    const [inv] = await q
      .insert(invitations)
      .values({ workspaceId: by.workspaceId, email: p.email, role, userId: p.id, tokenHash: hashToken(newToken()), invitedBy: by.id, expiresAt: expiresAt(settings["invites.expiryDays"], now) })
      .onConflictDoNothing()
      .returning();
    if (!inv) continue;
    if (teamspaceIds.length) await q.insert(invitationTeamspaces).values(teamspaceIds.map((teamspaceId) => ({ invitationId: inv.id, teamspaceId }))).onConflictDoNothing();
    if (p.isNew && role !== "guest") await q.insert(onboardingState).values({ userId: p.id }).onConflictDoNothing();
    await auditInvitation(q, inv, "created", by.id, { role, teamspaceIds });
  }
  return null;
}

/**
 * Has this person signed in since the invitation, or did they belong to PBS already? A session alive after the
 * invitation was made, or an active membership elsewhere that isn't itself an unused invitation.
 */
export async function hasSignedIn(q: Pick<typeof db, "execute">, inv: Invitation): Promise<boolean> {
  // Sessions and memberships elsewhere: across organisations by nature.
  const r = await crossOrg(q, (q) => q.execute<{ yes: boolean }>(sql`select (
    exists (select 1 from sessions s where s.email = ${inv.email} and s.expires_at > ${inv.createdAt.toISOString()}::timestamptz)
    or exists (select 1 from users u where u.email = ${inv.email} and u.active and u.id is distinct from ${inv.userId}
      and not exists (select 1 from invitations i where i.user_id = u.id and i.status <> 'accepted'))) as yes`));
  return [...r][0].yes;
}

async function markAccepted(q: Q, inv: Invitation) {
  const now = new Date();
  await q.update(invitations).set({ status: "accepted", acceptedAt: now, updatedAt: now }).where(eq(invitations.id, inv.id));
  if (inv.userId) await q.update(onboardingState).set({ firstSignedInAt: now, updatedAt: now }).where(and(eq(onboardingState.userId, inv.userId), sql`${onboardingState.firstSignedInAt} is null`));
  await auditInvitation(q, inv, "accepted", inv.userId);
}

/** Opening an organisation from the switcher accepts its invitation (only its own, and only while it is still good). */
export const acceptInvitationHere = (email: string, workspaceId: string) =>
  withWorkspace(workspaceId, () => db.transaction(async (tx) => {
    const rows = await tx.select().from(invitations).where(and(eq(invitations.email, email), eq(invitations.workspaceId, workspaceId), eq(invitations.status, "pending"))).for("update");
    for (const inv of rows) if (effectiveStatus(inv, new Date()) !== "expired") await markAccepted(tx, inv);
  }));

/**
 * Has this person used THIS organisation since the invitation (a page viewed or edited, or a welcome step)? Only
 * what happened here counts, so a refusal built on it says nothing about an account elsewhere.
 */
export async function openedHere(q: Pick<typeof db, "execute">, inv: Invitation): Promise<boolean> {
  if (!inv.userId) return false;
  const since = inv.createdAt.toISOString();
  const r = await q.execute<{ yes: boolean }>(sql`select (
    exists (select 1 from page_person_stats p where p.user_id = ${inv.userId} and greatest(p.last_viewed_at, p.last_edited_at) > ${since}::timestamptz)
    or exists (select 1 from onboarding_state o where o.user_id = ${inv.userId} and o.updated_at > ${since}::timestamptz and (o.welcome_status <> 'pending' or o.completed_steps <> '{}'))) as yes`);
  return [...r][0].yes;
}

/**
 * Ends a locked pending invitation and deactivates its person in this organisation only. On expiry, someone who has
 * signed in is marked accepted instead and keeps access (false); a cancel is the admin's decision. The only active
 * owner is never deactivated.
 */
export async function endInvitation(q: Q, inv: Invitation, status: "expired" | "revoked", actorId: string | null): Promise<boolean> {
  if (status === "expired" && (await hasSignedIn(q, inv))) {
    await markAccepted(q, inv);
    return false;
  }
  const now = new Date();
  await q.update(invitations).set({ status, updatedAt: now, ...(status === "revoked" ? { revokedAt: now, revokedBy: actorId } : {}) }).where(eq(invitations.id, inv.id));
  if (inv.userId)
    await q
      .update(users)
      .set({ active: false })
      .where(
        and(
          eq(users.id, inv.userId),
          eq(users.workspaceId, inv.workspaceId),
          eq(users.email, inv.email),
          sql`(${users.role} <> 'owner' or exists (select 1 from users o where o.workspace_id = ${users.workspaceId} and o.id <> ${users.id} and o.role = 'owner' and o.active))`,
        ),
      );
  await auditInvitation(q, inv, status, actorId);
  return true;
}

const overdue = (now: Date) => and(eq(invitations.status, "pending"), lte(invitations.expiresAt, now));

/** Expires these addresses' overdue invitations inside the caller's transaction (before inviting them again). */
export async function expireFor(q: Q, workspaceId: string, emails: string[]) {
  if (!emails.length) return;
  const rows = await q.select().from(invitations).where(and(overdue(new Date()), eq(invitations.workspaceId, workspaceId), inArray(invitations.email, emails))).for("update");
  for (const inv of rows) await endInvitation(q, inv, "expired", null);
}

/** The nightly job: every overdue pending invitation, one transaction each. `only` limits a test to its own rows. */
export async function expireInvitations(only?: string): Promise<number> {
  const due = await db.select({ id: invitations.id }).from(invitations).where(and(overdue(new Date()), only ? eq(invitations.workspaceId, only) : undefined));
  let n = 0;
  for (const { id } of due) {
    await db.transaction(async (tx) => {
      // Checked again under the lock: a Resend that got there first wins.
      const [inv] = await tx.select().from(invitations).where(and(eq(invitations.id, id), overdue(new Date()))).for("update");
      if (inv && (await endInvitation(tx, inv, "expired", null))) n++;
    });
  }
  return n;
}

/**
 * Sign-in (startSession): overdue unused invitations expire now, without waiting for the job; the rest are accepted.
 * False = that left this email with no organisation, so no session. A fault while looking for one never blocks a
 * sign-in; once one is found, failing twice to settle it answers "retry" (no session: it may have expired).
 */
export const acceptInvitations = (email: string): Promise<boolean | "retry"> => asSystem(() => acceptAll(email)); // one email, every organisation

async function acceptAll(email: string): Promise<boolean | "retry"> {
  const mine = and(eq(invitations.email, email), eq(invitations.status, "pending"));
  const log = (e: unknown) => console.error("[invitations] accept", e instanceof Error ? e.message : e);
  try {
    if (!(await db.select({ id: invitations.id }).from(invitations).where(mine).limit(1)).length) return true;
  } catch (e) {
    log(e);
    return true;
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await db.transaction(async (tx) => {
        // Oldest expiry first, so a live invitation accepted here can't count for an overdue one.
        const rows = await tx.select().from(invitations).where(mine).orderBy(asc(invitations.expiresAt)).for("update");
        for (const inv of rows) {
          if (effectiveStatus(inv, new Date()) === "expired") await endInvitation(tx, inv, "expired", null);
          else await markAccepted(tx, inv);
        }
      });
      return (await membershipRows(email)).length > 0;
    } catch (e) {
      log(e);
    }
  }
  return "retry";
}
