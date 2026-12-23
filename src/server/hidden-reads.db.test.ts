/*
 * 7.6 AC-25 (R39-3): a hidden column can't be read through a column that reads it (progress, SLA, status history, and
 * what reads those), a row title, a change of type or a copy. Workspaces "ZZ search A/B" (test-world), removed at the end.
 * Run alone: pnpm exec tsx --env-file=.env --test src/server/hidden-reads.db.test.ts
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { and, eq } from "drizzle-orm";
import { compile, formulaConfig } from "../lib/formula";
import { defaultSpec, readViewSpec } from "../lib/views/spec";
import { databaseProps, pages, rowLinks } from "./db/schema";
import { as, load, makeWorld } from "./search/test-world";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;

test("a hidden column stays hidden through everything that reads it", { skip, timeout: 240_000 }, async (t) => {
  const w = await makeWorld();
  const { db, owner, member } = w;
  try {
    const H = load<typeof import("./hidden-props")>("hidden-props");
    const D = load<typeof import("./databases")>("databases");
    const A = load<typeof import("./database-actions")>("database-actions");
    const F = load<typeof import("./hidden-field-actions")>("hidden-field-actions");
    const E = load<typeof import("./table-engine")>("table-engine");
    const hidden = () => H.hiddenForAudience("member", w.A.id);
    const formula = async (tableId: string, name: string, text: string) =>
      w.prop(tableId, name, "formula", { config: { formula: formulaConfig(compile(text, await D.getProps(tableId))) } });
    const table = async (title: string) => {
      const x = await w.mk({ title, kind: "database" });
      const name = await w.prop(x.id, "Name", "title");
      await w.share(x.id, member.id, "full");
      return { ...x, name };
    };

    await t.test("progress, SLA and status history, and what reads them", async () => {
      const o = await table("ZZ source");
      const gone = { hiddenFrom: ["member" as const] };
      const salary = await w.prop(o.id, "Salary", "number", gone);
      const due = await w.prop(o.id, "Due", "date", gone);
      const stage = await w.prop(o.id, "Stage", "status", gone);
      const p = await w.prop(o.id, "P", "progress", { config: { progress: { display: "bar", source: salary.id } } });
      const sla = await w.prop(o.id, "SLA", "sla", { config: { sla: { from: due.id, targetMinutes: 60, riskPct: 80 } } });
      const history = await w.prop(o.id, "History", "status_history", { config: { statusHistory: { statusPropId: stage.id } } });
      const f = await formula(o.id, "F", 'prop("P") + 0');
      const other = await table("ZZ reader");
      const rel = await w.prop(other.id, "Rel", "relation", { config: { relation: { databaseId: o.id, pairedPropId: null, limit: null } } });
      const via = await w.prop(other.id, "Via", "rollup", { config: { rollup: { relationPropId: rel.id, targetPropId: p.id, fn: "sum", targetType: "progress" } } });
      const a = await w.mk({ title: "a", parentId: o.id, props: { [salary.id]: 918273645 } });
      const r = await w.mk({ title: "r", parentId: other.id });
      await db.insert(rowLinks).values({ propId: rel.id, fromRowId: r.id, toRowId: a.id, position: "a0", createdBy: owner.id });
      for (const x of [o, other]) await E.recompute(db, { id: x.id, workspaceId: w.A.id }, null);
      const got = await hidden();
      assert.deepEqual([p, sla, history, f, via].filter((c) => !got.has(c.id)).map((c) => c.name), []);
      as(member);
      const V = load<typeof import("./views")>("views");
      for (const x of [o, other]) {
        const view = await V.runView(member as never, x.id, readViewSpec(defaultSpec(), await D.getProps(x.id)), {});
        assert.doesNotMatch(JSON.stringify(view.groups[0].rows), /918273645/);
      }
    });

    await t.test("a row's title can't be made from a column hidden from some, directly or through others", async () => {
      const o = await table("ZZ titled");
      const pay = await w.prop(o.id, "Pay", "number");
      const f = await formula(o.id, "Double", 'prop("Pay") * 2');
      const bonus = await w.prop(o.id, "Bonus", "number", { hiddenFrom: ["member"] });
      as(owner);
      const template = (id: string) => A.updateTitleSettings(o.id, { template: `{${id}}`, settings: {} });
      assert.equal((await template(bonus.id)).ok, false, "a hidden column in a template");
      assert.equal((await template(f.id)).ok, true);
      assert.equal((await F.setFieldVisibility(pay.id, ["member"])).ok, false, "hiding what the title reads through a formula");
      assert.deepEqual((await db.select().from(databaseProps).where(eq(databaseProps.id, pay.id)))[0].hiddenFrom ?? [], []);
      const edit = await A.updateProp(f.id, { config: { formula: { text: 'prop("Bonus") * 2' } } as never });
      assert.equal(edit!.ok, false, "making the formula in the title read a hidden column");
      assert.equal((await F.setFieldVisibility(bonus.id, ["member", "guest"])).ok, true, "another column can still be hidden");
    });

    await t.test("a change of type or a copy keeps it hidden", async () => {
      const o = await table("ZZ kept");
      const pay = await w.prop(o.id, "Pay", "number", { hiddenFrom: ["member"] });
      const f = await formula(o.id, "Double", 'prop("Pay") * 2');
      await w.mk({ title: "a", parentId: o.id, props: { [pay.id]: 21 } });
      await E.recompute(db, { id: o.id, workspaceId: w.A.id }, null);
      as(owner);
      const changed = await A.changePropType(f.id, "number", true);
      assert.ok(!changed || changed.ok, JSON.stringify(changed));
      assert.ok((await hidden()).has(f.id), "the converted formula");
      const copy = await A.duplicateProp(pay.id);
      assert.ok(copy.ok);
      const [made] = await db.select().from(databaseProps).where(and(eq(databaseProps.id, copy.data as string), eq(databaseProps.databasePageId, o.id)));
      assert.deepEqual(made.hiddenFrom, ["member"]);
    });

    await t.test("a table made from a saved template keeps the column hidden", async () => {
      const o = await table("ZZ template source");
      const pay = await w.prop(o.id, "Pay", "number", { position: "a1", hiddenFrom: ["member"] });
      await w.mk({ title: "a", parentId: o.id, position: "a1", props: { [pay.id]: 918273645 } });
      as(owner);
      const saved = await A.saveDbTemplate(o.id, { name: `ZZ tpl ${o.id.slice(0, 8)}`, includeRows: true });
      assert.ok(saved.ok, JSON.stringify(saved));
      as(member);
      const made = await A.createDatabase({ template: saved.data as string });
      assert.ok(made.ok, JSON.stringify(made));
      const got = await D.getDatabase(member as never, { ...(await db.select().from(pages).where(eq(pages.id, made.data as string)))[0] } as never);
      assert.doesNotMatch(JSON.stringify([got.props, got.rows]), /918273645|"Pay"/);
      assert.ok((await (as(owner), A.deleteDbTemplate(saved.data as string)))!.ok);
    });

    await t.test("a version that holds a column hidden from someone is not theirs to open, even after it is deleted", async () => {
      const V = load<typeof import("./table-version-actions")>("table-version-actions");
      const o = await table("ZZ versions");
      const pay = await w.prop(o.id, "Pay", "number", { position: "a1", hiddenFrom: ["member"] });
      await w.mk({ title: "a", parentId: o.id, position: "a1", props: { [pay.id]: 5 } });
      as(owner);
      assert.ok((await A.deleteProp(pay.id, true))!.ok);
      as(member);
      const list = await V.listTableVersions(o.id);
      assert.ok(list.ok);
      assert.doesNotMatch(JSON.stringify(list.data), /Pay/);
      assert.equal((await V.previewTableVersion(list.data[0].id)).ok, false);
      assert.equal((await V.restoreTableVersion(list.data[0].id)).ok, false);
      assert.equal((await V.restoreDeletedField(list.data[0].id)).ok, false);
    });

    const rollupOver = async () => {
      const o = await table("ZZ far");
      const sal = await w.prop(o.id, "Salary", "number", { position: "a1", hiddenFrom: ["member"] });
      const r = await table("ZZ near");
      const rel = await w.prop(r.id, "Rel", "relation", { position: "a1", config: { relation: { databaseId: o.id, pairedPropId: null, limit: null } } });
      const via = await w.prop(r.id, "Via", "rollup", { position: "a2", config: { rollup: { relationPropId: rel.id, targetPropId: sal.id, fn: "sum", targetType: "number" } } });
      const a = await w.mk({ title: "a", parentId: o.id, position: "a1", props: { [sal.id]: 918273645 } });
      const row = await w.mk({ title: "r", parentId: r.id, position: "a1" });
      await db.insert(rowLinks).values({ propId: rel.id, fromRowId: row.id, toRowId: a.id, position: "a0", createdBy: owner.id });
      await E.recompute(db, { id: r.id, workspaceId: w.A.id }, null);
      return { o, r, sal, via };
    };

    await t.test("R40-1: a copy where the rollup becomes a plain number keeps it hidden", async () => {
      const { copyPageTree } = load<typeof import("./duplicate")>("duplicate");
      const { r } = await rollupOver();
      const [root] = await db.select().from(pages).where(eq(pages.id, r.id));
      const copy = await db.transaction((tx) => copyPageTree(tx, owner.id, root, { viewer: owner as never }));
      const made = (await db.select().from(databaseProps).where(eq(databaseProps.databasePageId, copy))).find((c) => c.name === "Via")!;
      assert.equal(made.type, "number");
      assert.ok((await hidden()).has(made.id));
    });

    await t.test("a rollup stays hidden when the hidden column it reads is deleted", async () => {
      const { sal, via } = await rollupOver();
      as(owner);
      assert.ok((await A.deleteProp(sal.id, true))!.ok);
      assert.ok((await hidden()).has(via.id));
    });

    await t.test("and when the table holding that column is purged", async () => {
      const { o, via } = await rollupOver();
      await db.transaction(async (tx) => {
        await H.keepHiddenUnder(tx, w.A.id, o.id);
        await tx.delete(pages).where(eq(pages.id, o.id));
      });
      assert.ok((await hidden()).has(via.id));
    });

    await t.test("R40-2: a restore can't bring back a title made from a column hidden since", async () => {
      const V = load<typeof import("./table-version-actions")>("table-version-actions");
      const q = await table("ZZ titled again");
      const pay = await w.prop(q.id, "Pay", "number", { position: "a1" });
      const x = await w.mk({ title: "x", parentId: q.id, position: "a1", props: { [pay.id]: 918273645 } });
      as(owner);
      assert.ok((await A.updateTitleSettings(q.id, { template: `{${pay.id}}`, settings: {} }))!.ok);
      const ver = await V.saveTableVersion(q.id, "v");
      assert.ok(ver.ok);
      assert.ok((await A.updateTitleSettings(q.id, { template: null, settings: {} }))!.ok);
      await db.update(pages).set({ title: "x" }).where(eq(pages.id, x.id));
      assert.ok((await F.setFieldVisibility(pay.id, ["member"])).ok);
      assert.equal((await V.restoreTableVersion((ver.data as { id?: string }).id ?? (ver.data as never))).ok, false);
      assert.equal((await db.select().from(pages).where(eq(pages.id, x.id)))[0].title, "x");
    });

    await t.test("a hidden column can't become the title column", async () => {
      const q = await table("ZZ swap");
      const pay = await w.prop(q.id, "Pay", "number", { position: "a1", hiddenFrom: ["member"] });
      await w.mk({ title: "x", parentId: q.id, position: "a1", props: { [pay.id]: 918273645 } });
      as(owner);
      assert.equal((await A.setTitleColumn(pay.id))!.ok, false);
    });
  } finally {
    await w.cleanup();
  }
});
