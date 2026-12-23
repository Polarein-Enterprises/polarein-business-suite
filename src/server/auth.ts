import "server-only";
/*
 * 7.0/7.6 sign-in: sessions and the signed-in email's workspaces. A session is an opaque random token in the
 * httpOnly pbs_session cookie (SameSite=Lax, Secure in production, as long as Security allows); the sessions table keeps only its
 * SHA-256, so a database leak can't be replayed. Who is signed in is an email; the workspaces they can use are
 * every active users row with that email (src/server/session.ts picks one with the pbs_ws cookie).
 */
import { and, count, eq, gt, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { clientIp } from "@/lib/forms";
import { maskIp } from "@/lib/user-agent";
import { hashToken, isToken, newToken, SESSION_COOKIE } from "@/lib/auth";
import { orgMark } from "@/lib/org";
import { readSecurity, sessionLimits } from "@/lib/org-security";
import { deletesOn } from "@/lib/org-lifecycle";
import { db, schema } from "./db";
import { asSystem } from "./db/tenant";
import { acceptInvitations } from "./general/invitations";
import { membershipRows } from "./org-lifecycle";

const { sessions, users, workspaces } = schema;

export const cookieOptions = (maxAgeSeconds: number) => ({
  httpOnly: true,
  secure: process.env.NODE_ENV === "production" && process.env.PBS_PLAIN_HTTP !== "1", // PBS_PLAIN_HTTP=1: office network over http, where browsers drop Secure cookies
  sameSite: "lax" as const,
  path: "/",
  maxAge: maxAgeSeconds,
});

export const EMERGENCY_HOURS = 2;

/**
 * Signs this browser in as `email` (call from a Server Function or Route Handler), replacing any session it had.
 * A fresh token every time, so a planted cookie can't be fixed onto the new session. Expired sessions are swept here.
 */
export async function startSession(email: string, emergency = false) {
  const allowed = await acceptInvitations(email); // 7.8 GP-6/7: first, while earlier sessions still show they've been here
  const jar = await cookies();
  const old = jar.get(SESSION_COOKIE)?.value;
  // 7.8 GP-1: sessions belong to an email, not to an organisation.
  if (isToken(old)) await asSystem(() => db.delete(sessions).where(eq(sessions.id, hashToken(old))));
  if (allowed === "retry") redirect(`/login?m=${encodeURIComponent("Sign-in didn't finish. Try again.")}`); // for every caller
  if (!allowed) return; // their only invitation had expired unused
  await asSystem(() => db.delete(sessions).where(lt(sessions.expiresAt, new Date())));
  const token = newToken();
  const h = await headers();
  const ip = maskIp(clientIp(h)); // X-Forwarded-For counts only behind our own proxy (TRUST_PROXY)
  // 7.6 AC-8: an emergency session ends after 2 hours whatever the organisation allows otherwise.
  const seconds = emergency ? EMERGENCY_HOURS * 3600 : (await limitsFor(email)).maxDays * 86400;
  await asSystem(() => db.insert(sessions).values({ id: hashToken(token), email, userAgent: h.get("user-agent")?.slice(0, 400) ?? null, ip, emergency, expiresAt: new Date(Date.now() + seconds * 1000) }));
  jar.set(SESSION_COOKIE, token, cookieOptions(seconds));
}

/**
 * Which of an email's users rows set its session lengths (7.6 AC-16): active, not hidden by a pending deletion, and not
 * an invitation nobody has accepted or used, so another organisation can't shorten anyone's session just by inviting them.
 * Old expired or cancelled invitations don't matter once one was accepted or a page there was opened.
 */
const counts = () => and(eq(users.active, true), sql`(not exists (select 1 from invitations i where i.user_id = ${users.id})
  or exists (select 1 from invitations i where i.user_id = ${users.id} and i.status = 'accepted')
  or exists (select 1 from page_person_stats p where p.user_id = ${users.id}))`);
const liveOrg = () => and(eq(workspaces.id, users.workspaceId), or(isNull(workspaces.deletedAt), eq(users.role, "owner")));

/** The lengths that apply to this email, for a new session (Settings ▸ Organisation ▸ Security). */
async function limitsFor(email: string) {
  const rows = await asSystem(() => db.select({ role: users.role, settings: workspaces.settings }).from(users).innerJoin(workspaces, liveOrg()).where(and(eq(users.email, email), counts())));
  return sessionLimits(rows.map((r) => ({ role: r.role, security: readSecurity(r.settings) })));
}

/** R33-2: this request's session (its hashed id), put into collab and stream tokens so an open connection can be re-checked. */
export async function currentSessionId(): Promise<string | undefined> {
  const token = (await cookies().catch(() => null))?.get(SESSION_COOKIE)?.value;
  return isToken(token) ? hashToken(token) : undefined;
}

/** True when this request's session came from the emergency link: every screen then shows the red bar. */
export async function isEmergencySession(): Promise<boolean> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!isToken(token)) return false;
  const [s] = await asSystem(() => db.select({ emergency: sessions.emergency }).from(sessions).where(eq(sessions.id, hashToken(token))));
  return Boolean(s?.emergency);
}

