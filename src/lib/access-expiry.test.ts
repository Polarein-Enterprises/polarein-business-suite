/* R34-8: a share's last day is a day in the organisation's time zone, whatever zone the server runs in. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { expiryDay, expiryFor, keepExpiry } from "./access";

const withServerZone = <T,>(tz: string, run: () => T): T => {
  const before = process.env.TZ;
  process.env.TZ = tz;
  try {
    return run();
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
};

const CASES = [
  // server zone, organisation zone, the instant the organisation's 6 May 2030 ends
  ["America/Los_Angeles", "Asia/Kolkata", "2030-05-06T18:29:59.000Z"],
  ["Asia/Tokyo", "America/New_York", "2030-05-07T03:59:59.000Z"],
  ["UTC", "Pacific/Auckland", "2030-05-06T11:59:59.000Z"],
  ["Pacific/Auckland", "UTC", "2030-05-06T23:59:59.000Z"],
] as const;

test("a day is saved and shown in the organisation's zone", () => {
  for (const [server, org, ends] of CASES)
    withServerZone(server, () => {
      const at = expiryFor("2030-05-06", org)!;
      assert.equal(at.toISOString(), ends, `${server} server, ${org} organisation`);
      assert.equal(expiryDay(at, org), "2030-05-06");
      // Saving what is shown, again and again, never moves it.
      assert.equal(keepExpiry(at, expiryDay(at, org), org), at);
      assert.equal(keepExpiry(at, "2030-05-07", org)!.getTime(), at.getTime() + 86_400_000);
    });
  assert.equal(expiryFor(null, "UTC"), null);
  assert.equal(keepExpiry(new Date(), null, "UTC"), null);
});

test("a date stored before this (end of day on the server's clock) keeps its moment and its day", () => {
  for (const [server, org] of CASES)
    withServerZone(server, () => {
      const stored = new Date("2030-05-06T23:59:59"); // as it was written: the server's zone
      assert.equal(expiryDay(stored, org), "2030-05-06", `${server} server, ${org} organisation`);
      assert.equal(keepExpiry(stored, "2030-05-06", org), stored);
    });
});
