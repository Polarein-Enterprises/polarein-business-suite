import assert from "node:assert/strict";
import { test } from "node:test";
import { buttonActionsListSchema, buttonStepErrors, EDIT_ROWS_CAP, editRowsTargets, isButtonUrl, monthCandidates, parseButtonBlockConfig, stringifyButtonBlockConfig } from "./buttons";

test("button actions are validated with zod", () => {
  const dbId = "123e4567-e89b-12d3-a456-426614174000";
  const ok = buttonActionsListSchema.safeParse([
    { type: "confirm", message: "Add a row for this month?" },
    { type: "add_row", databaseId: dbId, title: "Payroll", values: { month: "@month", employee: "@me" } },
    { type: "open_url", url: "/p/123" },
    { type: "insert_blocks", blocks: [{ type: "paragraph", text: "Hello" }] },
  ]);
  assert.equal(ok.success, true);

  const badUrl = buttonActionsListSchema.safeParse([{ type: "open_url", url: "javascript:alert(1)" }]);
  assert.equal(badUrl.success, false);

  const badAdd = buttonActionsListSchema.safeParse([{ type: "add_row", databaseId: "not-a-uuid", values: {} }]);
  assert.equal(badAdd.success, false);
});

test("parseButtonBlockConfig round-trips valid JSON and falls back cleanly on garbage", () => {
  const raw = stringifyButtonBlockConfig({
    label: "Add salary row",
    actions: [{ type: "confirm", message: "Sure?" }],
  });
  const parsed = parseButtonBlockConfig(raw);
  assert.equal(parsed.label, "Add salary row");
  assert.equal(parsed.actions.length, 1);

  const fallback = parseButtonBlockConfig("{broken");
  assert.equal(fallback.label, "Click me");
  assert.deepEqual(fallback.actions, []);
});

test("monthCandidates derives canonical month strings from ISO day", () => {
  const m = monthCandidates("2026-12-14");
  assert.equal(m.firstOfMonth, "2026-12-01");
  assert.equal(m.ym, "2026-12");
  assert.equal(m.shortLabel, "Dec 2026");
  assert.equal(m.longLabel, "December 2026");
});

test("L4: open_url takes http(s) with a host or a workspace /path, never //host or /\\host", () => {
  const ok = (url: string) => buttonActionsListSchema.safeParse([{ type: "open_url", url }]).success;
  for (const u of ["https://example.com", "http://a.b/c", "/p/123", "/settings"]) assert.equal(ok(u), true, u);
  for (const u of ["//evil.com", "/\\evil.com", "/", "https://", "https:///x", "javascript:alert(1)", "ftp://x", "p/123"]) assert.equal(ok(u), false, u);
  assert.equal(isButtonUrl("//evil.com/path"), false);
});

test("H4: one bad step never empties the list: saving refuses, reading keeps the valid steps, errors are per step", () => {
  const dbId = "123e4567-e89b-12d3-a456-426614174000";
  const steps = [
    { type: "confirm", message: "Sure?" },
    { type: "open_url", url: "" }, // the field the person just cleared
    { type: "add_row", databaseId: dbId, values: {} },
  ];
  assert.throws(() => stringifyButtonBlockConfig({ label: "Go", actions: steps as never }));
  const read = parseButtonBlockConfig(JSON.stringify({ label: "Go", actions: steps }));
  assert.deepEqual(read.actions.map((a) => a.type), ["confirm", "add_row"]);
  assert.deepEqual(buttonStepErrors(steps), { 1: "Enter a URL or /path." });
  // "Add row" has no default table: the person must pick one.
  assert.deepEqual(buttonStepErrors([{ type: "add_row", databaseId: "", values: {} }]), { 0: "Choose a table." });
  // "Edit rows" on a page needs a table and a filter; "the clicked row" only works on a row.
  assert.ok(buttonStepErrors([{ type: "edit_rows", databaseId: dbId, values: {} }])[0]);
  assert.ok(buttonStepErrors([{ type: "edit_rows", onlyCurrentRow: true, values: {} }])[0]);
  assert.deepEqual(buttonStepErrors([{ type: "edit_rows", onlyCurrentRow: true, values: {} }], true), {});
  assert.deepEqual(buttonStepErrors([{ type: "edit_rows", databaseId: dbId, filters: [{ propId: "s", op: "equals", value: "todo" }], values: {} }]), {});
});

test("H5: Edit rows refuses without a row, without a filter, on unknown columns and above the cap; never truncates", async () => {
  const dbId = "123e4567-e89b-12d3-a456-426614174000";
  const props = [{ id: "s", name: "Status", type: "select", options: [{ id: "todo", name: "To do", color: "gray" }], config: {} }] as never[];
  const row = (i: number, s: string) => ({ id: `r${i}`, title: `Row ${i}`, props: { s }, computed: {}, meta: { createdAt: "", createdBy: "", editedAt: null, editedBy: null, number: i } });
  let loads = 0;
  const ctx = (n: number, extra: object = {}) => ({
    meId: "me",
    today: "2026-12-15",
    loadRows: async () => (loads++, { props, rows: Array.from({ length: n }, (_, i) => row(i, i % 2 ? "todo" : "done")) as never[] }),
    ...extra,
  });
  const step = (s: object) => ({ type: "edit_rows" as const, values: {}, ...s });
  assert.equal((await editRowsTargets(step({ onlyCurrentRow: true }), ctx(4))).ok, false, "no row to edit");
  assert.deepEqual(await editRowsTargets(step({ onlyCurrentRow: true }), ctx(4, { rowId: "r1" })), { ok: true, rowIds: ["r1"] });
  assert.equal((await editRowsTargets(step({ databaseId: dbId }), ctx(4))).ok, false, "a table but no filter");
  assert.equal((await editRowsTargets(step({ filters: [{ propId: "s", op: "equals", value: "todo" }] }), ctx(4))).ok, false, "a filter but no table");
  assert.equal(loads, 0, "refusals above load nothing");
  assert.equal((await editRowsTargets(step({ databaseId: dbId, filters: [{ propId: "gone", op: "equals", value: "x" }] }), ctx(4))).ok, false, "unknown column would match all");
  const four = await editRowsTargets(step({ databaseId: dbId, filters: [{ propId: "s", op: "equals", value: "todo" }] }), ctx(4));
  assert.deepEqual(four, { ok: true, databaseId: dbId, rowIds: ["r1", "r3"] });
  const many = await editRowsTargets(step({ databaseId: dbId, filters: [{ propId: "s", op: "equals", value: "todo" }] }), ctx(2 * EDIT_ROWS_CAP + 4));
  assert.equal(many.ok, false);
  assert.match((many as { error: string }).error, new RegExp(`${EDIT_ROWS_CAP + 2} rows`));
});
