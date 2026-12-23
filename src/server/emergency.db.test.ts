/*
 * 7.6 AC-8: the emergency sign-in is a 2-hour session, marked for the red bar, written to the Audit log when used, and the
 * other owners and admins are told. Skipped without DATABASE_URL; run alone:
 * pnpm exec tsx --env-file=.env --test src/server/emergency.db.test.ts
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { and, eq } from "drizzle-orm";
import { hashToken, newToken } from "../lib/auth";
import { auditLog, loginTokens, notifications, sessions } from "./db/schema";
import { load, makeWorld } from "./search/test-world";

const req = createRequire(`${process.cwd()}/src/server/x.ts`);
const stub = (id: string, exports: object) => (req.cache[req.resolve(id)] = { id, filename: id, loaded: true, exports } as never);
const jar = new Map<string, { value: string; maxAge?: number }>();
stub("next/headers", {
  cookies: async () => ({ get: (n: string) => jar.get(n), set: (n: string, value: string, o: { maxAge?: number }) => jar.set(n, { value, maxAge: o?.maxAge }), delete: (n: string) => jar.delete(n) }),
  headers: async () => new Headers(),
});
stub("next/navigation", { redirect: (to: string) => { throw new Error(`REDIRECT ${to}`); }, notFound: () => { throw new Error("NOT_FOUND"); } });

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());

test("7.6 emergency sign-in", { skip: !process.env.DATABASE_URL }, async () => {
  const w = await makeWorld();
  const { db } = w;
  const A = load<typeof import("./auth-actions")>("auth-actions");
  const signIn = async (emergency: boolean) => {
    const token = newToken();
    await db.insert(loginTokens).values({ id: hashToken(token), email: w.owner.email, expiresAt: new Date(Date.now() + 60_000), emergency });
    jar.clear();
    await assert.rejects(A.signInWithLink(token), /REDIRECT \//);
    const [s] = await db.select().from(sessions).where(eq(sessions.id, hashToken(jar.get("pbs_session")!.value)));
    return s!;
  };
  const told = () => db.select().from(notifications).where(and(eq(notifications.workspaceId, w.A.id), eq(notifications.kind, "connector_attention")));
  const lines = () => db.select().from(auditLog).where(and(eq(auditLog.workspaceId, w.A.id), eq(auditLog.action, "emergency_login.used")));
  try {
    const usual = await signIn(false);
    assert.ok(!usual.emergency && usual.expiresAt.getTime() - Date.now() > 86_400_000);
    assert.equal((await lines()).length, 0);
    const s = await signIn(true);
    const minutes = (s.expiresAt.getTime() - Date.now()) / 60_000;
    assert.ok(s.emergency && minutes > 118 && minutes <= 120, String(minutes));
    assert.equal(jar.get("pbs_session")!.maxAge, 7200);
    assert.equal((await lines()).length, 1);
    assert.deepEqual((await told()).map((n) => n.userId), [w.admin.id], "the other owners and admins, nobody else");
    const auth = load<typeof import("./auth")>("auth");
    assert.equal(await auth.isEmergencySession(), true);
  } finally {
    await db.delete(sessions).where(eq(sessions.email, w.owner.email));
    await w.cleanup().catch(() => undefined);
  }
});
