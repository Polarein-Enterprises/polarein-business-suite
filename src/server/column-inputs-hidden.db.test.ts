/*
 * R34-4 siblings: every server entry point that takes a column id (or a formula, filter or template naming one) from the
 * browser answers a hidden column as if it were gone. The person here has full access to the table and "Fee" is hidden
 * from members. Button actions: button-hidden.db.test.ts.
 * Workspaces "ZZ search A/B" (test-world), removed at the end. Run alone: pnpm exec tsx --env-file=.env --test src/server/column-inputs-hidden.db.test.ts
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { eq } from "drizzle-orm";
import postgres from "postgres";
import { propRemindAt } from "../lib/reminders";
import { databaseForms, databaseProps, pages, rowTemplates } from "./db/schema";
import * as schema from "./db/schema";
import { as, load, makeWorld } from "./search/test-world";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;

test("a hidden column is gone for every action that takes a column", { skip, timeout: 240_000 }, async () => {
  const w = await makeWorld();
  const { db, member } = w;
  try {
    const D = load<typeof import("./database-actions")>("database-actions");
    const T = load<typeof import("./template-actions")>("template-actions");
    const R = load<typeof import("./relation-actions")>("relation-actions");
    const F = load<typeof import("./form-actions")>("form-actions");
    const M = load<typeof import("./reminder-actions")>("reminder-actions");
    const S = load<typeof import("./subtable-actions")>("subtable-actions");
    const V = load<typeof import("./view-actions")>("view-actions");
    const C = load<typeof import("./recurrence-actions")>("recurrence-actions");

    const table = await w.mk({ title: "ZZ inputs", kind: "database" });
    const other = await w.mk({ title: "ZZ other", kind: "database" });
    await w.prop(other.id, "Name", "title");
    const target = await w.mk({ title: "ZZ target", parentId: other.id, rowNumber: 1 });
    const name = await w.prop(table.id, "Name", "title");
    const stage = await w.prop(table.id, "Stage", "text", { position: "a1" });
    const who = await w.prop(table.id, "Who", "person", { position: "a2" });
    const gone = { hiddenFrom: ["member" as const] };
    const fee = await w.prop(table.id, "Fee", "number", { position: "a3", ...gone });
    const due = await w.prop(table.id, "Due", "date", { position: "a4", ...gone });
    const owes = await w.prop(table.id, "Owes", "person", { position: "a5", ...gone });
    const link = await w.prop(table.id, "Secret link", "relation", { position: "a6", config: { relation: { databaseId: other.id, pairedPropId: null, limit: null } }, ...gone });
    const sub = await w.prop(table.id, "Secret tables", "subtable", { position: "a7", ...gone });
    const one = await w.mk({ title: "ZZ one", parentId: table.id, rowNumber: 1, props: { [stage.id]: "new", [fee.id]: 918273645, [due.id]: { start: "2027-01-01" } } });
    await db.insert(schema.rowLinks).values({ propId: link.id, fromRowId: one.id, toRowId: target.id, position: "a0", createdBy: member.id });
    await w.share(table.id, member.id, "full");
    await w.share(other.id, member.id, "full");
    const props = () => db.select().from(databaseProps).where(eq(databaseProps.databasePageId, table.id));
    const row = async (id: string) => (await db.select().from(pages).where(eq(pages.id, id)))[0];
    as(member);
    const failed: string[] = [];
    const check = async (what: string, fn: () => Promise<void>) => {
      try {
        await fn();
      } catch (e) {
        failed.push(`${what}: ${(e as Error).message.split("\n")[0]}`);
      }
    };
    /** Refused, or answered with nothing. */
    const refused = async (p: Promise<unknown>) => {
      const got = (await p.catch(() => ({ ok: false }))) as { ok?: boolean; data?: unknown };
      assert.equal(got.ok, false, JSON.stringify(got));
    };

    await check("setCell", () => refused(D.setCell(one.id, fee.id, 1)));
    await check("updateProp", () => refused(D.updateProp(fee.id, { name: "Seen" })));
    await check("duplicateProp", () => refused(D.duplicateProp(fee.id)));
    await check("changePropType", () => refused(D.changePropType(fee.id, "text", true)));
    await check("deleteProp", () => refused(D.deleteProp(fee.id, true)));
    await check("loadPropTable", () => refused(D.loadPropTable(fee.id)));
    await check("addProp formula", () => refused(D.addProp(table.id, { name: "Peek", type: "formula", config: { formula: { text: 'prop("Fee") * 1' } } as never })));

    await check("formulaPreview", async () => {
      const got = await D.formulaPreview(one.id, stage.id, 'prop("Fee") + 1');
      assert.ok(!JSON.stringify(got).includes("918273646"), JSON.stringify(got));
    });
    // Through a relation the person does see, to a column of the other table they don't.
    const cost = await w.prop(other.id, "Cost", "number", { position: "a1", ...gone });
    const plain = await w.prop(table.id, "Link", "relation", { position: "a8", config: { relation: { databaseId: other.id, pairedPropId: null, limit: null } } });
    await db.update(pages).set({ props: { [cost.id]: 564738291 } }).where(eq(pages.id, target.id));
    await db.insert(schema.rowLinks).values({ propId: plain.id, fromRowId: one.id, toRowId: target.id, position: "a0", createdBy: member.id });
    await check("formulaPreview through a relation", async () => {
      const got = await D.formulaPreview(one.id, stage.id, "{Link}.map(current.{Cost}).sum()");
      assert.ok(!JSON.stringify(got).includes("564738291"), JSON.stringify(got));
    });
    await check("rollupRows", async () => {
      const roll = await w.prop(table.id, "Total", "rollup", { position: "a9", config: { rollup: { relationPropId: plain.id, targetPropId: cost.id, fn: "sum" } } });
      await refused(D.rollupRows(one.id, roll.id));
    });
    await check("updateTitleSettings", async () => {
      await refused(D.updateTitleSettings(table.id, { template: `Fee {${fee.id}}`, settings: {} }));
      assert.ok(!(await row(one.id)).title.includes("918273645"), (await row(one.id)).title);
    });
    await check("bulkAddOptions", async () => {
      const got = await D.bulkAddOptions(table.id);
      assert.deepEqual([got.personProps.map((p) => p.id), got.dateProps], [[who.id], []]);
    });
    await check("addRowsFromPeople person", () => refused(D.addRowsFromPeople(table.id, { personPropId: owes.id, source: { kind: "people", userIds: [member.id] }, dryRun: false } as never)));
    await check("addRowsFromPeople month", () => refused(D.addRowsFromPeople(table.id, { personPropId: who.id, source: { kind: "people", userIds: [member.id] }, months: ["2027-01"], monthPropId: due.id, dryRun: false } as never)));

    const [admins] = await db.insert(rowTemplates).values({ databasePageId: table.id, name: "ZZ admin's", position: "a0", createdBy: w.owner.id, defaults: { [fee.id]: 5, [stage.id]: "t" } }).returning();
    await check("listRowTemplates", async () => assert.deepEqual((await T.listRowTemplates(table.id))[0].defaults, { [stage.id]: "t" }));
    await check("saveRowTemplate", async () => {
      const made = await T.saveRowTemplate(table.id, { name: "ZZ mine", defaults: { [fee.id]: 9, [stage.id]: "m" } });
      assert.ok(made.ok, JSON.stringify(made));
      assert.deepEqual((await db.select().from(rowTemplates).where(eq(rowTemplates.id, made.data)))[0].defaults, { [stage.id]: "m" }, "can't set a hidden default");
      const again = await T.saveRowTemplate(table.id, { id: admins.id, name: "ZZ admin's", defaults: { [stage.id]: "t2" } });
      assert.ok(again.ok, JSON.stringify(again));
      assert.deepEqual((await db.select().from(rowTemplates).where(eq(rowTemplates.id, admins.id)))[0].defaults, { [stage.id]: "t2", [fee.id]: 5 }, "the hidden default stays");
    });
    await check("setCells", async () => {
      await T.setCells(table.id, { cells: [{ rowId: one.id, propId: fee.id, value: 1 }], titles: [] });
      assert.equal((await row(one.id)).props![fee.id], 918273645);
    });

    await check("setDateReminder", () => refused(M.setDateReminder(one.id, due.id, 0)));
    await check("setRelationLinks", () => refused(R.setRelationLinks(one.id, link.id, [])));
    await check("createLinkedRow", () => refused(R.createLinkedRow(one.id, link.id, "ZZ x")));
    await check("searchRelationTargets", async () => {
      const got = await R.searchRelationTargets(other.id, "", 0, { rowId: one.id, propId: link.id });
      assert.deepEqual(got.rows.map((r) => r.id), [target.id], "what is already linked can't be read off the picker");
    });
    await check("searchLinkObjects", async () => {
      const got = await R.searchLinkObjects([], "ZZ target", 0, { rowId: one.id, propId: link.id });
      assert.ok(JSON.stringify(got).includes(target.id), JSON.stringify(got));
    });
    await check("relationShrinkImpact", async () => {
      await db.insert(schema.rowLinks).values({ propId: link.id, fromRowId: one.id, toRowId: (await w.mk({ title: "ZZ second", parentId: other.id, rowNumber: 2 })).id, position: "a1", createdBy: member.id });
      assert.equal(await R.relationShrinkImpact(link.id), 0);
    });
    await check("ensureRowTable", () => refused(S.ensureRowTable({ rowId: one.id, propId: sub.id })));

    await check("getRepeat", async () => {
      const got = await C.getRepeat(one.id);
      assert.deepEqual([got.dateProps, got.rowDate], [[], null]);
    });
    await check("setRepeat", () => refused(C.setRepeat(one.id, { rule: { freq: "daily", interval: 1 }, start: "2027-01-01", datePropId: due.id } as never)));

    await check("forms", async () => {
      const [form] = await db
        .insert(databaseForms)
        .values({ databasePageId: table.id, token: `zz-${table.id}`, name: "ZZ form", title: "ZZ form", status: "draft", enabled: false, access: "members", createdBy: w.owner.id, fields: [{ propId: name.id, required: true }, { propId: fee.id, required: false, label: "Fee asked" }] as never })
        .returning();
      const listed = await F.listDatabaseForms(table.id);
      assert.ok(listed.ok && !JSON.stringify(listed.data).includes("Fee asked"), JSON.stringify(listed));
      await refused(F.updateDatabaseForm(form.id, { title: "ZZ form", thankYou: "ok", fields: [{ propId: due.id, required: false }] } as never));
      const saved = await F.updateDatabaseForm(form.id, { title: "ZZ form", thankYou: "ok", fields: [{ propId: name.id, required: true }] } as never);
      assert.ok(saved.ok, JSON.stringify(saved));
      const [now] = await db.select().from(databaseForms).where(eq(databaseForms.id, form.id));
      assert.deepEqual((now.fields as unknown as { propId: string }[]).map((f) => f.propId), [name.id, fee.id], "a hidden column can't be put on a form, and one already there stays");
    });

    await check("previewView", async () => {
      const got = await V.previewView(table.id, { type: "table", filter: { op: "and", children: [{ propId: fee.id, op: "equals", value: "1" }] } });
      assert.ok(got.ok && got.data.total === 1 && !JSON.stringify(got.data).includes("918273645"), JSON.stringify(got));
    });

    assert.deepEqual(failed, []);
    assert.equal((await props()).some((p) => p.name === "Peek" || p.name === "Seen"), false);
  } finally {
    await w.cleanup();
  }
});

