import assert from "node:assert/strict";
import { test } from "node:test";
import { act } from "./shared";

// Pause, resume, stop and many others answer { ok: true, data: undefined }: undefined is how callers tell failure.
test("a successful action with no data is not read as a failure", async () => {
  assert.notEqual(await act(Promise.resolve({ ok: true as const, data: undefined }), () => {}), undefined);
  assert.equal(await act(Promise.resolve({ ok: false as const, error: "no" }), () => {}), undefined);
});
