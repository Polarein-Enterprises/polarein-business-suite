/*
 * 7.4 T7 against Postgres: moving a table row's date from the calendar. View-only is FORBIDDEN, a date-only field refuses a time, the length
 * is kept, two movers get CONFLICT, a deleted row is NOT_FOUND, the history names the person, two-field sources are atomic, and the Task tab
 * needs Edit. Run alone: pnpm exec tsx --env-file=.env --test src/server/calendar/move-row.db.test.ts
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fixture } from "./_fixture";

const skip = !process.env.DATABASE_URL;
after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const code = (e: unknown) => (e as { code?: string }).code;
const prev = (start: string, end: string | null, allDay: boolean) => ({ start, end, allDay });

test("moveRowDate: access, shapes, length, conflicts, atomic two-field writes, history", { skip, timeout: 120_000 }, async () => {
  const f = await fixture();
  try {
    const { eq } = await import("drizzle-orm");
    const src = await import("./sources");
    const mv = await import("./move-row");
    const { pages } = f.schema;
    const read = async (id: string) => (await f.db.select().from(pages).where(eq(pages.id, id)))[0];

    const { id: dueSrc } = await src.createCalendarSource(f.lead, { kind: "table", tableId: f.table.id, dateFieldId: f.due.id });
    const task = await f.row("Task A", { [f.due.id]: "2026-12-05" });

    // View-only: FORBIDDEN, nothing changes. Not a member: NOT_FOUND.
    const drop = { start: "2026-12-08", end: null, allDay: true, previous: prev("2026-12-05", null, true) };
    await assert.rejects(mv.moveRowDate(f.viewer, { sourceId: dueSrc, rowId: task.id }, drop), (e) => code(e) === "FORBIDDEN");
    await assert.rejects(mv.moveRowDate(f.outsider, { sourceId: dueSrc, rowId: task.id }, drop), (e) => code(e) === "NOT_FOUND");
    assert.equal(((await read(task.id)).props as Record<string, unknown>)[f.due.id], "2026-12-05");

    // Date-only field: a timed drop is refused with no change; an all-day drop moves it, and the history names the editor.
    await assert.rejects(mv.moveRowDate(f.editor, { sourceId: dueSrc, rowId: task.id }, { ...drop, start: "2026-12-08T10:00:00+05:30", allDay: false }), (e) => code(e) === "VALIDATION" && /dates only/.test((e as Error).message));
    assert.equal(((await read(task.id)).props as Record<string, unknown>)[f.due.id], "2026-12-05");
    const out = await mv.moveRowDate(f.editor, { sourceId: dueSrc, rowId: task.id }, drop);
    assert.deepEqual(out, { start: "2026-12-08", end: undefined, allDay: true });
    const after1 = await read(task.id);
    assert.equal((after1.props as Record<string, unknown>)[f.due.id], "2026-12-08");
    assert.equal(after1.lastEditedBy, f.editor.id);

    // Stale `previous`: the second mover gets CONFLICT naming who moved it, and the row keeps the first move.
    await assert.rejects(mv.moveRowDate(f.lead, { sourceId: dueSrc, rowId: task.id }, { ...drop, start: "2026-12-12" }), (e) => code(e) === "CONFLICT" && /editor moved this to 8 Dec/.test((e as Error).message));
    assert.equal(((await read(task.id)).props as Record<string, unknown>)[f.due.id], "2026-12-08");
    // Undo is an ordinary move back.
    await mv.moveRowDate(f.editor, { sourceId: dueSrc, rowId: task.id }, { start: "2026-12-05", end: null, allDay: true, previous: prev("2026-12-08", null, true) });
    assert.equal(((await read(task.id)).props as Record<string, unknown>)[f.due.id], "2026-12-05");

    // A formula date is never moved.
    // Timed field with an end field: start and end move together (length kept), both written in one transaction.
    const { id: twoSrc } = await src.createCalendarSource(f.lead, { kind: "table", tableId: f.table.id, dateFieldId: f.start.id, endDateFieldId: f.due.id });
    const span = await f.row("Span", { [f.start.id]: "2026-12-10T10:00", [f.due.id]: "2026-12-10" });
    const timed = await mv.moveRowDate(f.editor, { sourceId: twoSrc, rowId: span.id }, { start: "2026-12-11T15:00:00+05:30", end: null, allDay: false, previous: prev("2026-12-10T10:00:00+05:30", null, false) });
    assert.equal(timed.start, "2026-12-11T15:00:00+05:30");
    const moved = (await read(span.id)).props as Record<string, unknown>;
    assert.equal(moved[f.start.id], "2026-12-11T15:00");
    assert.equal(moved[f.due.id], "2026-12-11"); // end field is date-only here, shifted by the same day count
    // All-day drop keeps the time of day.
    await mv.moveRowDate(f.editor, { sourceId: twoSrc, rowId: span.id }, { start: "2026-12-14", end: null, allDay: true, previous: prev("2026-12-11T15:00:00+05:30", null, false) });
    assert.equal(((await read(span.id)).props as Record<string, unknown>)[f.start.id], "2026-12-14T15:00");

    // A timed end dropped on a date-only end field is stored as a date; a resize that ends before the start is refused and nothing changes.
    const before = (await read(span.id)).props;
    await assert.rejects(mv.moveRowDate(f.editor, { sourceId: twoSrc, rowId: span.id }, { start: "2026-12-14T15:00:00+05:30", end: "2026-12-14T09:00:00+05:30", allDay: false, previous: prev("2026-12-14T15:00:00+05:30", null, false) }), (e) => code(e) === "VALIDATION");
    assert.deepEqual((await read(span.id)).props, before);
    await mv.moveRowDate(f.editor, { sourceId: twoSrc, rowId: span.id }, { start: "2026-12-14T15:00:00+05:30", end: "2026-12-14T17:00:00+05:30", allDay: false, previous: prev("2026-12-14T15:00:00+05:30", null, false) });
    assert.equal(((await read(span.id)).props as Record<string, unknown>)[f.due.id], "2026-12-14");

    // R39-4: an end column holding a range changes its last day on a resize, and moves whole on a drag.
    const ranged = await f.row("Ranged end", { [f.start.id]: "2026-12-05", [f.due.id]: "2026-12-10/2026-12-12" });
    await mv.moveRowDate(f.editor, { sourceId: twoSrc, rowId: ranged.id }, { start: "2026-12-05", end: "2026-12-14", allDay: true, previous: prev("2026-12-05", "2026-12-13", true) });
    assert.equal(((await read(ranged.id)).props as Record<string, unknown>)[f.due.id], "2026-12-10/2026-12-13");
    await mv.moveRowDate(f.editor, { sourceId: twoSrc, rowId: ranged.id }, { start: "2026-12-07", end: "2026-12-16", allDay: true, previous: prev("2026-12-05", "2026-12-14", true) });
    assert.equal(((await read(ranged.id)).props as Record<string, unknown>)[f.due.id], "2026-12-12/2026-12-15");

    // Deleted row: NOT_FOUND ("This row was deleted").
    const gone = await f.row("Gone", { [f.due.id]: "2026-12-05" });
    await f.db.update(pages).set({ deletedAt: new Date() }).where(eq(pages.id, gone.id));
    await assert.rejects(mv.moveRowDate(f.editor, { sourceId: dueSrc, rowId: gone.id }, drop), (e) => code(e) === "NOT_FOUND");

    // An undated row dropped on a day gets that day (empty previous).
    const blank = await f.row("Blank", {});
    await mv.moveRowDate(f.editor, { sourceId: dueSrc, rowId: blank.id }, { start: "2026-12-20", end: null, allDay: true, previous: prev("", null, true) });
    assert.equal(((await read(blank.id)).props as Record<string, unknown>)[f.due.id], "2026-12-20");

    // Task tab (decision 21): the person's own Task table. Not set -> clear error; a table they can't add rows to is refused; Edit needed; title and date only.
    await assert.rejects(mv.addTaskRow(f.editor, "Call Rhea", "2026-12-24"), (e) => code(e) === "VALIDATION" && /Task table/.test((e as Error).message));
    await assert.rejects(src.setTaskTable(f.viewer, dueSrc), (e) => code(e) === "FORBIDDEN");
    assert.deepEqual((await src.getTaskTable(f.viewer)).choices, []);
    assert.equal((await src.setTaskTable(f.editor, dueSrc)).sourceId, dueSrc);
    assert.equal((await src.getTaskTable(f.editor)).choices.length, 2);
    await assert.rejects(mv.addTaskRow(f.editor, "   ", "2026-12-24"));
    const made = await mv.addTaskRow(f.editor, "Call Rhea", "2026-12-24");
    const row = await read(made.rowId);
    assert.equal(row.title, "Call Rhea");
    assert.equal(row.parentId, f.table.id);
    assert.equal((row.props as Record<string, unknown>)[f.due.id], "2026-12-24");
    assert.equal(made.ref.sourceId, dueSrc);
    // A saved table the person can no longer add rows to counts as not set.
    await f.db.insert(f.schema.calendarPrefs).values({ workspaceId: f.viewer.workspaceId, userId: f.viewer.id, taskSourceId: dueSrc });
    await assert.rejects(mv.addTaskRow(f.viewer, "Nope", "2026-12-24"), (e) => code(e) === "VALIDATION");
  } finally {
    await f.cleanup();
  }
});

test("moveRowDate refuses a calculated date", { skip, timeout: 60_000 }, async () => {
  const f = await fixture();
  try {
    const src = await import("./sources");
    const mv = await import("./move-row");
    const { id } = await src.createCalendarSource(f.lead, { kind: "table", tableId: f.table.id, dateFieldId: f.calc.id });
    const r = await f.row("Calc row", {});
    await assert.rejects(mv.moveRowDate(f.lead, { sourceId: id, rowId: r.id }, { start: "2026-12-08", end: null, allDay: true, previous: prev("", null, true) }), (e) => code(e) === "FORBIDDEN" && /calculated/.test((e as Error).message));
  } finally {
    await f.cleanup();
  }
});

test("CA-12 listUndatedRows: only empty-date rows, access, filter, paging; a drop gives the date and Undo clears it", { skip, timeout: 120_000 }, async () => {
  const f = await fixture();
  try {
    const { eq } = await import("drizzle-orm");
    const src = await import("./sources");
    const mv = await import("./move-row");
    const rows = await import("./rows");
    const { pages } = f.schema;
    const { id } = await src.createCalendarSource(f.lead, { kind: "table", tableId: f.table.id, dateFieldId: f.due.id });
    await f.row("Dated", { [f.due.id]: "2026-12-05" });
    const names = Array.from({ length: 53 }, (_, i) => `Open ${String(i).padStart(2, "0")}`);
    for (const n of names) await f.row(n, {});
    const find = await f.row("Needle", {});

    const first = await rows.listUndatedRows(f.editor, { sourceId: id });
    assert.equal(first.rows.length, 50);
    assert.equal(first.next, 50);
    assert.ok(first.rows.every((r) => r.canEdit) && !first.rows.some((r) => r.title === "Dated"));
    assert.equal(first.canTime, false);
    const second = await rows.listUndatedRows(f.editor, { sourceId: id, offset: 50 });
    assert.equal(second.rows.length, 4); // 54 undated in all
    assert.equal(second.next, null);
    assert.deepEqual((await rows.listUndatedRows(f.editor, { sourceId: id, query: "needle" })).rows.map((r) => r.title), ["Needle"]);
    // A viewer sees the rows but can't drag them; someone who can't open the table sees nothing.
    assert.equal((await rows.listUndatedRows(f.viewer, { sourceId: id, query: "needle" })).rows[0].canEdit, false);
    assert.equal((await rows.listUndatedRows(f.outsider, { sourceId: id })).rows.length, 0);
    await assert.rejects(rows.listUndatedRows(f.editor, { sourceId: "nope" }));

    const prop = async () => ((await f.db.select().from(pages).where(eq(pages.id, find.id)))[0].props as Record<string, unknown>)[f.due.id];
    const saved = await mv.moveRowDate(f.editor, { sourceId: id, rowId: find.id }, { start: "2026-12-22", end: null, allDay: true, previous: prev("", null, true) });
    assert.equal(await prop(), "2026-12-22");
    // Dropped by someone else a moment ago: the second drop with an empty `previous` is CONFLICT.
    await assert.rejects(mv.moveRowDate(f.lead, { sourceId: id, rowId: find.id }, { start: "2026-12-23", end: null, allDay: true, previous: prev("", null, true) }), (e) => code(e) === "CONFLICT");
    assert.equal((await rows.listUndatedRows(f.editor, { sourceId: id, query: "needle" })).rows.length, 0);
    // Undo clears it, and it is back in the list.
    await mv.moveRowDate(f.editor, { sourceId: id, rowId: find.id }, { start: "", end: null, allDay: true, previous: prev(saved.start, null, true) });
    assert.equal(await prop(), undefined);
    assert.equal((await rows.listUndatedRows(f.editor, { sourceId: id, query: "needle" })).rows.length, 1);
  } finally {
    await f.cleanup();
  }
});
