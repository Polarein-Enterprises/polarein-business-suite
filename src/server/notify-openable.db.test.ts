/*
 * Review round 6, P6: the one-by-one access question is asked only for notices a public link or a meeting could still open.
 * Run alone: pnpm exec tsx --env-file=.env --test src/server/notify-openable.db.test.ts
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { eq } from "drizzle-orm";
import { load } from "./platform-test-env.test";
import { meetingAttendees, meetings, shareLinkRedemptions, shareLinks, teamspaces } from "./db/schema";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;
const req = createRequire(`${process.cwd()}/src/server/x.ts`);
const canOpen = req(`${process.cwd()}/src/server/notify/can-open.ts`) as typeof import("./notify/can-open");
const asked: string[] = [];
const file = `${process.cwd()}/src/server/notify/can-open.ts`;
req.cache[file] = { id: file, filename: file, loaded: true, exports: { canOpenNow: (...a: Parameters<typeof canOpen.canOpenNow>) => (asked.push(a[2]), canOpen.canOpenNow(...a)) } } as never;

test("only meetings and live public links are asked one by one", { skip, timeout: 90_000 }, async () => {
  const { makeWorld } = load<typeof import("./notify-world.test")>("notify-world.test");
  const V = load<typeof import("./notify/visible")>("notify/visible");
  const w = await makeWorld("openable");
  try {
    const [hidden] = await w.db.insert(teamspaces).values({ workspaceId: w.A.id, name: `ZZ hidden ${w.tag}`, visibility: "private", createdBy: w.root.id }).returning();
    const gone = [];
    for (let i = 0; i < 5; i++) gone.push(await w.page({ teamspaceId: hidden.id }));
    const linked = await w.page({ teamspaceId: hidden.id });
    const dead = await w.page({ teamspaceId: hidden.id });
    const table = await w.page({ teamspaceId: hidden.id, kind: "database" });
    const row = await w.page({ teamspaceId: hidden.id, parentId: table.id });
    const meeting = await w.page({ teamspaceId: hidden.id });
    await w.db.insert(meetings).values({ id: meeting.id, workspaceId: w.A.id, ownerUserId: w.root.id, mode: "online", language: "en", heldAt: new Date(), status: "scheduled" });
    await w.db.insert(meetingAttendees).values({ meetingId: meeting.id, userId: w.bob.id, displayName: "Bob", addedBy: w.root.id });
    for (const [p, revokedAt] of [[linked, null], [dead, new Date()], [table, null]] as const) {
      const [l] = await w.db.insert(shareLinks).values({ token: `zz-${p.id}`, pageId: p.id, level: "view", createdBy: w.root.id, revokedAt } as never).returning();
      await w.db.insert(shareLinkRedemptions).values({ linkId: l.id, userId: w.bob.id });
    }
    const all = [w.P, ...gone, linked, dead, row, meeting];
    const out = await V.visibleNotices(w.bob, all.map((p) => ({ pageId: p.id })));
    assert.deepEqual(out.map((r) => r.pageId).sort(), [w.P.id, linked.id, row.id, meeting.id].sort());
    assert.deepEqual(asked.sort(), [linked.id, row.id, meeting.id].sort(), "not the pages nothing could open");
  } finally {
    await w.db.delete(meetings).where(eq(meetings.workspaceId, w.A.id));
    await w.cleanup();
  }
});
