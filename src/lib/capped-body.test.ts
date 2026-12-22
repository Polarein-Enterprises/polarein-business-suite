import assert from "node:assert/strict";
import { test } from "node:test";
import { TooLargeError } from "./forms";
import { cappedBytes, cappedForm } from "./capped-body";

/** A chunked request: a stream body, so there is no Content-Length to trust. */
const chunked = (parts: Uint8Array[], headers: Record<string, string> = {}) =>
  new Request("http://x.test/", {
    method: "POST",
    headers,
    body: new ReadableStream({ start(c) { for (const p of parts) c.enqueue(p); c.close(); } }),
    duplex: "half",
  } as RequestInit);

test("capped body: reads up to the cap and stops a chunked stream past it", async () => {
  const kb = new Uint8Array(1024);
  assert.equal((await cappedBytes(chunked([kb, kb]), 4096)).length, 2048);
  await assert.rejects(() => cappedBytes(chunked(Array(10).fill(kb)), 4096), TooLargeError);
  assert.equal((await cappedBytes(new Request("http://x.test/", { method: "POST" }), 10)).length, 0);
});

test("capped body: multipart is parsed within the cap and refused past it", async () => {
  const fd = new FormData();
  fd.set("file", new File([new Uint8Array(2000)], "a.md"));
  const req = new Request("http://x.test/", { method: "POST", body: fd });
  const ok = await cappedForm(req.clone(), 10_000);
  assert.equal((ok.get("file") as File).size, 2000);
  await assert.rejects(() => cappedForm(req, 500), TooLargeError);
});
