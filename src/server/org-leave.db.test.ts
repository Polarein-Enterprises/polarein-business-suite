/*
 * R33-6: someone who leaves by themselves is cleaned up exactly as someone an admin removes; earlier leavers are cleaned up
 * once, from the org.leave audit lines; a deleted organisation is closed to everyone but its owners.
 * Skipped without DATABASE_URL; run alone: pnpm exec tsx --env-file=.env --test src/server/org-leave.db.test.ts
 */
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { and, eq } from "drizzle-orm";
import { apiTokens, auditLog, mcpGrants, mcpOauthClients, pushSubscriptions, userConnections, users, voiceProfiles, workspaces } from "./db/schema";
import { API_TOKEN_PREFIX } from "../lib/api/token";
import { load, makeWorld } from "./search/test-world";

let current: typeof users.$inferSelect;
after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());

const req = createRequire(`${process.cwd()}/src/server/x.ts`);
const stub = (id: string, exports: object) => {
  const f = req.resolve(id);
  req.cache[f] = { id: f, filename: f, loaded: true, exports } as never;
};
stub(`${process.cwd()}/src/server/session.ts`, { getCurrentUser: async () => current, getSignedInUser: async () => current, getSignedInEmail: async () => current.email, getWorkspace: async () => ({ name: "ZZ" }), VIEW_AS_COOKIE: "zz" });
stub("next/headers", { cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }), headers: async () => new Headers() });
stub("next/navigation", { redirect: (to: string) => { throw Object.assign(new Error(`redirect ${to}`), { digest: "NEXT_REDIRECT" }); }, notFound: () => { throw new Error("404"); } });

