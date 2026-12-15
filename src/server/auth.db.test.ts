/*
 * 7.0/7.6 sign-in against Postgres (skipped without DATABASE_URL; run with
 * pnpm tsx --env-file=.env --test src/server/auth.db.test.ts). Everything runs in a rolled-back transaction.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { and, asc, eq, gt } from "drizzle-orm";
import { hashToken, newToken, pickWorkspace } from "../lib/auth";
import { loginTokens, sessions, users, workspaces } from "./db/schema";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());

const skip = !process.env.DATABASE_URL;
const rollback = new Error("rollback");

test("against the database: one email in two workspaces, picked by the cookie; same email twice in one workspace is refused", { skip }, async () => {
  const { db } = await import("./db");
  await db
    .transaction(async (tx) => {
      const email = `zz-auth-${Date.now()}@example.com`;
      const [a] = await tx.insert(workspaces).values({ name: "ZZ A" }).returning();
      const [b] = await tx.insert(workspaces).values({ name: "ZZ B" }).returning();
      await tx.insert(users).values({ workspaceId: a.id, email, name: "Z" });
      await tx.insert(users).values({ workspaceId: b.id, email, name: "Z" });
      const rows = await tx.select().from(users).where(and(eq(users.email, email), eq(users.active, true))).orderBy(asc(users.createdAt));
      assert.equal(rows.length, 2);
      assert.equal(pickWorkspace(rows, b.id)?.workspaceId, b.id);
      assert.equal(pickWorkspace(rows, crypto.randomUUID())?.workspaceId, rows[0].workspaceId);
      await assert.rejects(tx.transaction(async (t2) => t2.insert(users).values({ workspaceId: a.id, email, name: "Dup" })));
      throw rollback;
    })
    .catch((e) => {
      if (e !== rollback) throw e;
    });
});

test("against the database: a sign-in link works once and not after it expires; sessions store only the hash", { skip }, async () => {
  const { db } = await import("./db");
  await db
    .transaction(async (tx) => {
      const use = async (t: string) => (await tx.delete(loginTokens).where(and(eq(loginTokens.id, hashToken(t)), gt(loginTokens.expiresAt, new Date()))).returning()).length;
      const live = newToken();
      const old = newToken();
      await tx.insert(loginTokens).values([
        { id: hashToken(live), email: "zz@example.com", expiresAt: new Date(Date.now() + 60_000) },
        { id: hashToken(old), email: "zz@example.com", expiresAt: new Date(Date.now() - 1) },
      ]);
      assert.equal(await use(live), 1);
      assert.equal(await use(live), 0);
      assert.equal(await use(old), 0);
      const s = newToken();
      await tx.insert(sessions).values({ id: hashToken(s), email: "zz@example.com", expiresAt: new Date(Date.now() + 60_000) });
      assert.equal((await tx.select().from(sessions).where(eq(sessions.id, s))).length, 0);
      assert.equal((await tx.select().from(sessions).where(eq(sessions.id, hashToken(s)))).length, 1);
      throw rollback;
    })
    .catch((e) => {
      if (e !== rollback) throw e;
    });
});
