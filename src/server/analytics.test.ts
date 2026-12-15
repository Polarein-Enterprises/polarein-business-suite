/* 7.4 page analytics: the debounce windows, and the counters' upserts against Postgres (skipped without DATABASE_URL). */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { AUDIT_KIND, DEBOUNCE, EVENT_KINDS, KIND_FILTERS, statParams, tracksViews } from "@/lib/page-events";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;

test("windows: a view per 30 minutes, an edit per 5-minute stretch", () => {
  assert.deepEqual(statParams("p", "u", "view"), ["p", "u", "1800"]);
  assert.deepEqual(statParams("p", "u", "edit"), ["p", "u", "300"]);
  assert.equal(DEBOUNCE.view.seconds, 1800);
});

test("view tracking is on unless the workspace turned it off", () => {
  assert.equal(tracksViews({}), true);
  assert.equal(tracksViews(null), true);
  assert.equal(tracksViews({ "analytics.trackViews": false }), false);
});

test("every audit action and filter maps to a known kind", () => {
  for (const k of Object.values(AUDIT_KIND)) assert.ok(EVENT_KINDS.includes(k));
  for (const f of KIND_FILTERS) for (const k of f.kinds) assert.ok(EVENT_KINDS.includes(k));
});

test("counters: a view counts once per person per 30 minutes; an edit per 5-minute stretch that slides", { skip }, async () => {
  const { db, schema } = await import("./db");
  const { recordDebounced } = await import("./analytics");
  const { sql } = await import("drizzle-orm");
  const [ws] = await db.select().from(schema.workspaces).limit(1);
  const users = await db.select().from(schema.users).limit(2);
  assert.ok(ws && users.length === 2, "needs the seeded workspace with two people");
  const [page] = await db.insert(schema.pages).values({ workspaceId: ws.id, ownerId: users[0].id, title: "zz analytics test", position: "a0", createdBy: users[0].id }).returning({ id: schema.pages.id });
  const [a, b] = users;
  const page_ = async () => (await db.select().from(schema.pageStats).where(sql`${schema.pageStats.pageId} = ${page.id}`))[0];
  const person = async (id: string) => (await db.select().from(schema.pagePersonStats).where(sql`${schema.pagePersonStats.pageId} = ${page.id} and ${schema.pagePersonStats.userId} = ${id}`))[0];
  // Moves the person's timestamps back, as if the last view or edit was `minutes` ago.
  const age = (col: "last_viewed_at" | "last_edited_at", minutes: number) => db.execute(sql`update page_person_stats set ${sql.raw(col)} = ${sql.raw(col)} - make_interval(mins => ${minutes}) where page_id = ${page.id}`);
  try {
    await recordDebounced(page.id, a.id, "view");
    await recordDebounced(page.id, a.id, "view"); // inside 30 minutes: not counted
    await recordDebounced(page.id, b.id, "view");
    assert.equal((await page_()).viewCount, 2);
    assert.equal((await person(a.id)).views, 1);
    assert.equal((await page_()).lastViewedBy, b.id);
    await age("last_viewed_at", 31);
    await recordDebounced(page.id, a.id, "view");
    assert.equal((await page_()).viewCount, 3, "after the window the person's next view counts");
    assert.equal((await person(a.id)).views, 2);
    assert.equal((await person(b.id)).views, 1);

    await recordDebounced(page.id, a.id, "edit");
    await age("last_edited_at", 4);
    await recordDebounced(page.id, a.id, "edit"); // 4 minutes later: same stretch, slides forward
    let pe = await person(a.id);
    assert.equal(pe.edits, 1);
    assert.equal((await page_()).editCount, 1);
    assert.ok(Date.now() - pe.lastEditedAt!.getTime() < 60_000, "last edit moved to now");
    await age("last_edited_at", 6);
    await recordDebounced(page.id, a.id, "edit"); // a gap over 5 minutes: a new stretch
    pe = await person(a.id);
    assert.equal(pe.edits, 2);
    assert.equal((await page_()).editCount, 2);
    assert.equal((await page_()).lastEditedBy, a.id);

    // Concurrent opens count once: the upsert is atomic.
    await Promise.all(Array.from({ length: 5 }, () => recordDebounced(page.id, b.id, "edit")));
    assert.equal((await person(b.id)).edits, 1, "the person's own count is exact under concurrency");
  } finally {
    await db.delete(schema.pages).where(sql`${schema.pages.id} = ${page.id}`);
  }
});
