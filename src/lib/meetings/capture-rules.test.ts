import assert from "node:assert/strict";
import meetingsText from "../../../messages/en/meetings.json" with { type: "json" };
import { test } from "node:test";
import { fitsLocalCap, inSendOrder, LOCAL_CAP_BYTES, mayDeleteLocal, needsStopConfirm, pieceHoles, sendVerdict, silenceGap } from "./capture-rules";

test("stop asks only under 30 seconds", () => {
  assert.equal(needsStopConfirm(0), true);
  assert.equal(needsStopConfirm(29_999), true);
  assert.equal(needsStopConfirm(30_000), false);
});

test("silence gap starts after 5 s without frames and spans the quiet time", () => {
  assert.equal(silenceGap(1_000, 60_000, 5_999), null);
  assert.deepEqual(silenceGap(1_000, 60_000, 6_000), { startMs: 60_000, endMs: 65_000 });
  assert.deepEqual(silenceGap(1_000, 60_000, 9_000), { startMs: 60_000, endMs: 68_000 });
});

test("local safety copy: the 500 MB cap", () => {
  assert.equal(fitsLocalCap(0, LOCAL_CAP_BYTES), true);
  assert.equal(fitsLocalCap(LOCAL_CAP_BYTES - 10, 11), false);
});

test("local safety copy: send order, acknowledgement, holes", () => {
  const p = (channel: string, seq: number, startMs = seq * 10_000) => ({ channel, seq, startMs, durationMs: 10_000 });
  assert.deepEqual(inSendOrder([p("tab", 1), p("mic", 1), p("mic", 0)]).map((x) => `${x.channel}${x.seq}`), ["mic0", "mic1", "tab1"]);
  assert.equal(sendVerdict(200, true), "ack"); // the only case that deletes the local copy as stored
  assert.equal(sendVerdict(200, false), "retry"); // hash mismatch: keep it
  assert.equal(sendVerdict(500, false), "retry");
  assert.equal(sendVerdict(409, false), "drop"); // recording closed: retrying can't help
  assert.deepEqual(pieceHoles([p("mic", 0), p("mic", 1), p("mic", 3)]), [{ channel: "mic", startMs: 20_000, endMs: 30_000 }]);
  assert.deepEqual(pieceHoles([p("mic", 0), p("mic", 1)]), []);
});

test("a refused piece stays on the device, and the recovery message says so", () => {
  assert.equal(mayDeleteLocal(sendVerdict(409, false)), false);
  assert.equal(mayDeleteLocal(sendVerdict(404, false)), false);
  assert.equal(mayDeleteLocal(sendVerdict(200, true)), true);
  assert.match(meetingsText.recover.late, /still saved on this device/);
});
