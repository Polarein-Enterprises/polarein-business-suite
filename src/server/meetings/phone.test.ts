import assert from "node:assert/strict";
import { test } from "node:test";
import { receivePhoneCall } from "./phone";

const call = { provider: "exotel", callId: "c1", companyNumber: "+911140000000", counterparty: "+919800000000", direction: "inbound", startedAt: "2026-12-16T05:00:00Z", durationSec: 120, recordingUrl: "https://example.com/r.mp3" };

test("phone connector payload: valid is accepted but not set up, invalid is refused", () => {
  assert.deepEqual(receivePhoneCall(call).state, "not_set_up");
  assert.equal(receivePhoneCall({ ...call, recordingUrl: "nope" }).state, "invalid");
  assert.equal(receivePhoneCall(null).state, "invalid");
});
