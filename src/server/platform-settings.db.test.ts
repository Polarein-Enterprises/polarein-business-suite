/*
 * 7.7 platform settings against Postgres (skipped without DATABASE_URL; run alone:
 * pnpm exec tsx --env-file=.env --test src/server/platform-settings.db.test.ts). Workspaces "ZZ platform", purged at the end.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createRequire } from "node:module";
import { eq } from "drizzle-orm";
import { auditLog, users, workspaces } from "./db/schema";
import { purgeAuditLog } from "./test-support/purge-audit";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;
const req = createRequire(`${process.cwd()}/src/server/x.ts`);
req.cache[req.resolve("server-only")] = { id: "so", filename: "so", loaded: true, exports: {} } as never;
const load = <T,>(m: string) => req(`${process.cwd()}/src/server/${m}.ts`) as T;

test("platform settings: defaults, admin update + audit line, Member refused, validation, workspace isolation", { skip, timeout: 60_000 }, async () => {
  const { db } = load<typeof import("./db/index")>("db/index");
  const { getPlatformSettings, updatePlatformSettings, PLATFORM_DEFAULTS } = load<typeof import("./platform-settings")>("platform-settings");
  const [ws] = await db.insert(workspaces).values({ name: "ZZ platform" }).returning();
  const [other] = await db.insert(workspaces).values({ name: "ZZ platform other" }).returning();
  try {
    const tag = Date.now();
    const person = (w: string, name: string, role: "owner" | "admin" | "member") => db.insert(users).values({ workspaceId: w, email: `${name}-${tag}@example.com`, name, role }).returning().then((r) => r[0]);
    const admin = await person(ws.id, "ZZ Admin", "admin");
    const member = await person(ws.id, "ZZ Member", "member");
    const otherAdmin = await person(other.id, "ZZ Other", "owner");

    // Defaults with no row.
    assert.deepEqual(await getPlatformSettings(ws.id), PLATFORM_DEFAULTS);
    assert.equal(PLATFORM_DEFAULTS.mcpEnabled, false);

    // Member refused, nothing written.
    await assert.rejects(updatePlatformSettings(member, { mcpEnabled: true }), { code: "FORBIDDEN" });
    assert.equal((await getPlatformSettings(ws.id)).mcpEnabled, false);

    // Validation.
    for (const bad of [{ maxUploadMb: 0 }, { maxUploadMb: 1025 }, { defaultTokenExpiryDays: 366 }, { defaultEmailDelayMinutes: -1 }, { defaultTokenExpiryDays: 1.5 }, { apiEnabled: "yes" }, { nope: 1 }]) {
      await assert.rejects(updatePlatformSettings(admin, bad as never), { code: "VALIDATION" }, JSON.stringify(bad));
    }

    // Admin update, partial, with one audit line.
    const next = await updatePlatformSettings(admin, { mcpEnabled: true, maxUploadMb: 50 });
    assert.equal(next.mcpEnabled, true);
    assert.equal(next.maxUploadMb, 50);
    assert.equal(next.apiEnabled, true);
    assert.deepEqual(await getPlatformSettings(ws.id), next);
    const lines = await db.select().from(auditLog).where(eq(auditLog.workspaceId, ws.id));
    assert.equal(lines.length, 1);
    assert.equal(lines[0].action, "platform.updated");
    assert.equal(lines[0].actorId, admin.id);
    assert.deepEqual((lines[0].detail as { changes: object }).changes, { mcpEnabled: { from: false, to: true }, maxUploadMb: { from: 25, to: 50 } });

    // A no-change save writes nothing more.
    await updatePlatformSettings(admin, { mcpEnabled: true });
    assert.equal((await db.select().from(auditLog).where(eq(auditLog.workspaceId, ws.id))).length, 1);

    // Isolation.
    assert.deepEqual(await getPlatformSettings(other.id), PLATFORM_DEFAULTS);
    await updatePlatformSettings(otherAdmin, { apiEnabled: false });
    assert.equal((await getPlatformSettings(ws.id)).apiEnabled, true);
    assert.equal((await getPlatformSettings(other.id)).apiEnabled, false);
    assert.equal((await db.select().from(auditLog).where(eq(auditLog.workspaceId, ws.id))).length, 1);
  } finally {
    await purgeAuditLog(db, [ws.id, other.id]);
    for (const w of [ws.id, other.id]) {
      await db.delete(users).where(eq(users.workspaceId, w));
      await db.delete(workspaces).where(eq(workspaces.id, w));
    }
  }
});
