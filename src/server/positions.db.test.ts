/*
 * Order keys under simultaneous writes: pages, rows and columns made at once get places of their own, and a drop between
 * two that already share one works without changing the order of the rest.
 * Run alone: pnpm exec tsx --env-file=.env --test src/server/positions.db.test.ts
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { eq, inArray, sql } from "drizzle-orm";
import { databaseProps, databaseViews, pages, teamspaceMembers } from "./db/schema";
import { as, load, makeWorld } from "./search/test-world";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());

test("simultaneous creates get their own places, and a drop between two equal ones works", { skip: !process.env.DATABASE_URL, timeout: 200_000 }, async () => {
  const w = await makeWorld();
  const { db, owner } = w;
  const P = load<typeof import("./actions")>("actions");
  const D = load<typeof import("./database-actions")>("database-actions");
  const V = load<typeof import("./view-actions")>("view-actions");
  const ok = async (r: unknown) => assert.equal((r as { ok: boolean }).ok, true, JSON.stringify(r));
  type Row = { id: string; position: string };
  const inOrder = (list: Row[]) => [...list].sort((a, b) => (a.position < b.position ? -1 : a.position > b.position ? 1 : 0)).map((r) => r.id);
  const distinct = (list: Row[]) => new Set(list.map((r) => r.position)).size;
  try {
    as(owner);
    const table = await w.mk({ title: "ZZ table", kind: "database" });
    await w.prop(table.id, "Name", "title");
    const top = () => db.select().from(pages).where(sql`teamspace_id = ${w.home.id} and parent_id is null and id <> ${table.id}`);
    const rows = () => db.select().from(pages).where(eq(pages.parentId, table.id));
    const props = () => db.select().from(databaseProps).where(eq(databaseProps.databasePageId, table.id));

    await Promise.all([1, 2, 3, 4, 5].map((i) => P.createPage({ title: `ZZ p${i}`, teamspaceId: w.home.id }).then(ok)));
    assert.equal(distinct(await top()), 5, "pages made at once");
    await Promise.all(Array.from({ length: 12 }, () => D.addRow(table.id).then(ok)));
    assert.equal(distinct(await rows()), 12, "rows added at once");
    await Promise.all([1, 2, 3, 4].map((i) => D.addProp(table.id, { name: `ZZ c${i}`, type: "text" }).then(ok)));
    assert.equal(distinct((await props()).filter((p) => p.name.startsWith("ZZ c"))), 4, "columns added at once");

    // Data from before: everything on one key, between two neighbours that must stay where they are.
    for (const [name, list, level, move] of [
      ["pages", top, async (ids: string[]) => void (await db.update(pages).set({ position: "a5" }).where(inArray(pages.id, ids))), (id: string, b: string, a: string) => P.movePage({ pageId: id, parentId: null, teamspaceId: w.home.id, beforeId: b, afterId: a })],
      ["rows", rows, async (ids: string[]) => void (await db.update(pages).set({ position: "a5" }).where(inArray(pages.id, ids))), (id: string, b: string, a: string) => P.movePage({ pageId: id, parentId: table.id, teamspaceId: null, beforeId: b, afterId: a })],
      ["columns", props, async (ids: string[]) => void (await db.update(databaseProps).set({ position: "a5" }).where(inArray(databaseProps.id, ids))), (id: string, b: string, a: string) => D.moveProp(id, b, a)],
    ] as const) {
      const all = inOrder(await list());
      // The first stays before the tied ones, the last after them.
      const [first, last, tied] = [all[0], all[all.length - 1], all.slice(1, -1)];
      const set = name === "columns" ? databaseProps : pages;
      await db.update(set).set({ position: "a4" }).where(eq(set.id, first));
      await db.update(set).set({ position: "a6" }).where(eq(set.id, last));
      await level(tied);
      // As a reader sees ties: in the order they are stored.
      const seen = [...(await db.execute<{ id: string }>(sql`select id from ${set} where id in (${sql.join(tied.map((i) => sql`${i}::uuid`), sql`, `)}) order by ctid`))].map((r) => r.id);
      const moved = seen[seen.length - 1];
      await ok(await move(moved, seen[0], seen[1]));
      const now = await list();
      assert.equal(distinct(now), now.length, `${name}: every place its own after the drop`);
      assert.deepEqual(inOrder(now), [first, seen[0], moved, ...seen.slice(1, -1), last], `${name}: the order`);
      // Seen the other way round from how they are stored: the person's order wins.
      await level(tied);
      const [x, y, z] = [...(await db.execute<{ id: string }>(sql`select id from ${set} where id in (${sql.join(tied.map((i) => sql`${i}::uuid`), sql`, `)}) order by ctid`))].map((r) => r.id);
      await ok(await move(z, y, x));
      const then = inOrder(await list());
      assert.deepEqual(then.slice(then.indexOf(y), then.indexOf(y) + 3), [y, z, x], `${name}: between them as they were seen`);
    }

    // Views and teamspaces in the sidebar use the same helper.
    const views = await db.insert(databaseViews).values([1, 2, 3].map((i) => ({ databasePageId: table.id, name: `ZZ v${i}`, spec: {} as never, position: "a5", createdBy: owner.id }))).returning();
    await ok(await V.moveView(views[2].id, views[0].id, views[1].id));
    assert.deepEqual(inOrder(await db.select().from(databaseViews).where(eq(databaseViews.databasePageId, table.id))), [views[0].id, views[2].id, views[1].id], "views");
    await db.insert(teamspaceMembers).values({ teamspaceId: w.bHome.id, userId: owner.id, role: "member", sidebarPosition: "a0" });
    await db.update(teamspaceMembers).set({ sidebarPosition: "a0" }).where(eq(teamspaceMembers.userId, owner.id));
    await ok(await P.moveTeamspace(w.secret.id, w.home.id, w.bHome.id));
    const spaces = await db.select().from(teamspaceMembers).where(eq(teamspaceMembers.userId, owner.id));
    assert.deepEqual(inOrder(spaces.map((s) => ({ id: s.teamspaceId, position: s.sidebarPosition }))), [w.home.id, w.secret.id, w.bHome.id], "teamspaces");
  } finally {
    await w.cleanup();
  }
});
