/*
 * 7.8 GP-2/3: scripts/setup-token.ts and scripts/emergency-admin.ts run as real processes against Postgres (skipped without
 * DATABASE_URL; run alone). The setup-token success path needs a database with no workspace (a scratch one); elsewhere only
 * its refusal is checked and setup_state is left alone. Own workspace "ZZ install-cli", removed at the end.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { after, test } from "node:test";
import { eq, sql } from "drizzle-orm";
import { hashToken } from "@/lib/auth";
import { auditLog, loginTokens, setupState, users, workspaces } from "./db/schema";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;

const run = (script: string, args: string[], env: Record<string, string> = {}) => {
  const r = spawnSync("node_modules/.bin/tsx", [`scripts/${script}.ts`, ...args], {
    encoding: "utf8",
    input: "",
    env: { ...process.env, APP_URL: "https://zz.example.test/", DEPLOYMENT: "dedicated", ...env },
  });
  return { code: r.status, out: r.stdout + r.stderr };
};

test("setup-token and emergency-admin", { skip, timeout: 120_000 }, async () => {
  const { db } = await import("./db");
  const { purgeAuditLog } = await import("./test-support/purge-audit");
  const [{ n }] = (await db.execute(sql`select count(*)::int as n from workspaces`)) as unknown as { n: number }[];
  const fresh = n === 0 && (await db.select().from(setupState)).length === 0;
  const made: string[] = [];
  const email = (who: string) => `zz-${who}-${Date.now()}@example.test`;
  const owner = email("owner");
  const member = email("member");
  try {
    let hash = "";
    if (fresh) {
      assert.notEqual(run("setup-token", []).code, 0, "no terminal and no --yes");
      assert.equal((await db.select().from(setupState)).length, 0);
      const r = run("setup-token", ["--yes"]);
      assert.equal(r.code, 0, r.out);
      assert.match(r.out, /https:\/\/zz\.example\.test\/setup\n/);
      const token = /Setup token: (\S+)/.exec(r.out)![1];
      const [row] = await db.select().from(setupState);
      hash = row.setupTokenHash!;
      assert.equal(hash, hashToken(token));
      await db.update(setupState).set({ tokenFailures: 10, lockedUntil: new Date(Date.now() + 60_000) });
      assert.equal(run("setup-token", ["--yes"]).code, 0);
      const [next] = await db.select().from(setupState);
      assert.notEqual(next.setupTokenHash, hash);
      assert.deepEqual([next.tokenFailures, next.lockedUntil], [0, null]);
      hash = next.setupTokenHash!;
    }

    const [ws] = await db.insert(workspaces).values({ name: "ZZ install-cli" }).returning();
    made.push(ws.id);
    await db.insert(users).values([
      { workspaceId: ws.id, email: owner, name: "ZZ Owner", role: "owner" },
      { workspaceId: ws.id, email: member, name: "ZZ Member", role: "member" },
    ]);
    const lines = () => db.select().from(auditLog).where(eq(auditLog.workspaceId, ws.id));
    const links = () => db.select().from(loginTokens).where(eq(loginTokens.email, owner));

    // A workspace that the wizard did not just make: no setup, nothing written.
    const refused = run("setup-token", ["--yes"]);
    assert.notEqual(refused.code, 0, refused.out);
    assert.equal((await lines()).length, 0);
    if (fresh) {
      assert.equal((await db.select().from(setupState))[0].setupTokenHash, hash);
      await db.update(setupState).set({ status: "workspace_created", workspaceId: ws.id });
      assert.equal(run("setup-token", ["--yes"]).code, 0);
      assert.deepEqual((await lines()).map((l) => l.action), ["setup.token_reset"]);
      await db.update(setupState).set({ status: "complete" });
      assert.match(run("setup-token", ["--yes"]).out, /already finished/);
      await purgeAuditLog(db, [ws.id]);
    }

    assert.match(run("emergency-admin", [owner, "--yes"], { DEPLOYMENT: "hosted" }).out, /dedicated install/);
    assert.match(run("emergency-admin", [member, "--yes"]).out, /No active owner or admin/);
    assert.notEqual(run("emergency-admin", [owner]).code, 0, "no terminal and no --yes");
    assert.equal((await links()).length, 0);
    assert.equal((await lines()).length, 0);

    const r = run("emergency-admin", [owner.toUpperCase(), "--yes"]);
    assert.equal(r.code, 0, r.out);
    const token = /https:\/\/zz\.example\.test\/login\?t=([A-Za-z0-9_-]{43})/.exec(r.out)![1];
    const [link] = await links();
    assert.equal(link.id, hashToken(token));
    assert.equal(link.emergency, true);
    const minutes = (link.expiresAt.getTime() - Date.now()) / 60_000;
    assert.ok(minutes > 13 && minutes <= 15);
    const [line] = await lines();
    assert.deepEqual([line.action, line.actorLabel, line.targetLabel], ["auth.emergency_link", "Server command line", "ZZ Owner"]);
    assert.ok(!JSON.stringify(line).includes(token));
  } finally {
    await db.delete(loginTokens).where(eq(loginTokens.email, owner));
    if (fresh) await db.delete(setupState);
    await purgeAuditLog(db, made);
    for (const id of made) {
      await db.delete(users).where(eq(users.workspaceId, id));
      await db.delete(workspaces).where(eq(workspaces.id, id));
    }
  }
});
