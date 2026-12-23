/*
 * PBS-7.2 gaps against the PRD (skipped without DATABASE_URL; pnpm exec tsx --env-file=.env --test src/server/table-gaps.db.test.ts,
 * also with PBS_RLS=1): converting a formula keeps its results (TB-13), the confirm token (TB-13), text to person,
 * "Replace with" (TB-13 logic 10), and the limits of 100 columns and 30 views.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createRequire } from "node:module";
import { eq, inArray, sql } from "drizzle-orm";
import { auditLog, databaseProps, databaseViews, notifications, pages, rowLinks, users, workspaces } from "./db/schema";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());

const skip = !process.env.DATABASE_URL;
const req = createRequire(`${process.cwd()}/src/server/x.ts`);
const stub = (id: string, exports: object) => {
  const f = id.startsWith(".") ? `${process.cwd()}/src/server/${id.slice(2)}.ts` : req.resolve(id);
  req.cache[f] = { id: f, filename: f, loaded: true, exports } as never;
};
const load = <T,>(m: string) => req(`${process.cwd()}/src/server/${m}.ts`) as T;
let me: typeof users.$inferSelect;
stub("server-only", {});
stub("next/cache", { revalidatePath: () => {}, refresh: () => {}, unstable_cache: (fn: unknown) => fn });
stub("./session", { getCurrentUser: async () => me, getSignedInUser: async () => me });

const ok = <T,>(r: { ok: true; data: T } | { ok: false; error: string } | undefined): T => {
  assert.ok(!r || r.ok, JSON.stringify(r));
  return (r as { data: T }).data;
};

async function setup() {
  const { db } = load<typeof import("./db/index")>("db/index");
  const A = load<typeof import("./database-actions")>("database-actions");
  const [ws] = await db.insert(workspaces).values({ name: "ZZ table writes" }).returning();
  [me] = await db.insert(users).values({ workspaceId: ws.id, email: `zz-writes-${Date.now()}-${Math.random()}@example.com`, name: "ZZ Writer", role: "owner" }).returning();
  const table = async (title: string) => {
    const [t] = await db.insert(pages).values({ workspaceId: ws.id, ownerId: me.id, createdBy: me.id, position: "a0", title, kind: "database" }).returning();
    return t.id;
  };
  const prop = async (tableId: string, name: string, type: string) => ok(await A.addProp(tableId, { name, type: type as never })) as string;
  const relation = async (from: string, to: string, name: string, limit: 1 | null = null) => {
    const id = await prop(from, name, "relation");
    ok(await A.updateProp(id, { config: { relation: { databaseId: to, pairedPropId: "auto", limit, pairedName: `${name} back`, pairedLimit: null } } as never }));
    return id;
  };
  const rowsOf = (tableId: string) => db.select().from(pages).where(sql`${pages.parentId} = ${tableId} and ${pages.deletedAt} is null`).orderBy(pages.rowNumber);
  const row = async (tableId: string) => ok(await A.addRow(tableId)) as string;
  const get = async (id: string) => (await db.select().from(pages).where(eq(pages.id, id)))[0];
  const links = (propId: string) => db.select().from(rowLinks).where(eq(rowLinks.propId, propId));
  return { db, A, ws, table, prop, relation, rowsOf, row, get, links, end: async () => {
    const ids = (await db.select({ id: pages.id }).from(pages).where(eq(pages.workspaceId, ws.id))).map((r) => r.id);
    await db.update(pages).set({ parentId: null }).where(eq(pages.workspaceId, ws.id));
    for (let i = 0; i < ids.length; i += 5000) await db.delete(databaseProps).where(inArray(databaseProps.databasePageId, ids.slice(i, i + 5000)));
    await db.delete(pages).where(eq(pages.workspaceId, ws.id));
    await db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('pbs.purge', 'on', true)`); // audit_log rows are kept otherwise
      await tx.delete(auditLog).where(eq(auditLog.workspaceId, ws.id));
      await tx.delete(notifications).where(eq(notifications.workspaceId, ws.id));
      await tx.delete(users).where(eq(users.workspaceId, ws.id));
      await tx.delete(workspaces).where(eq(workspaces.id, ws.id));
    });
  } };
}


type S = Awaited<ReturnType<typeof setup>>;
const T = (name: string, fn: (s: S) => Promise<void>) =>
  test(name, { skip, timeout: 200_000 }, async () => {
    const s = await setup();
    try {
      await load<typeof import("./db/tenant")>("db/tenant").withWorkspace(s.ws.id, () => fn(s));
    } finally {
      await s.end();
    }
  });
const cell = async (s: S, id: string, prop: string) => ((await s.get(id)).props as Record<string, unknown>)[prop];
const propOf = async (s: S, id: string) => (await s.db.select().from(databaseProps).where(eq(databaseProps.id, id)))[0];

/** A table with N and F = N * 2, and `count` rows holding N = 1.. */
async function withFormula(s: S, count: number) {
  const t = await s.table("ZZ F");
  const n = await s.prop(t, "N", "number");
  await s.db.execute(sql`insert into pages (workspace_id, owner_id, created_by, parent_id, position, title, row_number, props)
      select ${s.ws.id}, ${me.id}, ${me.id}, ${t}, 'd' || lpad(g::text, 6, '0'), '', g, jsonb_build_object(${n}::text, g) from generate_series(1, ${sql.raw(String(count))}) g`);
  const f = await s.prop(t, "F", "formula");
  ok(await s.A.updateProp(f, { config: { formula: { text: 'prop("N") * 2' } } as never }));
  return { t, n, f };
}

