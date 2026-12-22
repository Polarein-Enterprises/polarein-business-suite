/*
 * Inbox access, workspace templates and alerts against Postgres (skipped without DATABASE_URL; run alone): an item for a page
 * the person can no longer open is nowhere, a template carries only what its saver can open, and the 7.7 alerts are sent.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { and, eq, sql } from "drizzle-orm";
import { load, me } from "./platform-test-env.test";
import { purgeAuditLog } from "./test-support/purge-audit";
import { apiTokens, notifications, pageTemplates, teamspaceMembers, users } from "./db/schema";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;

test("inbox, templates and alerts follow access", { skip, timeout: 90_000 }, async () => {
  const { makeWorld } = load<typeof import("./notify-world.test")>("notify-world.test");
  const { notify } = load<typeof import("./notify")>("notify");
  const { listInbox } = load<typeof import("./inbox-actions")>("inbox-actions");
  const { unreadCount } = load<typeof import("./notify/stream")>("notify/stream");
  const { getHomeExtras } = load<typeof import("./workspace")>("workspace");
  const live = load<typeof import("../app/api/notifications/live/route")>("../app/api/notifications/live/route");
  const PT = load<typeof import("./page-tools")>("page-tools");
  const A = load<typeof import("./actions")>("actions");
  const { handleUserRemoved } = load<typeof import("./user-removed")>("user-removed");
  const w = await makeWorld("inbox");
  const mine = (userId: string, kind: string) => w.db.select().from(notifications).where(and(eq(notifications.userId, userId), eq(notifications.kind, kind as "update")));
  try {
    await notify(w.sql, { workspaceId: w.A.id, userId: w.bob.id, event: "mention.created", actorId: w.alice.id, pageId: w.P.id, sourceId: "m:1", aimed: true });
    await w.db.insert(notifications).values({ workspaceId: w.A.id, userId: w.bob.id, pageId: w.P.id, kind: "reminder", sourceId: "form-open:1", detail: { href: "/f/zz" } as object });
    await w.db.insert(notifications).values({ workspaceId: w.A.id, userId: w.bob.id, pageId: w.P.id, kind: "show", sourceId: "show:1", actorId: w.alice.id });
    me.user = w.bob;
    assert.equal((await listInbox()).items.length, 3);
    await w.db.delete(teamspaceMembers).where(and(eq(teamspaceMembers.teamspaceId, w.ts.id), eq(teamspaceMembers.userId, w.bob.id)));
    await w.db.execute(sql`update pages set title = 'ZZ SECRET' where id = ${w.P.id}`);
    const after3 = (await listInbox()).items;
    assert.deepEqual(after3.map((r) => [r.kind, r.pageTitle, r.pageId]), [["reminder", "", ""]], "only the form's own link is left, without the table");
    assert.equal(await unreadCount(w.bob), 1);
    const home = await getHomeExtras(w.bob, { shared: false });
    assert.equal(home.inbox.unread, 1);
    assert.ok(!JSON.stringify(home.inbox).includes("SECRET"));
    const popups = await (await live.GET(new Request("http://x/api/notifications/live?after=2000-01-01T00:00:00Z"))).json();
    assert.ok(popups.items.length === 1 && !JSON.stringify(popups).includes("SECRET"));

    // The badge counts what the list shows: an item on a page in Trash stays, marked there, and still counts.
    const gone = await w.page({ title: "ZZ trashed" });
    await notify(w.sql, { workspaceId: w.A.id, userId: w.alice.id, event: "mention.created", actorId: w.root.id, pageId: gone.id, sourceId: "m:t", aimed: true });
    await w.db.execute(sql`update pages set deleted_at = now() where id = ${gone.id}`);
    me.user = w.alice;
    assert.deepEqual([(await listInbox()).unread, await unreadCount(w.alice)], [1, 1]);

    // Templates are the whole organisation's: a child its saver can't open stays out.
    const root = await w.page({ title: "ZZ root" });
    await w.page({ title: "ZZ open child", parentId: root.id });
    await w.page({ title: "ZZ HIDDEN child", parentId: root.id, accessRestricted: true });
    me.user = w.alice;
    assert.ok((await PT.savePageTemplate(root.id, { name: "ZZ t", includeSubpages: true })).ok);
    const [pt] = await w.db.select().from(pageTemplates).where(eq(pageTemplates.workspaceId, w.A.id));
    assert.ok(JSON.stringify(pt.content).includes("ZZ open child") && !JSON.stringify(pt.content).includes("HIDDEN"));

    // Added to a teamspace: told once, never the one adding.
    me.user = w.root;
    assert.ok((await A.addTeamspaceMember(w.ts.id, w.carol.id)).ok);
    assert.ok((await A.addTeamspaceMember(w.ts.id, w.carol.id)).ok);
    assert.equal((await mine(w.carol.id, "update")).length, 1);
    assert.ok((await A.addTeamspaceMembers(w.ts.id, [w.bob.id, w.root.id])).ok);
    assert.equal((await mine(w.bob.id, "update")).length, 1);
    assert.equal((await mine(w.root.id, "update")).length, 0);

    // Someone who owns an API token leaves: owners and admins hear that it is paused.
    await w.db.insert(apiTokens).values({ workspaceId: w.A.id, name: "ZZ token", tokenPrefix: "zzzz", tokenHash: String(w.tag).padStart(64, "0"), ownerId: w.alice.id });
    await w.db.update(users).set({ active: false }).where(eq(users.id, w.alice.id));
    await handleUserRemoved(w.A.id, w.alice.id, async () => new Response("{}"));
    const [told] = await mine(w.root.id, "system");
    assert.deepEqual([(told?.params as { title?: string })?.title, told?.actorLabel], ["ZZ token", "Alice"]);
  } finally {
    await w.db.delete(notifications).where(eq(notifications.workspaceId, w.A.id));
    await purgeAuditLog(w.db, [w.A.id, w.B.id]);
    for (const t of [apiTokens, pageTemplates]) await w.db.delete(t).where(eq(t.workspaceId, w.A.id)).catch(() => {});
    await w.cleanup();
  }
});
