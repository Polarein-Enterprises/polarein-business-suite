/*
 * R34-8 through the actions: the end day of a share and of a link is a day in the organisation's zone, with the server in
 * another one, on both sides of UTC; saving it again or changing the role never moves it.
 * Skipped without DATABASE_URL; run alone: pnpm exec tsx --env-file=.env --test src/server/share-day.db.test.ts
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { and, eq } from "drizzle-orm";
import { pageShares, shareLinks, workspaces } from "./db/schema";
import { as, load, makeWorld } from "./search/test-world";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());

const CASES = [
  ["America/Los_Angeles", "Asia/Kolkata", "2030-05-06T18:29:59.000Z"],
  ["Asia/Tokyo", "America/New_York", "2030-05-07T03:59:59.000Z"],
] as const;

test("R34-8: end days are the organisation's", { skip: !process.env.DATABASE_URL }, async () => {
  const before = process.env.TZ;
  const w = await makeWorld();
  const share = load<typeof import("./share-actions")>("share-actions");
  try {
    for (const [server, org, ends] of CASES) {
      process.env.TZ = server;
      await w.db.update(workspaces).set({ settings: { "workspace.timezone": org, "org.security": { publicLinks: true } } }).where(eq(workspaces.id, w.A.id));
      const page = await w.mk({});
      as(w.owner);
      const state = async () => {
        const r = await share.getShareState(page.id);
        assert.ok(r.ok, JSON.stringify(r));
        return r.data;
      };
      const mine = async () => (await w.db.select().from(pageShares).where(and(eq(pageShares.pageId, page.id), eq(pageShares.userId, w.member2.id))))[0];
      const invited = await share.invite(page.id, { principals: [{ kind: "user", id: w.member2.id }], level: "view", expiresOn: "2030-05-06" });
      assert.ok(invited.ok, JSON.stringify(invited));
      assert.equal((await mine()).expiresAt!.toISOString(), ends, `share, ${server} server, ${org} organisation`);
      const entry = async () => (await state()).entries.find((e) => e.id === w.member2.id)!;
      assert.equal((await entry()).expiresOn, "2030-05-06");
      assert.ok((await share.setShare(page.id, (await mine()).id, "comment")).ok);
      assert.ok((await share.setShare(page.id, (await mine()).id, "comment", (await entry()).expiresOn)).ok);
      assert.equal((await mine()).expiresAt!.toISOString(), ends);

      const link = async () => (await w.db.select().from(shareLinks).where(eq(shareLinks.pageId, page.id)))[0];
      const made = await share.setGeneralAccess(page.id, { level: "view", expiresOn: "2030-05-06" });
      assert.ok(made.ok, JSON.stringify(made));
      assert.equal((await link()).expiresAt!.toISOString(), ends, "link");
      assert.equal((await state()).link!.expiresOn, "2030-05-06");
      assert.ok((await share.setGeneralAccess(page.id, { level: "comment", expiresOn: (await state()).link!.expiresOn })).ok);
      assert.equal((await link()).expiresAt!.toISOString(), ends);

      // A link saved before this, at the end of the day on the server's clock: it shows that day and doesn't move.
      const old = new Date("2030-06-01T23:59:59");
      await w.db.update(shareLinks).set({ expiresAt: old }).where(eq(shareLinks.pageId, page.id));
      assert.equal((await state()).link!.expiresOn, "2030-06-01");
      assert.ok((await share.setGeneralAccess(page.id, { level: "view", expiresOn: "2030-06-01" })).ok);
      assert.equal((await link()).expiresAt!.toISOString(), old.toISOString());
      assert.equal((await state()).today, new Intl.DateTimeFormat("en-CA", { timeZone: org }).format(new Date()));
    }
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
    await w.db.delete(shareLinks).where(eq(shareLinks.createdBy, w.owner.id));
    await w.cleanup().catch((e) => console.error("cleanup", e.message));
  }
});
