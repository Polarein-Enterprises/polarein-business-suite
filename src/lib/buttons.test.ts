import assert from "node:assert/strict";
import { test } from "node:test";
import { buttonActionsListSchema, monthCandidates, parseButtonBlockConfig, stringifyButtonBlockConfig } from "./buttons";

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
