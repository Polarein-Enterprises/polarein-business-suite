/*
 * Table engine against Postgres (skipped without DATABASE_URL; run with pnpm tsx --env-file=.env --test ...).
 * Every test runs in a transaction that is rolled back.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { eq, inArray } from "drizzle-orm";
import type { Prop, Row } from "../lib/props/types";
import { pageShares, pages, databaseProps, rowLinks, users } from "./db/schema";
import { compileFormula, rollupValue, withOnRead, type EngineCtx } from "./table-engine";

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

const prop = (id: string, name: string, type: Prop["type"], config: Prop["config"] = {}): Prop => ({ id, name, type, options: [], config, description: null });
const meta = { createdAt: "2026-12-01T00:00:00Z", createdBy: "u1", editedAt: null, editedBy: null, number: 1 };

test("pure: a show_original rollup shows rows the viewer can't open as Restricted row", () => {
  const target = [prop("t", "Name", "title"), prop("g", "Gross", "number")];
  const roll = (fn: "show_original" | "show_unique" | "sum") => prop("r", "R", "rollup", { rollup: { relationPropId: "rel", targetPropId: "g", fn } });
  const ctx: EngineCtx = { people: new Map(), now: new Date() };
  const linked: Row[] = [{ id: "a", title: "A", props: { g: 10 }, computed: {}, meta }];
  assert.deepEqual(rollupValue(roll("show_original"), linked, target, ctx, 2), [10, "Restricted row", "Restricted row"]);
  assert.deepEqual(rollupValue(roll("show_unique"), linked, target, ctx, 2), [10, "Restricted row"]);
  assert.equal(rollupValue(roll("sum"), linked, target, ctx, 2), 10);
});

test("against the database: rowWritten numbers and recomputes a row created outside database-actions (#16)", { skip }, async () => {
  const { rowWritten } = await import("./table-engine");
  await inTx(async (tx, me) => {
    const base = { workspaceId: me.ws, ownerId: me.id, createdBy: me.id, position: "a0" };
    const [tbl] = await tx.insert(pages).values({ ...base, title: "ZZ fix rowWritten", kind: "database" }).returning({ id: pages.id });
    const props = [prop(crypto.randomUUID(), "Name", "title"), prop(crypto.randomUUID(), "N", "number")];
    const f = { ...prop(crypto.randomUUID(), "Double", "formula"), config: { formula: compileFormula('prop("N") * 2', props, "x") } };
    await tx.insert(databaseProps).values([...props, f].map((p, i) => ({ id: p.id, databasePageId: tbl.id, name: p.name, type: p.type, options: [], config: p.config, position: `a${i}` })));
    const [row] = await tx.insert(pages).values({ ...base, parentId: tbl.id, title: "r", props: { [props[1].id]: 21 } }).returning({ id: pages.id });
    await rowWritten(tx, row.id);
    const [after] = await tx.select({ n: pages.rowNumber, c: pages.computed }).from(pages).where(eq(pages.id, row.id));
    assert.equal(after.n, 1);
    assert.deepEqual(after.c, { [f.id]: 42 });
  });
});

test("against the database: salary values never reach a host-table viewer through a rollup or formula (C1)", { skip }, async () => {
  const { recompute, narrowerAccess } = await import("./table-engine");
  await inTx(async (tx, me) => {
    const base = { workspaceId: me.ws, ownerId: me.id, createdBy: me.id, position: "a0" };
    // Salary: restricted (stops inheriting), shared only with its creator. Host: a plain table in the same home.
    const [sal] = await tx.insert(pages).values({ ...base, title: "ZZ fix Salary", kind: "database", accessRestricted: true }).returning({ id: pages.id });
    await tx.insert(pageShares).values({ pageId: sal.id, userId: me.id, level: "full", createdBy: me.id });
    const [host] = await tx.insert(pages).values({ ...base, title: "ZZ fix Host", kind: "database", position: "a1" }).returning({ id: pages.id });
    const salProps = [prop(crypto.randomUUID(), "Name", "title"), prop(crypto.randomUUID(), "Gross", "number")];
    const relId = crypto.randomUUID();
    const rel = prop(relId, "Salary", "relation", { relation: { databaseId: sal.id, pairedPropId: null, limit: null } });
    const hostTitle = prop(crypto.randomUUID(), "Name", "title");
    const sum = prop(crypto.randomUUID(), "Total gross", "rollup", { rollup: { relationPropId: relId, targetPropId: salProps[1].id, fn: "sum" } });
    const list = prop(crypto.randomUUID(), "Grosses", "rollup", { rollup: { relationPropId: relId, targetPropId: salProps[1].id, fn: "show_original" } });
    const formula = { ...prop(crypto.randomUUID(), "Via formula", "formula"), config: { formula: compileFormula('prop("Salary").map(current.prop("Gross")).sum()', [hostTitle, { ...rel, related: salProps } as Prop], "x") } };
    assert.equal(formula.config.formula.error, null);
    // Reads "Total gross" in the same table: it must be held back too.
    const doubled = { ...prop(crypto.randomUUID(), "Doubled", "formula"), config: { formula: compileFormula('prop("Total gross") * 2', [hostTitle, rel, sum], "y") } };
    const hostProps = [hostTitle, rel, sum, list, formula, doubled];
    await tx.insert(databaseProps).values([
      ...salProps.map((p, i) => ({ id: p.id, databasePageId: sal.id, name: p.name, type: p.type, options: [], config: p.config, position: `a${i}` })),
      ...hostProps.map((p, i) => ({ id: p.id, databasePageId: host.id, name: p.name, type: p.type, options: [], config: p.config, position: `a${i}` })),
    ]);
    const salRows = await tx
      .insert(pages)
      .values([123_456, 654_321].map((g, i) => ({ ...base, parentId: sal.id, title: `Emp ${i}`, props: { [salProps[1].id]: g }, rowNumber: i + 1 })))
      .returning({ id: pages.id });
    const [h] = await tx.insert(pages).values({ ...base, parentId: host.id, title: "Team", rowNumber: 1 }).returning({ id: pages.id });
    await tx.insert(rowLinks).values(salRows.map((r, i) => ({ propId: relId, fromRowId: h.id, toRowId: r.id, position: `a${i}`, createdBy: me.id })));

    assert.equal(await narrowerAccess(tx, host.id, sal.id), true);
    assert.equal(await narrowerAccess(tx, host.id, host.id), false);

    // Stored: nothing read from salary rows lands in pages.computed, where every host viewer could read it.
    await recompute(tx, { id: host.id, workspaceId: me.ws }, null);
    const [stored] = await tx.select({ c: pages.computed }).from(pages).where(eq(pages.id, h.id));
    assert.deepEqual(stored.c ?? {}, {});
    assert.ok(!JSON.stringify(stored.c ?? {}).includes("123456"));

    // On read: a viewer without salary access sees no salary values; one with it sees them.
    const recs = await tx.select({ id: pages.id, title: pages.title, props: pages.props, computed: pages.computed }).from(pages).where(inArray(pages.id, [h.id]));
    const rows: Row[] = recs.map((r) => ({ id: r.id, title: r.title, props: r.props ?? {}, computed: r.computed ?? {}, meta }));
    const ctx: EngineCtx = { people: new Map(), now: new Date() };
    const [blind] = await withOnRead(tx, host.id, rows, hostProps, ctx, async () => new Set());
    assert.equal(blind.computed[sum.id], 0);
    assert.deepEqual(blind.computed[list.id], ["Restricted row", "Restricted row"]);
    assert.equal(blind.computed[formula.id], 0);
    assert.equal(blind.computed[doubled.id], 0);
    assert.ok(!JSON.stringify(blind.computed).match(/123456|654321|777777/));
    const [seen] = await withOnRead(tx, host.id, rows, hostProps, ctx, async (t) => new Set(t.map((x) => x.id)));
    assert.equal(seen.computed[sum.id], 777_777);
    assert.equal(seen.computed[formula.id], 777_777);
    assert.equal(seen.computed[doubled.id], 1_555_554);
  });
});

test("against the database: trashing and restoring a linked row updates the rollup that reads it (H3)", { skip }, async () => {
  const { recompute, rowsChanged } = await import("./table-engine");
  await inTx(async (tx, me) => {
    const base = { workspaceId: me.ws, ownerId: me.id, createdBy: me.id, position: "a0" };
    const [src] = await tx.insert(pages).values({ ...base, title: "ZZ fix H3 source", kind: "database" }).returning({ id: pages.id });
    const [dst] = await tx.insert(pages).values({ ...base, title: "ZZ fix H3 rollups", kind: "database", position: "a1" }).returning({ id: pages.id });
    const amount = prop(crypto.randomUUID(), "Amount", "number");
    const relId = crypto.randomUUID();
    const total = prop(crypto.randomUUID(), "Total", "rollup", { rollup: { relationPropId: relId, targetPropId: amount.id, fn: "sum" } });
    await tx.insert(databaseProps).values([
      { id: amount.id, databasePageId: src.id, name: amount.name, type: amount.type, options: [], config: {}, position: "a0" },
      { id: relId, databasePageId: dst.id, name: "Source", type: "relation", options: [], config: { relation: { databaseId: src.id, pairedPropId: null, limit: null } }, position: "a0" },
      { id: total.id, databasePageId: dst.id, name: total.name, type: total.type, options: [], config: total.config, position: "a1" },
    ]);
    const srcRows = await tx.insert(pages).values([3, 4].map((n, i) => ({ ...base, parentId: src.id, title: `S${i}`, props: { [amount.id]: n }, rowNumber: i + 1 }))).returning({ id: pages.id });
    const [d] = await tx.insert(pages).values({ ...base, parentId: dst.id, title: "D", rowNumber: 1 }).returning({ id: pages.id });
    await tx.insert(rowLinks).values(srcRows.map((r, i) => ({ propId: relId, fromRowId: d.id, toRowId: r.id, position: `a${i}`, createdBy: me.id })));
    await recompute(tx, { id: dst.id, workspaceId: me.ws }, null);
    const read = async () => (await tx.select({ c: pages.computed }).from(pages).where(eq(pages.id, d.id)))[0].c?.[total.id];
    assert.equal(await read(), 7);
    await tx.update(pages).set({ deletedAt: new Date() }).where(eq(pages.id, srcRows[0].id));
    await rowsChanged(tx, [srcRows[0].id]);
    assert.equal(await read(), 4);
    await tx.update(pages).set({ deletedAt: null }).where(eq(pages.id, srcRows[0].id));
    await rowsChanged(tx, [srcRows[0].id]);
    assert.equal(await read(), 7);
  });
});

test("against the database: a change fans out to 500 rows' rollups in 500 ms or less (§3.5)", { skip }, async () => {
  const { recompute } = await import("./table-engine");
  await inTx(async (tx, me) => {
    const base = { workspaceId: me.ws, ownerId: me.id, createdBy: me.id, position: "a0" };
    const [src] = await tx.insert(pages).values({ ...base, title: "ZZ fix fan-out source", kind: "database" }).returning({ id: pages.id });
    const [dst] = await tx.insert(pages).values({ ...base, title: "ZZ fix fan-out rollups", kind: "database", position: "a1" }).returning({ id: pages.id });
    const amount = prop(crypto.randomUUID(), "Amount", "number");
    const relId = crypto.randomUUID();
    const dstProps = [
      prop(crypto.randomUUID(), "Name", "title"),
      prop(relId, "Source", "relation", { relation: { databaseId: src.id, pairedPropId: null, limit: null } }),
      prop(crypto.randomUUID(), "Total", "rollup", { rollup: { relationPropId: relId, targetPropId: amount.id, fn: "sum" } }),
    ];
    await tx.insert(databaseProps).values([
      { id: crypto.randomUUID(), databasePageId: src.id, name: "Name", type: "title", options: [], config: {}, position: "a0" },
      { id: amount.id, databasePageId: src.id, name: amount.name, type: amount.type, options: [], config: {}, position: "a1" },
      ...dstProps.map((p, i) => ({ id: p.id, databasePageId: dst.id, name: p.name, type: p.type, options: [], config: p.config, position: `a${i}` })),
    ]);
    const [s] = await tx.insert(pages).values({ ...base, parentId: src.id, title: "S", props: { [amount.id]: 5 }, rowNumber: 1 }).returning({ id: pages.id });
    const many = await tx
      .insert(pages)
      .values(Array.from({ length: 500 }, (_, i) => ({ ...base, parentId: dst.id, title: `D${i}`, rowNumber: i + 1 })))
      .returning({ id: pages.id });
    await tx.insert(rowLinks).values(many.map((r) => ({ propId: relId, fromRowId: r.id, toRowId: s.id, position: "a0", createdBy: me.id })));
    await tx.update(pages).set({ props: { [amount.id]: 7 } }).where(eq(pages.id, s.id));

    const t0 = performance.now();
    const out = await recompute(tx, { id: src.id, workspaceId: me.ws }, [s.id], [amount.id]);
    const ms = performance.now() - t0;
    assert.equal(out.filter((r) => r.computed[dstProps[2].id] === 7).length, 500);
    assert.ok(ms <= 500, `fan-out took ${ms.toFixed(0)} ms`);
  });
});
