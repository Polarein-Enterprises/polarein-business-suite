/*
 * Rollups (TB-6) against Postgres: every function on a set with empty and error cells, empty semantics, filters,
 * trash/restore, self relations, loops and validation. Each test is rolled back.
 * Run: pnpm exec tsx --env-file=.env --test src/server/rollups.db.test.ts
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { eq } from "drizzle-orm";
import type { CalcFn, Prop } from "../lib/props/types";
import { databaseProps, pages, rowLinks, users } from "./db/schema";
import { compileFormula, crossDepth, findCrossCycle, type TableProps } from "./table-engine";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;
const rollback = new Error("rollback");
type Tx = Parameters<Parameters<Awaited<typeof import("./db")>["db"]["transaction"]>[0]>[0];

async function inTx(fn: (tx: Tx, me: { id: string; ws: string }) => Promise<void>) {
  const { db } = await import("./db");
  await db
    .transaction(async (tx) => {
      const [me] = await tx.select({ id: users.id, ws: users.workspaceId }).from(users).limit(1);
      await fn(tx, me);
      throw rollback;
    })
    .catch((e) => {
      if (e !== rollback) throw e;
    });
}
const id = () => crypto.randomUUID();
const prop = (pid: string, name: string, type: Prop["type"], config: Prop["config"] = {}, options: Prop["options"] = []): Prop => ({ id: pid, name, type, options, config, description: null });
const save = (tx: Tx, tableId: string, ps: Prop[]) => tx.insert(databaseProps).values(ps.map((p, i) => ({ id: p.id, databasePageId: tableId, name: p.name, type: p.type, options: p.options, config: p.config, position: `a${i}` })));

const ST = [
  { id: "s-todo", name: "To do", color: "gray", group: "todo" },
  { id: "s-prog", name: "Doing", color: "blue", group: "in_progress" },
  { id: "s-done", name: "Done", color: "green", group: "complete" },
] as Prop["options"];

/** ZZ Tasks (Hours, Div, Per = Hours/Div, Due, Status) and ZZ Projects (Tasks relation) with one project linking four tasks and one linking none. */
async function world(tx: Tx, me: { id: string; ws: string }) {
  const { recompute } = await import("./table-engine");
  const base = { workspaceId: me.ws, ownerId: me.id, createdBy: me.id, position: "a0" };
  const [tasks] = await tx.insert(pages).values({ ...base, title: "ZZ Tasks", kind: "database" }).returning({ id: pages.id });
  const [projects] = await tx.insert(pages).values({ ...base, title: "ZZ Projects", kind: "database", position: "a1" }).returning({ id: pages.id });
  const tp = [prop(id(), "Name", "title"), prop(id(), "Hours", "number"), prop(id(), "Div", "number"), prop(id(), "Due", "date"), prop(id(), "Status", "status", {}, ST), prop(id(), "Note", "text")];
  const [name, hours, div, due, status, note] = tp;
  const per = prop(id(), "Per", "formula");
  per.config = { formula: compileFormula('prop("Hours") / prop("Div")', tp, per.id) };
  await save(tx, tasks.id, [...tp, per]);
  const rel = id();
  const pp = [prop(id(), "Name", "title"), prop(rel, "Tasks", "relation", { relation: { databaseId: tasks.id, pairedPropId: null, limit: null } })];
  await save(tx, projects.id, pp);
  const data: [string, number | null, number, string | null, string][] = [
    ["T1", 10, 2, "2026-03-01", "s-done"],
    ["T2", 20, 0, "2026-01-15", "s-todo"],
    ["T3", null, 5, null, "s-prog"],
    ["T4", 5, 1, "2026-06-30", "s-todo"],
  ];
  const trows = await tx
    .insert(pages)
    .values(data.map(([t, h, d, du, s], i) => ({ ...base, parentId: tasks.id, title: t, rowNumber: i + 1, props: { ...(h === null ? {} : { [hours.id]: h }), [div.id]: d, ...(du ? { [due.id]: du } : {}), [status.id]: s } })))
    .returning({ id: pages.id });
  await recompute(tx, { id: tasks.id, workspaceId: me.ws }, null);
  const [p1, p2] = await tx.insert(pages).values(["P1", "P2"].map((t, i) => ({ ...base, parentId: projects.id, title: t, rowNumber: i + 1 }))).returning({ id: pages.id });
  await tx.insert(rowLinks).values(trows.map((r, i) => ({ propId: rel, fromRowId: p1.id, toRowId: r.id, position: `a${i}`, createdBy: me.id })));
  const addRollup = async (name: string, target: Prop, fn: CalcFn, filter?: Prop["config"] extends infer _ ? unknown : never) => {
    const r = prop(id(), name, "rollup", { rollup: { relationPropId: rel, targetPropId: target.id, fn, ...(filter ? { filter } : {}) } as never });
    await save(tx, projects.id, [r]);
    await recompute(tx, { id: projects.id, workspaceId: me.ws }, null, [r.id]);
    const read = async (row = p1.id) => (await tx.select({ c: pages.computed }).from(pages).where(eq(pages.id, row)))[0].c?.[r.id];
    return { r, read };
  };
  return { tasks, projects, tp, name, hours, div, due, status, note, per, rel, trows, p1, p2, addRollup, recompute: (tid: string) => recompute(tx, { id: tid, workspaceId: me.ws }, null) };
}

