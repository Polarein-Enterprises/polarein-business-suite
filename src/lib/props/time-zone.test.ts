import assert from "node:assert/strict";
import { test } from "node:test";
import { formatTimestamp, textOf, type AnyProp } from "./registry";

const prop = { id: "c", name: "Created", type: "created_time", options: [], config: {} } as unknown as AnyProp;
const plain = (s: string) => s.replace(/[\u00a0\u202f]/g, " ");

test("created and edited times show in the zone given, either side of a clock change; Asia/Kolkata without one", () => {
  const at = (iso: string, timeZone?: string) => plain(textOf(prop, iso, { timeZone }));
  assert.equal(at("2026-03-07T14:00:00Z", "America/New_York"), at("2026-03-08T13:00:00Z", "America/New_York").replace("8 Mar", "7 Mar")); // 9:00 both days
  assert.match(at("2026-03-08T13:00:00Z", "America/New_York"), /9:00 AM$/);
  assert.equal(at("2026-03-08T13:00:00Z"), plain(formatTimestamp("2026-03-08T13:00:00Z", {}, "Asia/Kolkata")));
  assert.match(at("2026-03-08T13:00:00Z"), /6:30 PM$/);
});