T("changing a formula column to another type keeps its results as values", async (s) => {
  const { t, f } = await withFormula(s, 3);
  ok(await s.A.changePropType(f, "number", true));
  assert.deepEqual((await s.rowsOf(t)).map((r) => [(r.props as Record<string, unknown>)[f], (r.computed as Record<string, unknown> | null)?.[f]]), [[2, undefined], [4, undefined], [6, undefined]]);
  assert.equal((await propOf(s, f)).type, "number");
  const g = await s.prop(t, "G", "formula");
  ok(await s.A.updateProp(g, { config: { formula: { text: 'if(prop("N") > 1, "big", "small")' } } as never }));
  ok(await s.A.changePropType(g, "select", true));
  const names = new Map((await propOf(s, g)).options!.map((o) => [o.id, o.name]));
  assert.deepEqual((await s.rowsOf(t)).map((r) => names.get((r.props as Record<string, string>)[g])), ["small", "big", "big"]);
});

T("a big table's formula keeps its results too", async (s) => {
  const { t, f } = await withFormula(s, 2500);
  ok(await s.A.changePropType(f, "text", true));
  await load<typeof import("./table-work")>("table-work").settleTable(t);
  const [r] = await s.db.execute<{ n: number; last: string }>(sql`select count(*) filter (where props ? ${f}::text)::int as n, max((props->>${f}::text)::int)::text as last from pages where parent_id = ${t}`);
  assert.deepEqual([r.n, r.last], [2500, "5000"]);
});

T("changing a rollup column keeps its results", async (s) => {
  const a = await s.table("ZZ A");
  const b = await s.table("ZZ B");
  const price = await s.prop(b, "Price", "number");
  const rel = await s.relation(a, b, "Items");
  const row = await s.row(a);
  const items = [await s.row(b), await s.row(b)];
  ok(await s.A.setCell(items[0], price, 5));
  ok(await s.A.setCell(items[1], price, 7));
  ok(await load<typeof import("./relation-actions")>("relation-actions").setRelationLinks(row, rel, items));
  const roll = await s.prop(a, "Total", "rollup");
  ok(await s.A.updateProp(roll, { config: { rollup: { relationPropId: rel, targetPropId: price, fn: "sum" } } as never }));
  ok(await s.A.changePropType(roll, "number", true));
  assert.equal(await cell(s, row, roll), 12);
});

T("text to person matches by e-mail, then exact unambiguous name, and the preview counts the rest", async (s) => {
  const add = async (name: string, email: string) => (await s.db.insert(users).values({ workspaceId: s.ws.id, email, name, role: "member" }).returning())[0].id;
  const asha = await add("Asha Rao", `zz-asha-${s.ws.id}@example.com`);
  const ben = await add("Ben", `zz-ben-${s.ws.id}@example.com`);
  await add("Sam", `zz-sam1-${s.ws.id}@example.com`);
  await add("Sam", `zz-sam2-${s.ws.id}@example.com`);
  const t = await s.table("ZZ P");
  const p = await s.prop(t, "Who", "text");
  const texts = [`ZZ-ASHA-${s.ws.id}@example.com`, "ben", "Sam", "Nobody", "Asha"];
  const rows: string[] = [];
  for (const v of texts) {
    rows.push(await s.row(t));
    ok(await s.A.setCell(rows.at(-1)!, p, v));
  }
  assert.equal(ok(await s.A.inspectPropImpact(p, undefined, "person")).lost, 3);
  ok(await s.A.changePropType(p, "person", true));
  assert.deepEqual(await Promise.all(rows.map((r) => cell(s, r, p))), [[asha], [ben], undefined, undefined, undefined]);
});

T("the confirm carries what the preview showed: a change in between is refused", async (s) => {
  const { t, n, f } = await withFormula(s, 2);
  const before = ok(await s.A.inspectPropImpact(n));
  const g = await s.prop(t, "G", "formula");
  ok(await s.A.updateProp(g, { config: { formula: { text: 'prop("N") + 1' } } as never }));
  for (const r of [await s.A.changePropType(n, "text", before.token), await s.A.deleteProp(n, before.token)]) {
    assert.ok(r && !r.ok && /changed while you were looking/.test(r.error), JSON.stringify(r));
  }
  assert.equal((await propOf(s, n)).type, "number");
  assert.ok(f);
  ok(await s.A.changePropType(n, "text", ok(await s.A.inspectPropImpact(n, undefined, "text")).token));
});