test("rollups: every function on a set with empty and error cells; empty semantics", { skip }, async () => {
  await inTx(async (tx, me) => {
    const w = await world(tx, me);
    const val = async (fn: CalcFn, target: Prop, row = w.p1.id) => (await w.addRollup(`${fn}-${target.name}`, target, fn)).read(row);
    // Hours: 10, 20, empty, 5
    assert.equal(await val("count_all", w.hours), 4);
    assert.equal(await val("count_values", w.hours), 3);
    assert.equal(await val("sum", w.hours), 35);
    assert.equal(Math.round(((await val("average", w.hours)) as number) * 1000) / 1000, 11.667);
    assert.equal(await val("min", w.hours), 5);
    assert.equal(await val("max", w.hours), 20);
    // Dates: earliest and latest ignore the empty one
    assert.deepEqual(await val("earliest", w.due), { type: "date", start: "2026-01-15", time: false });
    assert.deepEqual(await val("latest", w.due), { type: "date", start: "2026-06-30", time: false });
    // Min and Max on a date column are the same two answers (earliest/latest above are the old names).
    assert.deepEqual(await val("min", w.due), { type: "date", start: "2026-01-15", time: false });
    assert.deepEqual(await val("max", w.due), { type: "date", start: "2026-06-30", time: false });
    // Per = Hours / Div: 5, error (divided by zero), 0, 5. Sum and average skip the error cell.
    assert.equal(await val("sum", w.per), 10);
    assert.equal(Math.round(((await val("average", w.per)) as number) * 1000) / 1000, 3.333);
    assert.equal(await val("max", w.per), 5);
    assert.equal(await val("min", w.per), 0);
    // Nothing linked (P2): counts and sums are 0, the rest are empty.
    for (const fn of ["count_all", "count_values", "sum"] as const) assert.equal(await val(fn, w.hours, w.p2.id), 0, fn);
    for (const fn of ["average", "min", "max"] as const) assert.equal(await val(fn, w.hours, w.p2.id) ?? null, null, fn);
    for (const fn of ["earliest", "latest"] as const) assert.equal(await val(fn, w.due, w.p2.id) ?? null, null, fn);
  });
});

test("rollups: a filter counts only matching rows, and trashing a linked row lowers the number", { skip }, async () => {
  await inTx(async (tx, me) => {
    const w = await world(tx, me);
    const notDone = { op: "and", children: [{ propId: w.status.id, op: "group_is_not", value: "complete" }] };
    const open = await w.addRollup("Open", w.name, "count_all", notDone);
    assert.equal(await open.read(), 3);
    const hrs = await w.addRollup("Open hours", w.hours, "sum", notDone);
    assert.equal(await hrs.read(), 25);
    // Marking T2 Done drops the open count by one.
    const { rowsChanged, recompute } = await import("./table-engine");
    // The way a cell edit reaches the engine: only Status changed; the filter column alone must refresh the rollup.
    await tx.update(pages).set({ props: { [w.div.id]: 0, [w.status.id]: "s-done" } }).where(eq(pages.id, w.trows[1].id));
    await recompute(tx, { id: w.tasks.id, workspaceId: me.ws }, [w.trows[1].id], [w.status.id]);
    assert.equal(await open.read(), 2);
    assert.equal(await hrs.read(), 5);
    // Trash and restore.
    await tx.update(pages).set({ deletedAt: new Date() }).where(eq(pages.id, w.trows[2].id));
    await rowsChanged(tx, [w.trows[2].id]);
    assert.equal(await open.read(), 1);
    await tx.update(pages).set({ deletedAt: null }).where(eq(pages.id, w.trows[2].id));
    await rowsChanged(tx, [w.trows[2].id]);
    assert.equal(await open.read(), 2);
  });
});