test("a reminder that may no longer be read is dropped when it falls due, and says nothing", { skip, timeout: 240_000 }, async () => {
  const w = await makeWorld();
  const { db, member, owner } = w;
  const sql = postgres(process.env.DATABASE_URL!, { max: 2 });
  try {
    const { reminderTick } = load<typeof import("../../server/reminders")>("../../server/reminders");
    const table = await w.mk({ title: "ZZ reminders", kind: "database" });
    await w.prop(table.id, "Name", "title");
    const due = await w.prop(table.id, "Due", "date", { position: "a1" });
    const later = await w.prop(table.id, "Later", "date", { position: "a2" });
    const day = "2026-12-01";
    const at = propRemindAt(day, 0, "Asia/Kolkata")!;
    await db.update(schema.workspaces).set({ settings: { "workspace.timezone": "Asia/Kolkata" } }).where(eq(schema.workspaces.id, member.workspaceId));
    const row = (title: string, extra: Partial<typeof pages.$inferInsert> = {}) => w.mk({ title, parentId: table.id, props: { [due.id]: day, [later.id]: day }, ...extra });
    const open = await row("ZZ open");
    const hidden = await row("ZZ hidden column");
    const closed = await row("ZZ closed row", { teamspaceId: null, ownerId: owner.id, accessRestricted: true });
    const remind = (page: string, source: string) => db.insert(schema.reminders).values({ workspaceId: member.workspaceId, userId: member.id, pageId: page, sourceId: source, remindAt: at, offsetMinutes: 0 });
    await remind(open.id, `prop:${later.id}`);
    await remind(hidden.id, `prop:${due.id}`);
    await remind(closed.id, `prop:${later.id}`);
    await db.update(databaseProps).set({ hiddenFrom: ["member"] }).where(eq(databaseProps.id, due.id));
    await reminderTick(sql, new Date());
    const told = await db.select().from(schema.notifications).where(eq(schema.notifications.userId, member.id));
    assert.deepEqual(told.map((n) => n.pageId), [open.id]);
    const left = await db.select().from(schema.reminders).where(eq(schema.reminders.userId, member.id));
    assert.ok(left.every((r) => r.sentAt), "dropped ones don't fire later");
  } finally {
    await sql.end();
    await w.cleanup();
  }
});
