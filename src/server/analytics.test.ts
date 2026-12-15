/* 7.4 page analytics: the chart's span, and the debounce of views and edits (the latter against Postgres, skipped without DATABASE_URL). */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { AUDIT_KIND, DEBOUNCE, EVENT_KINDS, KIND_FILTERS, eventParams, tracksViews } from "@/lib/page-events";
import { chartSpan } from "./analytics";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;

test("windows: a view per 30 minutes from the first, edits slide on 5 minutes", () => {
  assert.deepEqual(DEBOUNCE.view, { seconds: 1800, slide: false });
  assert.deepEqual(DEBOUNCE.edit, { seconds: 300, slide: true });
  assert.deepEqual(eventParams("p", "u", "view", { a: 1 }), ["p", "u", "view", "1800", "false", '{"a":1}']);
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

test("chart span: daily for fixed ranges, weekly for a long 'all'", () => {
  assert.deepEqual(chartSpan("7d", "2026-12-15", null), { start: "2026-12-09", bucket: "day" });
  assert.deepEqual(chartSpan("90d", "2026-12-15", null), { start: "2026-09-17", bucket: "day" });
  assert.deepEqual(chartSpan("all", "2026-12-15", "2026-12-01"), { start: "2026-12-01", bucket: "day" });
  assert.deepEqual(chartSpan("all", "2026-12-15", null), { start: "2026-12-09", bucket: "day" });
  assert.deepEqual(chartSpan("all", "2026-12-15", "2026-03-04"), { start: "2026-03-02", bucket: "week" }); // a Monday
});

test("views fold per person per 30 minutes; edits slide; people and kinds stay apart", { skip }, async () => {
  const { db, schema } = await import("./db");
  const { recordDebounced } = await import("./analytics");
  const { sql } = await import("drizzle-orm");
  const [ws] = await db.select().from(schema.workspaces).limit(1);
  const users = await db.select().from(schema.users).limit(2);
  assert.ok(ws && users.length === 2, "needs the seeded workspace with two people");
  const [page] = await db.insert(schema.pages).values({ workspaceId: ws.id, ownerId: users[0].id, title: "zz analytics test", position: "a0", createdBy: users[0].id }).returning({ id: schema.pages.id });
  const rows = () => db.select().from(schema.pageEvents).where(sql`${schema.pageEvents.pageId} = ${page.id}`).orderBy(schema.pageEvents.at);
  const age = (kind: string, minutes: number) => db.execute(sql`update page_events set at = at - make_interval(mins => ${minutes}) where page_id = ${page.id} and kind = ${kind}`);
  try {
    const [a, b] = users;
    await recordDebounced(page.id, a.id, "view");
    await recordDebounced(page.id, a.id, "view");
    await recordDebounced(page.id, b.id, "view");
    let r = await rows();
    assert.equal(r.filter((e) => e.kind === "view").length, 2, "same person within 30 minutes is one view");
    assert.equal(r.find((e) => e.userId === a.id)?.count, 2);
    await age("view", 31);
    await recordDebounced(page.id, a.id, "view");
    assert.equal((await rows()).filter((e) => e.kind === "view").length, 3, "after the window a new view");

    await recordDebounced(page.id, a.id, "edit", { body: true });
    await age("edit", 4);
    await recordDebounced(page.id, a.id, "edit", { props: true }); // 4 minutes later: the same edit row, slid forward
    r = await rows();
    const edits = r.filter((e) => e.kind === "edit");
    assert.equal(edits.length, 1);
    assert.deepEqual(edits[0].detail, { body: true, props: true });
    assert.equal(edits[0].count, 2);
    assert.ok(Date.now() - edits[0].at.getTime() < 60_000, "the row's time moved to the latest edit");
    await age("edit", 6);
    await recordDebounced(page.id, a.id, "edit", { body: true });
    assert.equal((await rows()).filter((e) => e.kind === "edit").length, 2, "a gap over 5 minutes starts a new edit row");
  } finally {
    await db.delete(schema.pages).where(sql`${schema.pages.id} = ${page.id}`);
  }
});