T("deleting an option can replace it", async (s) => {
  const t = await s.table("ZZ O");
  const tags = await s.prop(t, "Tags", "multi_select");
  const one = await s.prop(t, "One", "select");
  const opts = [{ id: "a", name: "A", color: "gray" }, { id: "b", name: "B", color: "gray" }, { id: "c", name: "C", color: "gray" }];
  for (const p of [tags, one]) ok(await s.A.updateProp(p, { options: opts as never }));
  const r1 = await s.row(t);
  const r2 = await s.row(t);
  ok(await s.A.setCell(r1, tags, ["a", "b"]));
  ok(await s.A.setCell(r2, tags, ["a"]));
  ok(await s.A.setCell(r1, one, "a"));
  ok(await s.A.setCell(r2, one, "c"));
  const drop = (await propOf(s, tags)).options!.map((o) => (o.id === "a" ? { ...o, replaceWith: "b" } : o));
  ok(await s.A.updateProp(tags, { options: drop as never }));
  assert.deepEqual([await cell(s, r1, tags), await cell(s, r2, tags)], [["b"], ["b"]]);
  assert.deepEqual((await propOf(s, tags)).options!.map((o) => [o.id, "replaceWith" in o]), [["b", false], ["c", false]]);
  ok(await s.A.updateProp(one, { options: (await propOf(s, one)).options!.map((o) => (o.id === "a" ? { ...o, replaceWith: "c" } : o)) as never }));
  assert.deepEqual([await cell(s, r1, one), await cell(s, r2, one)], ["c", "c"]);
});

T("a table takes 100 columns and 30 views; more are refused, what is there keeps working", async (s) => {
  const t = await s.table("ZZ L");
  const n = await s.prop(t, "N", "number");
  const have = (await s.db.select().from(databaseProps).where(eq(databaseProps.databasePageId, t))).length;
  await s.db.execute(sql`insert into database_props (database_page_id, name, type, position) select ${t}, 'C' || g, 'text', 'b' || lpad(g::text, 4, '0') from generate_series(1, ${sql.raw(String(99 - have))}) g`);
  const both = await Promise.all([s.A.addProp(t, { name: "x1", type: "text" }), s.A.addProp(t, { name: "x2", type: "text" })]);
  assert.equal(both.filter((r) => r?.ok).length, 1, "the hundredth goes in once");
  const full = await s.A.duplicateProp(n);
  assert.ok(full && !full.ok && /100 columns/.test(full.error), JSON.stringify(full));
  ok(await s.A.updateProp(n, { name: "Still works" }));
  const V = load<typeof import("./view-actions")>("view-actions");
  const views = async () => (await s.db.select().from(databaseViews).where(eq(databaseViews.databasePageId, t))).length;
  while ((await views()) < 30) ok(await V.createView(t, { name: `V${await views()}` }));
  const first = (await s.db.select().from(databaseViews).where(eq(databaseViews.databasePageId, t)))[0].id;
  for (const r of [await V.createView(t, { name: "one more" }), await V.duplicateView(first)]) assert.ok(r && !r.ok && /30 views/.test(r.error), JSON.stringify(r));
  ok(await V.updateView(t, first, { name: "Renamed" }));
});

T("a formula that is the title column keeps its results too", async (s) => {
  const { t, f } = await withFormula(s, 2);
  await s.db.insert(databaseProps).values({ databasePageId: t, name: "Name", type: "title", position: "a0" } as never);
  ok(await s.A.setTitleColumn(f));
  ok(await s.A.changePropType(f, "number", true));
  assert.deepEqual((await s.rowsOf(t)).map((r) => (r.props as Record<string, unknown>)[f]), [2, 4]);
});

T("Recalculate all works every formula out again, for those who can edit the table (TB-15)", async (s) => {
  const { t, f } = await withFormula(s, 3);
  const spoil = () => s.db.execute(sql`update pages set computed = jsonb_build_object(${f}::text, 0) where parent_id = ${t}`);
  const results = async () => (await s.rowsOf(t)).map((r) => (r.computed as Record<string, unknown>)[f]);
  await spoil();
  ok(await s.A.recalculateAll(t));
  assert.deepEqual(await results(), [2, 4, 6]);
  await spoil();
  const owner = me;
  [me] = await s.db.insert(users).values({ workspaceId: s.ws.id, email: `zz-out-${Date.now()}@example.com`, name: "ZZ Out", role: "guest" }).returning();
  assert.equal((await s.A.recalculateAll(t))!.ok, false);
  me = owner;
  assert.deepEqual(await results(), [0, 0, 0]);
});
