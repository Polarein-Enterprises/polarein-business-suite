import "server-only";
/*
 * 7.0/7.6 sign-in: sessions and the signed-in email's workspaces. A session is an opaque random token in the
 * httpOnly pbs_session cookie (SameSite=Lax, Secure in production, 30 days); the sessions table keeps only its
 * SHA-256, so a database leak can't be replayed. Who is signed in is an email; the workspaces they can use are
 * every active users row with that email (src/server/session.ts picks one with the pbs_ws cookie).
 */
import { and, count, eq, gt, inArray, lt } from "drizzle-orm";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { clientIp } from "@/lib/forms";
import { maskIp } from "@/lib/user-agent";
import { hashToken, isToken, newToken, SESSION_COOKIE, SESSION_DAYS } from "@/lib/auth";
import { orgMark } from "@/lib/org";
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

/**
 * Signs this browser in as `email` (call from a Server Function or Route Handler), replacing any session it had.
 * A fresh token every time, so a planted cookie can't be fixed onto the new session. Expired sessions are swept here.
 */
export async function startSession(email: string) {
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
  await asSystem(() => db.insert(sessions).values({ id: hashToken(token), email, userAgent: h.get("user-agent")?.slice(0, 400) ?? null, ip, expiresAt: new Date(Date.now() + SESSION_DAYS * 86400_000) }));
  jar.set(SESSION_COOKIE, token, cookieOptions(SESSION_DAYS * 86400));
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
  const [s] = await asSystem(() => db.select().from(sessions).where(and(eq(sessions.id, id), gt(sessions.expiresAt, new Date()))));
  if (!s) return null;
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