/** Signs this browser out: the session row is deleted, so the cookie is dead even if it lingers. */
export async function endSession() {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (isToken(token)) await asSystem(() => db.delete(sessions).where(eq(sessions.id, hashToken(token))));
  jar.delete(SESSION_COOKIE);
}

/** The signed-in email for this request, or null. last_seen is bumped at most once every 5 minutes. */
export const sessionEmail = cache(async (): Promise<string | null> => {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!isToken(token)) return null;
  const id = hashToken(token);
  // One query: the session, and each of its email's organisations (none leaves one row with nulls) for the lengths.
  const rows = await asSystem(() => db
    .select({ email: sessions.email, lastSeen: sessions.lastSeen, createdAt: sessions.createdAt, role: users.role, workspaceId: workspaces.id, settings: workspaces.settings })
    .from(sessions)
    .leftJoin(users, and(eq(users.email, sessions.email), counts()))
    .leftJoin(workspaces, liveOrg())
    .where(and(eq(sessions.id, id), gt(sessions.expiresAt, new Date()))));
  const [s] = rows;
  if (!s) return null;
  // Checked on every request, so shortening a length takes effect at once.
  const { idleDays, maxDays } = sessionLimits(rows.flatMap((r) => (r.workspaceId ? [{ role: r.role!, security: readSecurity(r.settings) }] : [])));
  if (Date.now() - s.lastSeen.getTime() > idleDays * 86400_000 || Date.now() - s.createdAt.getTime() > maxDays * 86400_000) {
    await asSystem(() => db.delete(sessions).where(eq(sessions.id, id))); // ended for good: raising the limit must not revive it
    return null;
  }
  if (Date.now() - s.lastSeen.getTime() > 300_000) await asSystem(() => db.update(sessions).set({ lastSeen: new Date() }).where(eq(sessions.id, id)));
  return s.email;
});

/**
 * This email's active users rows (one per workspace), oldest first. An organisation pending deletion is hidden from
 * all but its owners, and listed last (src/server/org-lifecycle.ts). Server actions that change memberships call
 * membershipRows directly: this one is cached for the request.
 */
export const memberships = cache((email: string) => membershipRows(email));

/** The switcher's list: each of this email's organisations with its name, mark, active member count and, when pending deletion, its purge date. */
export async function workspaceList(email: string) {
  const rows = await memberships(email);
  if (!rows.length) return [];
  const ids = rows.map((r) => r.workspaceId);
  const [names, counts] = await asSystem(() => Promise.all([
    db.select({ id: workspaces.id, name: workspaces.name, settings: workspaces.settings, deletedAt: workspaces.deletedAt }).from(workspaces).where(inArray(workspaces.id, ids)),
    db.select({ id: users.workspaceId, n: count() }).from(users).where(and(inArray(users.workspaceId, ids), eq(users.active, true))).groupBy(users.workspaceId),
  ]));
  return rows.map((r) => {
    const w = names.find((x) => x.id === r.workspaceId);
    const name = w?.name ?? "Workspace";
    const deletes = w?.deletedAt ? { deletesOn: deletesOn(w.deletedAt) } : {};
    return { id: r.workspaceId, name, members: counts.find((c) => c.id === r.workspaceId)?.n ?? 0, ...orgMark(w?.settings), ...deletes };
  });
}
