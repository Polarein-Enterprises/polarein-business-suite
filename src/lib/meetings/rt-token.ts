/*
 * 7.3 stream tokens for the realtime gateway (server/realtime.ts): the same HMAC format as collab tokens
 * (src/lib/collab-token.ts) under a key derived from COLLAB_SECRET, so a stream token never opens a collab doc
 * and a collab token never opens a stream. Valid 60 seconds; the gateway also takes each capture token once.
 */
import { signCollabToken, verifyCollabToken } from "../collab-token";
import { isStrongSecret } from "../secret-check";
import type { Level } from "../access";

// A weak or placeholder COLLAB_SECRET gives an empty key, which sign throws on and verify rejects (the suffix must not make a short secret look long enough).
const key = () => (isStrongSecret(process.env.COLLAB_SECRET) ? `${process.env.COLLAB_SECRET}:meetings-rt` : "");
export type RtRole = "capture" | "watch";

export const signStreamToken = (c: { userId: string; name: string; meetingId: string; level: Level; role: RtRole; session?: string }) =>
  signCollabToken({ u: c.userId, n: c.name, p: c.meetingId, l: c.level, svc: `rt:${c.role}`, s: c.session }, key(), 60_000);

export function verifyStreamToken(token: string | null | undefined, meetingId: string) {
  const c = verifyCollabToken(token, key());
  if (!c || c.p !== meetingId || !c.svc?.startsWith("rt:")) return null;
  return { userId: c.u, name: c.n, level: c.l, role: c.svc.slice(3) as RtRole, exp: c.exp, session: c.s };
}