test("R33-6: leaving is removal", { skip: !process.env.DATABASE_URL }, async (t) => {
  const tmp = await mkdtemp(path.join(tmpdir(), "zz-leave-"));
  process.env.MEETINGS_DATA_DIR = tmp;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response("{}")) as typeof fetch; // the Google revoke
  const w = await makeWorld();
  const client = `zz-leave-${w.tag}`;
  await w.db.insert(mcpOauthClients).values({ clientId: client, clientName: "ZZ", redirectUris: ["https://example.com/cb"] });

  const furnish = async (u: { id: string; workspaceId: string }) => {
    const key = `ws/${u.workspaceId}/voice/${u.id}.webm`;
    await mkdir(path.dirname(path.join(tmp, key)), { recursive: true });
    await writeFile(path.join(tmp, key), "zz");
    await w.db.insert(voiceProfiles).values({ workspaceId: u.workspaceId, userId: u.id, sampleKey: key, status: "pending", consentedAt: new Date(), consentText: "ZZ" });
    await w.db.insert(userConnections).values({ workspaceId: u.workspaceId, userId: u.id, provider: "google", status: "connected" });
    await w.db.insert(apiTokens).values({ workspaceId: u.workspaceId, name: `ZZ ${u.id}`, tokenPrefix: "zztoken", tokenHash: createHash("sha256").update(u.id).digest("hex"), ownerId: u.id });
    await w.db.insert(mcpGrants).values({ workspaceId: u.workspaceId, userId: u.id, clientId: client, status: "active" });
    await w.db.insert(pushSubscriptions).values({ workspaceId: u.workspaceId, userId: u.id, endpoint: `https://push.example/${u.id}`, p256dh: "zz", authSealed: "zz" });
  };
  const left = async (u: { id: string }) => {
    const [p] = await w.db.select().from(users).where(eq(users.id, u.id));
    const [voice, google, token, grant, push] = await Promise.all([
      w.db.select().from(voiceProfiles).where(eq(voiceProfiles.userId, u.id)),
      w.db.select().from(userConnections).where(eq(userConnections.userId, u.id)),
      w.db.select().from(apiTokens).where(eq(apiTokens.ownerId, u.id)),
      w.db.select().from(mcpGrants).where(eq(mcpGrants.userId, u.id)),
      w.db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, u.id)),
    ]);
    return { removed: Boolean(p.removedAt), voice: voice.length, google: google.length, token: token[0]?.status, grant: grant[0]?.status, push: push.filter((d) => !d.revokedAt).length };
  };
  const GONE = { removed: true, voice: 0, google: 0, token: "paused", grant: "revoked", push: 0 };
  const KEPT = { voice: 1, google: 1, token: "active", grant: "active", push: 1 };

  try {
    await t.test("leaving by myself", async () => {
      await furnish(w.member);
      await furnish(w.admin);
      current = w.member;
      await load<typeof import("./org-lifecycle-actions")>("org-lifecycle-actions").leaveOrganisation().catch((e) => assert.match(String(e.message), /redirect/));
      assert.deepEqual(await left(w.member), GONE);
      assert.deepEqual(await left(w.admin), { removed: false, ...KEPT });
    });

    await t.test("people who left earlier, once", async () => {
      const [gone, back, away] = await Promise.all(["gone", "back", "away"].map(async (n) => (await w.db.insert(users).values({ workspaceId: w.A.id, email: `${n}-${w.tag}@example.com`, name: n }).returning())[0]));
      for (const u of [gone, back, away]) await furnish(u);
      const hourAgo = new Date(Date.now() - 3600_000);
      for (const u of [gone, back, away]) await w.db.insert(auditLog).values({ workspaceId: w.A.id, actorId: u.id, action: "org.leave", detail: {}, createdAt: hourAgo });
      // back came back by invitation and stayed; away came back and was later only deactivated.
      for (const u of [back, away]) await w.db.insert(auditLog).values({ workspaceId: w.A.id, actorId: w.owner.id, action: "org.invite", detail: { email: u.email } });
      await w.db.update(users).set({ active: false }).where(eq(users.id, gone.id));
      await w.db.update(users).set({ active: false }).where(eq(users.id, away.id));
      const { cleanUpLeavers } = load<typeof import("./left-cleanup")>("left-cleanup");
      await cleanUpLeavers();
      assert.deepEqual(await left(gone), GONE);
      assert.deepEqual(await left(back), { removed: false, ...KEPT });
      assert.deepEqual(await left(away), { removed: false, ...KEPT });
      assert.equal(await cleanUpLeavers(), 0, "nothing on a second run");
    });

    await t.test("deleted organisation: owners only", async () => {
      const { accessNow } = load<typeof import("./access-sql")>("access-sql");
      const sql = (globalThis as unknown as { sql: Parameters<typeof accessNow>[0] }).sql;
      const page = await w.mk({});
      const { authenticateApiRequest } = load<typeof import("./api/auth")>("api/auth");
      const secret = API_TOKEN_PREFIX + randomBytes(32).toString("base64url");
      await w.db.insert(apiTokens).values({ workspaceId: w.A.id, name: "ZZ deleted", tokenPrefix: "zzdeleted", tokenHash: createHash("sha256").update(secret).digest("hex"), ownerId: w.member2.id });
      const api = async () => (await authenticateApiRequest(new Request("http://x/api/v1/pages", { headers: { authorization: `Bearer ${secret}` } }))).ok;
      assert.equal(await api(), true);
      assert.equal((await accessNow(sql, w.member2.id, page.id)).personOk, true);
      await w.db.update(workspaces).set({ deletedAt: new Date() }).where(eq(workspaces.id, w.A.id));
      try {
        assert.equal((await accessNow(sql, w.member2.id, page.id)).personOk, false);
        assert.equal((await accessNow(sql, w.owner.id, page.id)).personOk, true);
        assert.equal(await api(), false, "a member's API token answers nothing while the organisation is deleted");
      } finally {
        await w.db.update(workspaces).set({ deletedAt: null }).where(eq(workspaces.id, w.A.id));
      }
      assert.equal(await api(), true, "and works again once the deletion is cancelled");
    });
  } finally {
    globalThis.fetch = realFetch;
    await w.db.delete(pushSubscriptions).where(eq(pushSubscriptions.workspaceId, w.A.id));
    await w.db.delete(apiTokens).where(eq(apiTokens.workspaceId, w.A.id));
    await w.db.delete(mcpGrants).where(eq(mcpGrants.clientId, client));
    await w.db.delete(mcpOauthClients).where(and(eq(mcpOauthClients.clientId, client)));
    await w.cleanup().catch((e) => console.error("cleanup", e.message));
    await rm(tmp, { recursive: true, force: true });
  }
});
