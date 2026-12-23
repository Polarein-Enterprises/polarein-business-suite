/* Settings ▸ Sessions and devices: list and revoke one person's sessions. Always scoped to their email, so nobody can revoke another person's. */
import { and, desc, eq, gt, ne } from "drizzle-orm";
import { crossOrg, db as defaultDb, schema } from "./db";

type Q = Pick<typeof defaultDb, "select" | "delete">;
const { sessions } = schema;

export const activeSessions = (email: string, q: Q = defaultDb) =>
  crossOrg(q, (q) => q.select().from(sessions).where(and(eq(sessions.email, email), gt(sessions.expiresAt, new Date()))).orderBy(desc(sessions.lastSeen)));

/** Deletes one of `email`'s sessions: that browser is signed out on its next request. Returns whether a row went. */
export async function revokeSession(email: string, id: string, q: Q = defaultDb) {
  const gone = await crossOrg(q, (q) => q.delete(sessions).where(and(eq(sessions.email, email), eq(sessions.id, id))).returning({ id: sessions.id }));
  return gone.length > 0;
}

/** Deletes every session of `email` except `keepId` (this browser's); returns how many. */
export async function revokeOthers(email: string, keepId: string | null, q: Q = defaultDb) {
  const where = keepId ? and(eq(sessions.email, email), ne(sessions.id, keepId)) : eq(sessions.email, email);
  return (await crossOrg(q, (q) => q.delete(sessions).where(where).returning({ id: sessions.id }))).length;
}
