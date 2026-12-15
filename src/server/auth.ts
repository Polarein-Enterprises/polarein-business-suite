import "server-only";
/*
 * 7.0/7.6 sign-in: sessions and the signed-in email's workspaces. A session is an opaque random token in the
 * httpOnly pbs_session cookie (SameSite=Lax, Secure in production, 30 days); the sessions table keeps only its
 * SHA-256, so a database leak can't be replayed. Who is signed in is an email; the workspaces they can use are
 * every active users row with that email (src/server/session.ts picks one with the pbs_ws cookie).
 */
import { and, asc, count, eq, gt, inArray, lt } from "drizzle-orm";
import { cookies } from "next/headers";
import { cache } from "react";
import { hashToken, isToken, newToken, SESSION_COOKIE, SESSION_DAYS } from "@/lib/auth";
import { orgMark } from "@/lib/org";
import { db, schema } from "./db";

const { sessions, users, workspaces } = schema;

export const cookieOptions = (maxAgeSeconds: number) => ({
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax" as const,
  path: "/",
  maxAge: maxAgeSeconds,
});

/**
 * Signs this browser in as `email` (call from a Server Function or Route Handler), replacing any session it had.
 * A fresh token every time, so a planted cookie can't be fixed onto the new session. Expired sessions are swept here.
 */
export async function startSession(email: string) {
  const jar = await cookies();
  const old = jar.get(SESSION_COOKIE)?.value;
  if (isToken(old)) await db.delete(sessions).where(eq(sessions.id, hashToken(old)));
  await db.delete(sessions).where(lt(sessions.expiresAt, new Date()));
  const token = newToken();
  await db.insert(sessions).values({ id: hashToken(token), email, expiresAt: new Date(Date.now() + SESSION_DAYS * 86400_000) });
  jar.set(SESSION_COOKIE, token, cookieOptions(SESSION_DAYS * 86400));
}

/** Signs this browser out: the session row is deleted, so the cookie is dead even if it lingers. */
export async function endSession() {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (isToken(token)) await db.delete(sessions).where(eq(sessions.id, hashToken(token)));
  jar.delete(SESSION_COOKIE);
}

/** The signed-in email for this request, or null. last_seen is bumped at most once an hour. */
export const sessionEmail = cache(async (): Promise<string | null> => {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!isToken(token)) return null;
  const id = hashToken(token);
  const [s] = await db.select().from(sessions).where(and(eq(sessions.id, id), gt(sessions.expiresAt, new Date())));
  if (!s) return null;
  if (Date.now() - s.lastSeen.getTime() > 3600_000) await db.update(sessions).set({ lastSeen: new Date() }).where(eq(sessions.id, id));
  return s.email;
});

/** This email's active users rows (one per workspace), oldest first. */
export const memberships = cache((email: string) =>
  db.select().from(users).where(and(eq(users.email, email), eq(users.active, true))).orderBy(asc(users.createdAt)),
);

/** The workspace switcher's list: each of this email's workspaces with its name, logo or icon, and active member count. */
export async function workspaceList(email: string) {
  const rows = await memberships(email);
  if (!rows.length) return [];
  const ids = rows.map((r) => r.workspaceId);
  const [names, counts] = await Promise.all([
    db.select({ id: workspaces.id, name: workspaces.name, settings: workspaces.settings }).from(workspaces).where(inArray(workspaces.id, ids)),
    db.select({ id: users.workspaceId, n: count() }).from(users).where(and(inArray(users.workspaceId, ids), eq(users.active, true))).groupBy(users.workspaceId),
  ]);
  return rows.map((r) => {
    const w = names.find((x) => x.id === r.workspaceId);
    const name = w?.name ?? "Workspace";
    return { id: r.workspaceId, name, members: counts.find((c) => c.id === r.workspaceId)?.n ?? 0, ...orgMark(w?.settings) };
  });
}
