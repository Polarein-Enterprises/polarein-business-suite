/* Revoking sessions against Postgres (skipped without DATABASE_URL). Runs in a rolled-back transaction. */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { sessions } from "./db/schema";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;

test("revoking is scoped to the person's email; 'others' keeps this browser", { skip }, async () => {
  const { db } = await import("./db");
  const { activeSessions, revokeOthers, revokeSession } = await import("./sessions");
  const rollback = new Error("rollback");
  const s = Date.now();
  const [a, b] = [`zz-a-${s}@example.com`, `zz-b-${s}@example.com`];
  const future = new Date(Date.now() + 86400_000);
  await db
    .transaction(async (tx) => {
      await tx.insert(sessions).values([
        { id: `zz1${s}`, email: a, expiresAt: future },
        { id: `zz2${s}`, email: a, expiresAt: future },
        { id: `zz3${s}`, email: a, expiresAt: future },
        { id: `zz4${s}`, email: a, expiresAt: new Date(Date.now() - 1000) },
        { id: `zz5${s}`, email: b, expiresAt: future },
      ]);
      assert.equal((await activeSessions(a, tx)).length, 3, "expired ones are not listed");
      assert.equal(await revokeSession(b, `zz1${s}`, tx), false, "someone else's session can't be revoked");
      assert.equal(await revokeSession(a, `zz1${s}`, tx), true);
      assert.equal(await revokeSession(a, `zz1${s}`, tx), false, "already gone");
      assert.equal(await revokeOthers(a, `zz2${s}`, tx), 2); // zz3 and the expired zz4
      assert.deepEqual((await activeSessions(a, tx)).map((x) => x.id), [`zz2${s}`]);
      assert.equal((await activeSessions(b, tx)).length, 1, "the other person is untouched");
      throw rollback;
    })
    .catch((e) => {
      if (e !== rollback) throw e;
    });
});
