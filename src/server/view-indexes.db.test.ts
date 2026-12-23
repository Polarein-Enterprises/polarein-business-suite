/*
 * 7.2: the background indexes for large tables' fields (server/view-indexes.ts): made for the query's own expressions, used
 * by it, capped per organisation, dropped after 30 days unused. Run alone: pnpm exec tsx --env-file=.env --test src/server/view-indexes.db.test.ts
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import postgres from "postgres";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const req = createRequire(`${process.cwd()}/src/server/x.ts`);
const stub = req.resolve("server-only");
req.cache[stub] = { id: stub, filename: stub, loaded: true, exports: {} } as never;
const load = <T,>(p: string) => req(`${process.cwd()}/${p}`) as T;

test("indexes are made, used, capped and dropped", { skip: !process.env.DATABASE_URL, timeout: 600_000 }, async () => {
  const { db, schema } = load<typeof import("./db")>("src/server/db/index.ts");
  const S = load<typeof import("./views-sql")>("src/server/views-sql.ts");
  const J = load<typeof import("../../server/view-indexes")>("server/view-indexes.ts");
  const raw = postgres(process.env.DATABASE_URL!, { max: 2, onnotice: () => {} });
  const { and, eq, isNull, sql } = req("drizzle-orm") as typeof import("drizzle-orm");
  const { pages, users, workspaces, viewIndexes } = schema;
  const tag = `zz-vx-${Date.now()}`;
  const [ws] = await db.insert(workspaces).values({ name: `ZZ ${tag}` }).returning();
  const [me] = await db.insert(users).values({ workspaceId: ws.id, email: `me-${tag}@example.com`, name: "ZZ me", role: "owner" }).returning();
  const [table] = await db.insert(pages).values({ workspaceId: ws.id, kind: "database", ownerId: me.id, title: "ZZ t", position: "a0", createdBy: me.id }).returning();
  const ids = Array.from({ length: 25 }, () => crypto.randomUUID());
  const num = ids[0], date = ids[1];
  await db.insert(pages).values(Array.from({ length: 3000 }, (_, i) => ({ workspaceId: ws.id, ownerId: me.id, parentId: table.id, kind: "page" as const, title: `ZZ ${i}`, position: `a${String(i).padStart(5, "0")}`, createdBy: me.id, props: { [num]: i, [date]: i % 2 ? "2026-03-01" : "2026-03-02T23:00:00Z" } })));
  const mine = async () => [...(await raw<{ name: string }[]>`select c.relname as name from pg_index i join pg_class c on c.oid = i.indexrelid where i.indisvalid and pg_get_indexdef(c.oid) like ${`%${table.id}%`}`)].length;
  try {
    const props = [{ id: num, type: "number", options: [], config: {} }, { id: date, type: "date", options: [], config: {} }] as never;
    const ctx = { me: me.id, timeZone: "Asia/Kolkata", weekStart: "monday" as const, now: new Date() };
    const plan = S.viewPlan({ filter: { op: "and", children: [{ propId: num, op: "gt", value: 2990 }] }, sorts: [{ propId: date, dir: "asc" }] }, props, ctx)!;
    await S.noteViewFields(db, ws.id, table.id, ctx.timeZone, plan.fields);
    await S.noteViewFields(db, ws.id, table.id, ctx.timeZone, plan.fields); // twice is one row each
    assert.equal((await db.select().from(viewIndexes).where(eq(viewIndexes.databaseId, table.id))).length, 2);
    await J.viewIndexTick(raw);
    assert.equal(await mine(), 2);
    assert.deepEqual((await J.viewIndexTick(raw)).filter((s) => s.includes(table.id)), [], "nothing to do the second time");
    await raw`analyze pages`;

    // The query's own expression finds its index (the planner's own choice between them depends on the data).
    const explain = async (q: ReturnType<typeof db.select> extends never ? never : { toSQL: () => { sql: string; params: unknown[] } }) => {
      const { sql: text, params } = q.toSQL();
      return raw.begin(async (tx) => {
        await tx`set local enable_seqscan = off`;
        return JSON.stringify(await tx.unsafe(`explain ${text}`, params as never[]));
      });
    };
    const rows = db.select({ id: pages.id }).from(pages).where(and(eq(pages.parentId, table.id), isNull(pages.deletedAt), plan.where));
    assert.match(await explain(rows as never), /pbs_vx_/);
    const sorted = db.select({ id: pages.id }).from(pages).where(and(eq(pages.parentId, table.id), isNull(pages.deletedAt))).orderBy(...S.viewPlan({ filter: { op: "and", children: [] }, sorts: [{ propId: date, dir: "asc" }] }, props, ctx)!.order, sql`${pages.position} collate "C"`).limit(50);
    assert.match(await explain(sorted as never), /pbs_vx_/);

    // A number no float8 holds is still written once the column is indexed.
    await raw.unsafe(`update pages set props = jsonb_set(props, '{${num}}', '1e400') where parent_id = '${table.id}' and title = 'ZZ 1'`);

    // At most 20 per organisation, the newest used first.
    await db.insert(viewIndexes).values(ids.slice(2).map((id, i) => ({ databaseId: table.id, field: `number:${id}`, workspaceId: ws.id, timeZone: "UTC", usedAt: new Date(Date.now() - (i + 1) * 3600_000) })));
    await J.viewIndexTick(raw);
    assert.equal(await mine(), J.MAX_PER_ORG);

    // Unused for 30 days: gone, row and index.
    await db.update(viewIndexes).set({ usedAt: new Date(Date.now() - 31 * 86_400_000) }).where(eq(viewIndexes.databaseId, table.id));
    await J.viewIndexTick(raw);
    assert.equal(await mine(), 0);
    assert.equal((await db.select().from(viewIndexes).where(eq(viewIndexes.databaseId, table.id))).length, 0);
  } finally {
    await db.delete(viewIndexes).where(eq(viewIndexes.workspaceId, ws.id));
    await J.viewIndexTick(raw);
    await raw.end();
  }
});