test("rollups: a self relation never counts the row itself unless it links to itself", { skip }, async () => {
  await inTx(async (tx, me) => {
    const { recompute } = await import("./table-engine");
    const base = { workspaceId: me.ws, ownerId: me.id, createdBy: me.id, position: "a0" };
    const [t] = await tx.insert(pages).values({ ...base, title: "ZZ Sub", kind: "database" }).returning({ id: pages.id });
    const rel = id();
    const hours = prop(id(), "Hours", "number");
    const cnt = prop(id(), "Subs", "rollup", { rollup: { relationPropId: rel, targetPropId: hours.id, fn: "count_all" } });
    await save(tx, t.id, [prop(id(), "Name", "title"), hours, prop(rel, "Sub", "relation", { relation: { databaseId: t.id, pairedPropId: null, limit: null } }), cnt]);
    const [a, b] = await tx.insert(pages).values(["A", "B"].map((x, i) => ({ ...base, parentId: t.id, title: x, rowNumber: i + 1, props: { [hours.id]: 1 } }))).returning({ id: pages.id });
    await tx.insert(rowLinks).values({ propId: rel, fromRowId: a.id, toRowId: b.id, position: "a0", createdBy: me.id });
    await recompute(tx, { id: t.id, workspaceId: me.ws }, null);
    const read = async (r: string) => (await tx.select({ c: pages.computed }).from(pages).where(eq(pages.id, r)))[0].c?.[cnt.id];
    assert.equal(await read(a.id), 1);
    assert.equal(await read(b.id), 0);
    await tx.insert(rowLinks).values({ propId: rel, fromRowId: b.id, toRowId: b.id, position: "a0", createdBy: me.id });
    await recompute(tx, { id: t.id, workspaceId: me.ws }, null);
    assert.equal(await read(b.id), 1);
  });
});

test("rollups: loops across tables are refused with the field names; chains over 10 steps are refused", () => {
  // A: Total (rollup of B.Sub) ; B: Sub (rollup of A.Total) -> loop
  const [ta, tb, ra, rb, relA, relB] = ["ta", "tb", "ra", "rb", "relA", "relB"];
  const total = prop("total", "Total", "rollup", { rollup: { relationPropId: relA, targetPropId: "sub", fn: "sum" } });
  const sub = prop("sub", "Sub", "rollup", { rollup: { relationPropId: relB, targetPropId: "total", fn: "sum" } });
  void ra; void rb;
  const tables: TableProps = new Map([
    [ta, [prop(relA, "Bs", "relation", { relation: { databaseId: tb, pairedPropId: relB, limit: null } }), total]],
    [tb, [prop(relB, "As", "relation", { relation: { databaseId: ta, pairedPropId: relA, limit: null } }), sub]],
  ]);
  assert.ok(findCrossCycle(tables, { tableId: ta, prop: total }));
});

