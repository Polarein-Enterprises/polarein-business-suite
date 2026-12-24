/*
 * The database's filter and sort (views-sql.ts) against apply.ts, for every column type it takes, over odd values: the same
 * rows in the same order, or the database path stands aside. Run alone: pnpm exec tsx --env-file=.env --test src/server/views-sql.db.test.ts
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, test } from "node:test";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const req = createRequire(`${process.cwd()}/src/server/x.ts`);
const stub = req.resolve("server-only");
req.cache[stub] = { id: stub, filename: stub, loaded: true, exports: {} } as never;
const load = <T,>(p: string) => req(`${process.cwd()}/${p}`) as T;

test("the database filters and sorts as apply.ts does", { skip: !process.env.DATABASE_URL, timeout: 900_000 }, async () => {
  const { db, schema } = load<typeof import("./db")>("src/server/db/index.ts");
  const S = load<typeof import("./views-sql")>("src/server/views-sql.ts");
  const V = load<typeof import("./views")>("src/server/views.ts");
  const A = load<typeof import("../lib/views/apply")>("src/lib/views/apply.ts");
  const { and, eq, isNull, sql } = req("drizzle-orm") as typeof import("drizzle-orm");
  const { pages, users, workspaces, databaseProps } = schema;
  const tag = `zz-vsql-${Date.now()}`;
  const [ws] = await db.insert(workspaces).values({ name: `ZZ ${tag}` }).returning();
  const [me] = await db.insert(users).values({ workspaceId: ws.id, email: `me-${tag}@example.com`, name: "ZZ me", role: "owner" }).returning();
  const [table] = await db.insert(pages).values({ workspaceId: ws.id, kind: "database", ownerId: me.id, title: "ZZ t", position: "a0", createdBy: me.id }).returning();

  const options = [{ id: "o1", name: "Zebra", color: "gray", group: "todo" }, { id: "o2", name: "éclair", color: "gray", group: "done" }, { id: "O3", name: "apple", color: "gray", group: "todo" }] as never;
  const types = ["number", "duration", "select", "status", "checkbox", "date", "created_time", "edited_time"] as const;
  const props = await db.insert(databaseProps).values(types.map((type, i) => ({ databasePageId: table.id, name: `ZZ ${type}`, type, position: `a${i}`, options: type === "select" || type === "status" ? options : [], config: {} }))).returning();
  const id = Object.fromEntries(props.map((p) => [p.type, p.id])) as Record<(typeof types)[number], string>;

  // Every odd value a cell could hold, whatever its column: empty, null, wrong types, numbers as text, accents, cases,
  // times near midnight in several offsets, dates with and without a time.
  const numbers = [undefined, null, "", "10", " 10 ", 0, -0, 10, 10, 10.5, -3, 1e21, 0.1 + 0.2, 0.3, "abc", true, [], {}, { error: "x" }, 100, 101];
  const picks = [undefined, null, "", "o1", "o2", "O3", "o3", "gone", "é", 5, ["o1"], { error: "x" }, "o1", "o2"];
  const checks = [undefined, null, true, false, "true", 1, "", { error: "x" }, true, false];
  const dates = [
    undefined, null, "", "2026-03-01", "2026-03-01", "2026-02-30", "2026-03-01T23:30:00Z", "2026-03-01T23:30:00.000+05:30", "2026-03-02T00:10:00+0530", "2026-03-01T18:31:00Z", "2026-03-01T18:29:59.999Z",
    "2026-03-01T23:30", "2026-03-01 23:30", "2026-03-01T12:00:00-11:00", "2025-12-31", "2027-01-01", "tomorrow", "20260301", 20260301, { start: "2026-03-02" }, { start: "2026-03-01T20:00:00Z", end: "2026-03-05" },
    { start: null }, { error: "x", start: "2026-03-01" }, { end: "2026-03-01" }, "2026-03-01junk", " 2026-03-01",
  ];
  let seed = 5;
  const rand = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2147483648), Math.floor((seed / 2147483648) * n));
  const pick = <T,>(l: readonly T[]) => l[rand(l.length)];
  const cell: Record<string, readonly unknown[]> = { number: numbers, duration: numbers, select: picks, status: picks, checkbox: checks, date: dates };
  const rows = Array.from({ length: 260 }, (_, i) => ({
    workspaceId: ws.id, ownerId: me.id, parentId: table.id, kind: "page" as const, title: `ZZ r${i}`, position: `a${String(rand(100000)).padStart(6, "0")}${i}`, createdBy: me.id,
    createdAt: new Date(Date.UTC(2026, 1, 28, 0, 0) + rand(5 * 24 * 60) * 60_000), lastEditedAt: rand(4) ? new Date(Date.UTC(2026, 2, 1, 18, 25) + rand(12) * 60_000 + rand(1000)) : null,
    props: Object.fromEntries(Object.entries(cell).flatMap(([type, values]) => { const v = pick(values); return v === undefined ? [] : [[id[type as "number"], v]]; })),
  }));
  await db.insert(pages).values(rows).catch((e) => { throw new Error(String(e.cause?.message ?? e).slice(0, 300)); });

  const values: Record<string, unknown[]> = {
    number: [undefined, null, "", "10", 10, 0, "abc", " 10 ", 100, "1e21", 0.3],
    select: [undefined, null, "", "o1", "O3", "o3", "gone", 5, "éclair"],
    date: [undefined, null, "", "2026-03-01", "2026-03-02", "2026-03-01T09:00:00Z", "junk", { relative: "today" }, { relative: "past_days", n: 400 }, { relative: "this_week" }, { relative: "days_ago", n: 1 }, { relative: "days_from_now", n: 1 }, { relative: "days_ago" }, 5],
    checkbox: [undefined, true, "x"],
  };
  // Lists for "any of", "none of", "all of": filled, empty, with a deleted option, "me", wrong items, no list at all.
  const lists: unknown[] = [undefined, null, "", [], ["o1"], ["o1", "O3"], ["gone"], ["o2", "gone", "é"], ["o1", "o1"], [{ token: "me" }], ["o1", { token: "me" }], ["o1", 5], [null], [""], [["o1"]], "o1", { token: "me" }, 5];
  const many = (op: string) => ["any_of", "none_of", "all_of"].includes(op);
  const ops: Record<string, string[]> = {
    number: ["eq", "neq", "gt", "lt", "gte", "lte", "empty", "not_empty", "contains", "checked", "unchecked", "none_of"],
    select: ["is", "is_not", "any_of", "none_of", "all_of", "group_is", "group_is_not", "empty", "not_empty", "contains", "checked", "unchecked"],
    date: ["any_of", "is", "before", "after", "on_or_before", "on_or_after", "between", "relative", "empty", "not_empty", "gt", "checked", "unchecked"],
    checkbox: ["checked", "unchecked", "empty", "not_empty", "is", "any_of"],
  };
  const family = (t: string) => (t === "duration" ? "number" : t === "status" ? "select" : t.endsWith("_time") ? "date" : t);
  const condition = () => {
    const p = pick(props);
    const f = family(p.type);
    const op = pick(ops[f]);
    const value = op === "between" ? [pick(values.date), pick(values.date)] : op.startsWith("group") ? pick(["todo", "done", "nope", null]) : many(op) ? pick(lists) : pick(values[f]);
    return { propId: rand(30) ? p.id : "gone", op, value } as never;
  };
  const group = (depth: number): never => ({ op: pick(["and", "or"]), children: Array.from({ length: rand(3) + (depth ? 0 : 1) }, () => (depth < 2 && !rand(5) ? group(depth + 1) : condition())) }) as never;

  // Every single condition and every single sort, then mixes of them.
  const specs: { filter: never; sorts: { propId: string; dir: "asc" | "desc" }[] }[] = [];
  const none = { op: "and", children: [] } as never;
  for (const p of props) {
    const f = family(p.type);
    for (const op of ops[f]) for (const value of op === "between" ? values.date.map((v) => [v, "2026-03-02"]) : op.startsWith("group") ? ["todo", "done", "nope", null] : many(op) ? lists : values[f]) specs.push({ filter: { op: "and", children: [{ propId: p.id, op, value }] } as never, sorts: [] });
    for (const dir of ["asc", "desc"] as const) specs.push({ filter: none, sorts: [{ propId: p.id, dir }] });
  }
  for (let i = 0; i < 700; i++) specs.push({ filter: group(0), sorts: Array.from({ length: rand(4) }, () => ({ propId: pick(props).id, dir: pick(["asc", "desc"] as const) })) });

  const stored = await V.loadRows(table.id);
  let compared = 0;
  // Odd dates stand aside: compare those columns over the rows whose dates both read the same.
  for (const timeZone of ["Asia/Kolkata", "UTC", "America/Los_Angeles", "Pacific/Kiritimati", "Australia/Lord_Howe"]) {
    const ctx = { me: me.id, timeZone, weekStart: "monday" as const, now: new Date("2026-03-02T01:00:00Z") };
    for (const spec of specs) {
      const plan = S.viewPlan(spec, props as never, ctx);
      assert.ok(plan, `a plan for ${JSON.stringify(spec)}`);
      const want = A.applyView(stored, props as never, { filter: spec.filter, sorts: spec.sorts, calcs: {}, group: null, subGroup: null, search: "" } as never, ctx as never).groups[0].rows.map((r) => r.id);
      const got = await db.select({ id: pages.id }).from(pages).where(and(eq(pages.parentId, table.id), isNull(pages.deletedAt), plan.where)).orderBy(...plan.order, sql`${pages.position} collate "C"`);
      assert.deepEqual(got.map((r) => r.id), want, `${timeZone} ${JSON.stringify(spec)}`);
      compared++;
    }
  }
  assert.ok(compared > 4000, `${compared}`);

  // Through runView: the database path (first rows and counts) against the in-memory one (which `ordered` asks for).
  const spec = load<typeof import("../lib/views/spec")>("src/lib/views/spec.ts");
  for (let i = 0; i < 40; i++) {
    const s = { ...spec.defaultSpec(), ...specs[specs.length - 1 - i], loadLimit: 10 as const };
    const fast = await V.runView(me, table.id, s as never);
    const slow = await V.runView(me, table.id, s as never, { ordered: () => {} });
    const shape = (d: typeof fast) => ({ total: d.total, all: d.all, groups: d.groups.map((g) => ({ key: g.key, count: g.count, rows: g.rows.map((r) => ({ ...r, coverUrl: null, coverPosition: 50 })) })) });
    assert.deepEqual(shape(fast), shape(slow), JSON.stringify(s));
  }

  // A time written with an offset that isn't plain ISO, or no real moment, keeps the view in memory.
  for (const [value, odd] of [["2026-03-01T23:30:00Z", false], ["2026-03-01", false], ["2026-02-30", false], ["2026-03-01 23:30+05:30", true], ["2026-13-01T10:00:00Z", true], ["2026-03-01T25:00:00Z", true], ["2026-03-01junk+0100", true]] as const) {
    const [r] = await db.execute<{ odd: boolean }>(sql`select pbs_odd_date(${value}) as odd`);
    assert.equal(r.odd, odd, value);
  }
  // Text, lists and computed columns stay in memory.
  for (const type of ["title", "text", "url", "multi_select", "person", "relation", "formula", "rollup", "currency", "rating", "unique_id"] as const) {
    const p = { id: props[0].id, type, options: [], config: {} };
    assert.equal(S.viewPlan({ filter: none, sorts: [{ propId: p.id, dir: "asc" }] }, [p] as never, { me: me.id, timeZone: "UTC", weekStart: "monday", now: new Date() }), null, type);
  }
});
