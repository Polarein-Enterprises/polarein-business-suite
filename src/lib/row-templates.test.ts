import assert from "node:assert/strict";
import { test } from "node:test";
import { groupValue, resolveDefaults } from "./row-templates";
import type { AnyProp } from "./props/registry";

const props: AnyProp[] = [
  { id: "emp", name: "Employee", type: "person", options: [], config: { person: { limit: 1 } } },
  { id: "month", name: "Month", type: "date", options: [], config: {} },
  { id: "at", name: "Logged at", type: "date", options: [], config: { date: { format: "full", time: "24h", range: false } } },
  { id: "status", name: "Status", type: "status", options: [{ id: "draft", name: "Draft", color: "gray", group: "todo" }], config: {} },
  { id: "pt", name: "PT state", type: "select", options: [{ id: "ka", name: "Karnataka", color: "blue" }], config: {} },
  { id: "net", name: "Net", type: "formula", options: [], config: {} },
];

test("template tokens resolve in Asia/Kolkata", () => {
  // 20:00 UTC on 14 Dec is 01:30 on 15 Dec in India.
  const now = new Date("2026-12-14T20:00:00Z");
  const out = resolveDefaults(
    { emp: { token: "me" }, month: { token: "today" }, at: { token: "today" }, status: "draft", pt: "ka", net: 5 },
    props,
    { me: "u1", now, timeZone: "Asia/Kolkata" },
  );
  assert.deepEqual(out, { emp: ["u1"], month: "2026-12-15", at: "2026-12-15T09:00", status: "draft", pt: "ka" });
});

test("stale defaults are dropped, not thrown", () => {
  const out = resolveDefaults({ pt: "gone", status: "draft", nope: 1, emp: { token: "today" } }, props, { me: "u1", now: new Date(), timeZone: "Asia/Kolkata" });
  assert.deepEqual(out, { status: "draft" });
});

test("a group's key becomes the new row's value", () => {
  assert.equal(groupValue(props[3], "draft"), "draft");
  assert.deepEqual(groupValue(props[0], "u1"), ["u1"]);
  assert.equal(groupValue(props[1], "2026-12", "month"), "2026-12-01");
  assert.equal(groupValue(props[1], "2026-Q3", "quarter"), "2026-07-01");
  assert.equal(groupValue(props[1], "today"), undefined);
  assert.equal(groupValue(props[3], ""), undefined);
  assert.equal(groupValue(props[5], "1"), undefined);
});

test("today plus or minus N days, now and start of this month; a column with time gets 09:00 (TB-9)", () => {
  const day = { id: "d", name: "Due", type: "date", options: [], config: {} };
  const at = { id: "t", name: "At", type: "date", options: [], config: { date: { format: "dmy", time: "24h", range: false } } };
  const ctx = { me: "u", now: new Date("2026-12-30T20:00:00Z"), timeZone: "Asia/Kolkata" }; // 31 Dec, 01:30 there
  const one = (token: object, p: object) => resolveDefaults({ [(p as { id: string }).id]: token }, [p as never], ctx)[(p as { id: string }).id];
  assert.equal(one({ token: "today" }, day), "2026-12-31");
  assert.equal(one({ token: "today" }, at), "2026-12-31T09:00");
  assert.equal(one({ token: "today", offset_days: 7 }, day), "2027-01-07");
  assert.equal(one({ token: "today", offset_days: -31 }, at), "2026-11-30T09:00");
  assert.equal(one({ token: "now" }, at), "2026-12-31T01:30");
  assert.equal(one({ token: "now", offset_days: 1 }, day), "2027-01-01");
  assert.equal(one({ token: "start_of_month" }, day), "2026-12-01");
  assert.equal(one({ token: "start_of_month" }, at), "2026-12-01T09:00");
});
