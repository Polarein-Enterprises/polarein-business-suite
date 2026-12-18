/*
 * Formulas (TB-7) against Postgres: same-row maths, dates and text, values pulled through a relation and refreshed when
 * a linked row changes, errors confined to one cell, loops, flags and limits. Each test is rolled back.
 * Run: pnpm exec tsx --env-file=.env --test src/server/formulas.db.test.ts
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { eq } from "drizzle-orm";
import type { Prop } from "../lib/props/types";
import { databaseProps, pages, rowLinks, users } from "./db/schema";
import { compileFormula } from "./table-engine";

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
const prop = (pid: string, name: string, type: Prop["type"], config: Prop["config"] = {}): Prop => ({ id: pid, name, type, options: [], config, description: null });
const save = (tx: Tx, tableId: string, ps: Prop[]) => tx.insert(databaseProps).values(ps.map((p, i) => ({ id: p.id, databasePageId: tableId, name: p.name, type: p.type, options: p.options, config: p.config, position: `a${i}` })));

async function world(tx: Tx, me: { id: string; ws: string }) {
  const { recompute } = await import("./table-engine");
  const base = { workspaceId: me.ws, ownerId: me.id, createdBy: me.id, position: "a0" };
  const [tasks] = await tx.insert(pages).values({ ...base, title: "ZZ Tasks", kind: "database" }).returning({ id: pages.id });
  const [projects] = await tx.insert(pages).values({ ...base, title: "ZZ Projects", kind: "database", position: "a1" }).returning({ id: pages.id });
  const tp = [prop(id(), "Name", "title"), prop(id(), "Hours", "number")];
  await save(tx, tasks.id, tp);
  const rel = id();
  const pp = [prop(id(), "Name", "title"), prop(id(), "Budget", "number"), prop(id(), "Spent", "number"), prop(id(), "Due", "date"), prop(id(), "Notes", "text"), prop(rel, "Tasks", "relation", { relation: { databaseId: tasks.id, pairedPropId: null, limit: null } })];
  await save(tx, projects.id, pp);
  const [trs] = [await tx.insert(pages).values([["T1", 2], ["T2", 3], ["T3", 4]].map(([t, h], i) => ({ ...base, parentId: tasks.id, title: t as string, rowNumber: i + 1, props: { [tp[1].id]: h } }))).returning({ id: pages.id })];
  const [budget, spent, due] = [pp[1], pp[2], pp[3]];
  const [p1] = await tx.insert(pages).values({ ...base, parentId: projects.id, title: "Alpha", rowNumber: 1, props: { [budget.id]: 100, [spent.id]: 0, [due.id]: "2026-12-30" } }).returning({ id: pages.id });
  await tx.insert(rowLinks).values(trs.map((r, i) => ({ propId: rel, fromRowId: p1.id, toRowId: r.id, position: `a${i}`, createdBy: me.id })));
  const add = async (name: string, text: string) => {
    const all = (await import("./table-engine")).loadProps;
    const props = await all(tx, projects.id);
    const f = prop(id(), name, "formula");
    f.config = { formula: compileFormula(text, props, f.id) };
    assert.equal(f.config.formula!.error, null, f.config.formula!.error ?? "");
    await save(tx, projects.id, [f]);
    await recompute(tx, { id: projects.id, workspaceId: me.ws }, null, [f.id]);
    return { f, read: async () => (await tx.select({ c: pages.computed }).from(pages).where(eq(pages.id, p1.id)))[0].c?.[f.id] };
  };
  return { tasks, projects, tp, pp, trs, p1, rel, add, hours: tp[1], budget, spent, due, recompute };
}

test("TB-7: add two numbers, days left, join text, title; pulled sum refreshes when a linked row changes", { skip }, async () => {
  await inTx(async (tx, me) => {
    const w = await world(tx, me);
    assert.equal(await (await w.add("Left", "{Budget} - {Spent}")).read(), 100);
    assert.equal(await (await w.add("Days", 'dateBetween({Due}, date("2026-12-20"), "days")')).read(), 10);
    assert.equal(await (await w.add("Label", '{Name} & ": " & toText({Budget})')).read(), "Alpha: 100");
    const sum = await w.add("Hours total", "sum({Tasks}.{Hours})");
    assert.equal(await sum.read(), 9);
    const avg = await w.add("Per task", "average({Tasks}.{Hours})");
    assert.equal(await avg.read(), 3);
    const t0 = Date.now();
    await tx.update(pages).set({ props: { [w.hours.id]: 10 } }).where(eq(pages.id, w.trs[0].id));
    await w.recompute(tx, { id: w.tasks.id, workspaceId: me.ws }, [w.trs[0].id], [w.hours.id]);
    assert.equal(await sum.read(), 17);
    assert.ok(Date.now() - t0 < 2000);
  });
});

test("TB-7: an error stays in its own cell; today() is flagged; loops and limits are refused with names", { skip }, async () => {
  await inTx(async (tx, me) => {
    const w = await world(tx, me);
    const bad = await w.add("Ratio", "{Budget} / {Spent}");
    assert.deepEqual(await bad.read(), { error: "Divided by zero" });
    assert.equal(await (await w.add("Fine", "{Budget} + 1")).read(), 101);
    const { loadProps } = await import("./table-engine");
    const props = await loadProps(tx, w.projects.id);
    assert.equal(compileFormula('if({Due} < today(), "Late", "On time")', props, id()).volatile, true);
    assert.equal(compileFormula("{Budget} * 2", props, id()).volatile, false);
    // a loop between two formulas names both fields
    const a = prop(id(), "Alpha", "formula"), b = prop(id(), "Beta", "formula");
    const withA = [...props, a];
    a.config = { formula: compileFormula("{Budget}", withA, a.id) };
    await save(tx, w.projects.id, [a]);
    const withB = [...(await loadProps(tx, w.projects.id)), b];
    b.config = { formula: compileFormula("{Alpha} + 1", withB, b.id) };
    await save(tx, w.projects.id, [b]);
    const again = await loadProps(tx, w.projects.id);
    const loop = compileFormula("{Beta} + 1", again, a.id);
    assert.match(loop.error ?? "", /\{Alpha\} reads itself through \{Beta\}: Alpha > Beta > Alpha\./);
    // 2,000 characters; Hindi names; the six spec errors
    assert.match(compileFormula("1 + ".repeat(1000) + "1", again, id()).error ?? "", /2000/);
    const hi = [...again, prop(id(), "बजट", "number")];
    assert.equal(compileFormula("{बजट} * 2", hi, id()).error, null);
  });
});
