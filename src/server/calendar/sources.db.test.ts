/*
 * 7.4 T5/T6 against Postgres: table sources (Full access needed, duplicate CONFLICT, name hidden from non-members, a row share shows only
 * that row, deleted field marks broken with one alert, trash and restore) and saved-view sources (filter respected, someone else's
 * personal view refused, deleted view marks broken). Run alone: pnpm exec tsx --env-file=.env --test src/server/calendar/sources.db.test.ts
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fixture } from "./_fixture";

const skip = !process.env.DATABASE_URL;
after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const RANGE = { from: "2026-12-01T00:00:00+05:30", to: "2027-01-01T00:00:00+05:30" };
const code = (e: unknown) => (e as { code?: string }).code;

test("table sources: access, duplicates, hidden names, row share, broken and repaired", { skip, timeout: 120_000 }, async () => {
  const f = await fixture();
  try {
    const { eq, and } = await import("drizzle-orm");
    const src = await import("./sources");
    const rows = await import("./rows");
    const { pages, databaseProps, notifications } = f.schema;
    await f.row("Alpha", { [f.due.id]: "2026-12-05" });
    await f.row("Beta", { [f.due.id]: "2026-12-08" });
    await f.row("Gamma", {}); // no date
    const secret = await f.row("Private row", { [f.due.id]: "2026-12-09" });

    // Full access only: an editor and a viewer are refused, an outsider can't even see the table.
    await assert.rejects(src.createCalendarSource(f.editor, { kind: "table", tableId: f.table.id, dateFieldId: f.due.id }), (e) => code(e) === "FORBIDDEN");
    await assert.rejects(src.createCalendarSource(f.outsider, { kind: "table", tableId: f.table.id, dateFieldId: f.due.id }), (e) => code(e) === "NOT_FOUND");
    await assert.rejects(src.createCalendarSource(f.lead, { kind: "table", tableId: f.table.id, dateFieldId: f.kind.id }), (e) => code(e) === "VALIDATION");
    const { id } = await src.createCalendarSource(f.lead, { kind: "table", tableId: f.table.id, dateFieldId: f.due.id });
    // Same table + field + view again: CONFLICT. A different field is fine.
    await assert.rejects(src.createCalendarSource(f.lead, { kind: "table", tableId: f.table.id, dateFieldId: f.due.id }), (e) => code(e) === "CONFLICT");
    const second = await src.createCalendarSource(f.lead, { kind: "table", tableId: f.table.id, dateFieldId: f.start.id });
    await src.deleteCalendarSource(f.lead, second.id);

    // The label defaults to "Table · Field".
    assert.deepEqual((await src.listCalendarSources(f.lead)).map((s) => s.name), ["ZZ Tasks · Due"]);
    // Lead and editor see the items; the viewer sees them but cannot edit; the editor can.
    const lead = await rows.tableItemsInRange(f.lead, RANGE);
    assert.deepEqual(lead.items.map((i) => i.title).sort(), ["Alpha", "Beta", "Private row"]);
    assert.equal(lead.sources[0].withoutDate, 1);
    assert.ok(lead.items.every((i) => i.editable && i.kind === "table" && i.ref?.type === "row" && i.allDay));
    assert.ok(lead.items.every((i) => i.sourceLine === "ZZ Tasks" && i.done === null && Array.isArray(i.people)));
    const viewer = await rows.tableItemsInRange(f.viewer, RANGE);
    assert.equal(viewer.items.length, 3);
    assert.ok(viewer.items.every((i) => !i.editable));
    assert.ok((await rows.tableItemsInRange(f.editor, RANGE)).items.every((i) => i.editable));

    // A non-member sees neither the source name nor any item. Guests are refused at the wrapper (calendarAction), not here.
    assert.deepEqual(await src.listCalendarSources(f.outsider), []);
    assert.deepEqual(await rows.tableItemsInRange(f.outsider, RANGE), { items: [], sources: [] });

    // A row share alone shows exactly that row, and still no source name.
    await f.db.insert(f.schema.pageShares).values({ pageId: secret.id, userId: f.outsider.id, level: "view", createdBy: f.lead.id });
    const shared = await rows.tableItemsInRange(f.outsider, RANGE);
    assert.deepEqual(shared.items.map((i) => i.title), ["Private row"]);
    assert.equal(shared.items[0].sourceLine, ""); // the table's name stays hidden
    assert.equal(shared.sources[0].name, null);
    assert.deepEqual(await src.listCalendarSources(f.outsider), []);

    // Hide for me changes only my own list.
    await src.setSourceHidden(f.viewer, id, true);
    assert.equal((await rows.tableItemsInRange(f.viewer, RANGE)).items.length, 0);
    assert.equal((await rows.tableItemsInRange(f.lead, RANGE)).items.length, 3);
    await src.setSourceHidden(f.viewer, id, false);

    // The no-date count for the dialog.
    assert.deepEqual(await src.countRowsWithoutDate(f.lead, { tableId: f.table.id, dateFieldId: f.due.id }), { total: 4, withoutDate: 1 });
    assert.ok((await src.listDateTables(f.lead)).some((t) => t.tableId === f.table.id && t.fields.length >= 2));
    assert.deepEqual(await src.listDateTables(f.editor), []); // Full access only

    // Trash: the source breaks with a reason (one alert to its creator), restore clears it.
    await f.db.update(pages).set({ deletedAt: new Date() }).where(eq(pages.id, f.table.id));
    const trashed = await rows.tableItemsInRange(f.lead, RANGE);
    assert.deepEqual(trashed.items, []);
    assert.equal(trashed.sources[0].state, "broken");
    assert.match(trashed.sources[0].reason ?? "", /Trash/);
    await rows.tableItemsInRange(f.lead, RANGE); // a second read must not alert again
    const alerts = () => f.db.select().from(notifications).where(and(eq(notifications.userId, f.lead.id), eq(notifications.sourceId, `calendar-source:${id}`)));
    assert.equal((await alerts()).length, 1);
    await f.db.update(pages).set({ deletedAt: null }).where(eq(pages.id, f.table.id));
    assert.equal((await rows.tableItemsInRange(f.lead, RANGE)).sources[0].state, "ok");
    assert.equal((await alerts()).length, 0);

    // Deleting the date field: broken with a reason, the page doesn't crash, a retarget repairs it.
    await f.db.delete(databaseProps).where(eq(databaseProps.id, f.due.id));
    const broken = await rows.tableItemsInRange(f.lead, RANGE);
    assert.equal(broken.sources[0].state, "broken");
    assert.match(broken.sources[0].reason ?? "", /deleted/);
    assert.equal((await alerts()).length, 1);
    await src.updateCalendarSource(f.lead, id, { dateFieldId: f.start.id });
    assert.equal((await rows.tableItemsInRange(f.lead, RANGE)).sources[0].state, "ok");
    // The field-impact warning names the sources that use a column.
    assert.deepEqual(await src.listCalendarSyncsForField(f.start.id), ["ZZ Tasks · Start"]);
  } finally {
    await f.cleanup();
  }
});

test("saved-view sources: filter respected on every read, personal views of others refused, deleted view breaks", { skip, timeout: 120_000 }, async () => {
  const f = await fixture();
  try {
    const { eq } = await import("drizzle-orm");
    const src = await import("./sources");
    const rows = await import("./rows");
    const { pages, databaseViews } = f.schema;
    await f.row("Keep one", { [f.due.id]: "2026-12-05", [f.kind.id]: "work" });
    const other = await f.row("Other", { [f.due.id]: "2026-12-06", [f.kind.id]: "home" });
    const mk = (name: string, ownerId: string | null) =>
      f.db.insert(databaseViews).values({ databasePageId: f.table.id, name, ownerId, position: "a1", createdBy: f.lead.id, spec: { type: "table", filter: { op: "and", children: [{ propId: f.kind.id, op: "is", value: "work" }] }, sorts: [{ propId: f.kind.id, dir: "desc" }] } }).returning().then((r) => r[0]);
    const shared = await mk("Work", null);
    const mine = await mk("Mine", f.editor.id);
    // Someone else's personal view is refused.
    await assert.rejects(src.createCalendarSource(f.lead, { kind: "view", tableId: f.table.id, viewId: mine.id, dateFieldId: f.due.id }), (e) => code(e) === "NOT_FOUND");
    await assert.rejects(src.createCalendarSource(f.lead, { kind: "view", tableId: f.table.id, dateFieldId: f.due.id }), (e) => code(e) === "VALIDATION");
    const { id } = await src.createCalendarSource(f.lead, { kind: "view", tableId: f.table.id, viewId: shared.id, dateFieldId: f.due.id });
    assert.deepEqual((await rows.tableItemsInRange(f.viewer, RANGE)).items.map((i) => i.title), ["Keep one"]);
    // Change the data so the filter lets "Other" through: the calendar follows at the next read.
    await f.db.update(pages).set({ props: { [f.due.id]: "2026-12-06", [f.kind.id]: "work" } }).where(eq(pages.id, other.id));
    assert.deepEqual((await rows.tableItemsInRange(f.viewer, RANGE)).items.map((i) => i.title).sort(), ["Keep one", "Other"]);
    // Delete the view: broken with the reason; "use the whole table" repairs it.
    await f.db.delete(databaseViews).where(eq(databaseViews.id, shared.id));
    const broken = await rows.tableItemsInRange(f.lead, RANGE);
    assert.equal(broken.sources[0].state, "broken");
    assert.match(broken.sources[0].reason ?? "", /saved view was deleted/);
    await src.updateCalendarSource(f.lead, id, { useWholeTable: true });
    const whole = await rows.tableItemsInRange(f.lead, RANGE);
    assert.equal(whole.sources[0].state, "ok");
    assert.equal(whole.items.length, 2);
  } finally {
    await f.cleanup();
  }
});

test("undatedRowsForMe: my undated rows changed since, through my own access", { skip, timeout: 60_000 }, async () => {
  const f = await fixture();
  try {
    const src = await import("./sources");
    const rows = await import("./rows");
    const [who] = await f.db.insert(f.schema.databaseProps).values({ databasePageId: f.table.id, name: "Owner", type: "person", options: [], config: {}, position: "a5" } as never).returning();
    await src.createCalendarSource(f.lead, { kind: "table", tableId: f.table.id, dateFieldId: f.due.id });
    await f.row("Mine, no date", { [who.id]: [f.editor.id] });
    await f.row("Not mine", { [who.id]: [f.lead.id] });
    await f.row("Mine, dated", { [who.id]: [f.editor.id], [f.due.id]: "2026-12-05" });
    const since = new Date(Date.now() - 7 * 864e5);
    assert.deepEqual((await rows.undatedRowsForMe(f.editor, since)).map((i) => i.title), ["Mine, no date"]);
    assert.deepEqual(await rows.undatedRowsForMe(f.editor, new Date(Date.now() + 864e5)), []);
    assert.deepEqual(await rows.undatedRowsForMe(f.outsider, since), []);
    const withPeople = (await rows.tableItemsInRange(f.lead, RANGE)).items.find((i) => i.title === "Mine, dated");
    assert.deepEqual(withPeople?.people, [f.editor.id]);
  } finally {
    await f.cleanup();
  }
});