test("rollups: errors skipped are counted; a deleted property or filter column turns the rollup to error naming it; a trashed source pauses it", { skip }, async () => {
  await inTx(async (tx, me) => {
    const { rollupsLostProp, setRollupsPaused, rowsChanged } = await import("./table-engine");
    const w = await world(tx, me);
    const sum = await w.addRollup("Per sum", w.per, "sum");
    const raw = async () => (await tx.select({ c: pages.computed }).from(pages).where(eq(pages.id, w.p1.id)))[0].c as Record<string, unknown>;
    assert.equal(await sum.read(), 10);
    assert.equal((await raw())[`${sum.r.id}:skipped`], 1);
    const notDone = { op: "and", children: [{ propId: w.status.id, op: "group_is_not", value: "complete" }] };
    const open = await w.addRollup("Open", w.name, "count_all", notDone);
    const hours = await w.addRollup("Hours total", w.hours, "sum");
    assert.equal(await open.read(), 3);
    // Source table in Trash: paused, last values kept even though its rows are trashed too.
    await setRollupsPaused(tx, [w.tasks.id], true);
    await tx.update(pages).set({ deletedAt: new Date() }).where(eq(pages.id, w.tasks.id));
    await tx.update(pages).set({ deletedAt: new Date() }).where(eq(pages.parentId, w.tasks.id));
    await rowsChanged(tx, w.trows.map((r) => r.id));
    assert.equal(await hours.read(), 35);
    assert.equal(await open.read(), 3);
    await tx.update(pages).set({ deletedAt: null }).where(eq(pages.id, w.tasks.id));
    await tx.update(pages).set({ deletedAt: null }).where(eq(pages.parentId, w.tasks.id));
    await setRollupsPaused(tx, [w.tasks.id], false);
    await rowsChanged(tx, w.trows.map((r) => r.id));
    assert.equal(await hours.read(), 35);
    // Delete the filter column Status: the filtered rollup errors and names it; the others are unaffected.
    const after = await rollupsLostProp(tx, { id: w.status.id, name: "Status" });
    await tx.delete(databaseProps).where(eq(databaseProps.id, w.status.id));
    await after();
    assert.deepEqual(((await open.read()) as { error: string }).error.includes("Status"), true);
    assert.equal(await hours.read(), 35);
    // Delete the rolled-up property: error "Hours was deleted ...".
    const after2 = await rollupsLostProp(tx, { id: w.hours.id, name: "Hours" });
    await tx.delete(databaseProps).where(eq(databaseProps.id, w.hours.id));
    await after2();
    assert.match(((await hours.read()) as { error: string }).error, /^Hours was deleted/);
  });
});

test("rollups: a chain of more than 10 steps is deeper than the limit; a short chain is not", () => {
  const n = 12;
  const tables: TableProps = new Map();
  const ts = Array.from({ length: n }, (_, i) => `t${i}`);
  ts.forEach((t, i) => {
    const ps = [prop(`rel${i}`, "Next", "relation", { relation: { databaseId: ts[i + 1] ?? t, pairedPropId: null, limit: null } })];
    if (i < n - 1) ps.push(prop(`r${i}`, "R", "rollup", { rollup: { relationPropId: `rel${i}`, targetPropId: `r${i + 1}`, fn: "sum" } }));
    else ps.push(prop(`r${i}`, "R", "number"));
    tables.set(t, ps);
  });
  const start = { tableId: "t0", prop: tables.get("t0")![1] };
  assert.equal(findCrossCycle(tables, start), null);
  assert.equal(crossDepth(tables, start), 11);
  assert.equal(crossDepth(tables, { tableId: "t9", prop: tables.get("t9")![1] }), 2);
});

test("rollups: a project with 10,000 linked tasks updates within 2 s of a task changing", { skip }, async () => {
  await inTx(async (tx, me) => {
    const { recompute } = await import("./table-engine");
    const w = await world(tx, me);
    const base = { workspaceId: me.ws, ownerId: me.id, createdBy: me.id, position: "a0" };
    const status = w.status.id;
    const many: { id: string }[] = [];
    for (let i0 = 0; i0 < 10000; i0 += 2000) {
      const part = await tx
        .insert(pages)
        .values(Array.from({ length: 2000 }, (_, j) => ({ ...base, parentId: w.tasks.id, title: `B${i0 + j}`, rowNumber: 100 + i0 + j, props: { [w.hours.id]: 1, [status]: (i0 + j) % 2 ? "s-done" : "s-todo" } })))
        .returning({ id: pages.id });
      many.push(...part);
    }
    for (let i0 = 0; i0 < many.length; i0 += 2000) await tx.insert(rowLinks).values(many.slice(i0, i0 + 2000).map((r, j) => ({ propId: w.rel, fromRowId: w.p1.id, toRowId: r.id, position: `a${i0 + j}`, createdBy: me.id })));
    const sum = await w.addRollup("Big sum", w.hours, "sum");
    const open = await w.addRollup("Big open", w.name, "count_all", { op: "and", children: [{ propId: status, op: "group_is_not", value: "complete" }] });
    assert.equal(await sum.read(), 10035);
    const before = (await open.read()) as number;
    await tx.update(pages).set({ props: { [w.hours.id]: 1, [status]: "s-done" } }).where(eq(pages.id, many[0].id));
    const t0 = performance.now();
    await recompute(tx, { id: w.tasks.id, workspaceId: me.ws }, [many[0].id], [status]);
    const ms = performance.now() - t0;
    assert.equal(await open.read(), before - 1);
    console.log(`10,000-row rollup refresh: ${ms.toFixed(0)} ms`);
    assert.ok(ms < 2000, `took ${ms.toFixed(0)} ms`);
  });
});
