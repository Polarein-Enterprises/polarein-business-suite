import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

// server-only throws outside Next's server build; stub it for this file.
const req = createRequire(import.meta.url);
const so = req.resolve("server-only");
req.cache[so] = { id: so, filename: so, loaded: true, exports: {} } as never;

/** A 1 MB body with no Content-Length that records how much of it was asked for. */
function big(type: string) {
  let sent = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(c) {
      if (sent >= 1024 * 1024) return c.close();
      sent += 1024;
      c.enqueue(new Uint8Array(1024).fill(97));
    },
  });
  const request = new Request("http://localhost/oauth/x", { method: "POST", body, headers: { "content-type": type }, duplex: "half" } as RequestInit);
  return { request, sent: () => sent };
}

test("the OAuth endpoints stop reading past 8192 bytes and answer as before", async () => {
  for (const [route, type, status, error] of [
    ["token", "application/x-www-form-urlencoded", 400, "invalid_request"],
    ["token", "text/plain", 400, "invalid_request"],
    ["register", "application/json", 400, "invalid_client_metadata"],
    ["revoke", "application/x-www-form-urlencoded", 200, null],
  ] as const) {
    const { POST } = await import(`./${route}/route`);
    const b = big(type);
    const res = (await POST(b.request)) as Response;
    assert.equal(res.status, status, route);
    assert.equal(error && ((await res.json()) as { error: string }).error, error, route);
    assert.ok(b.sent() <= (type === "text/plain" ? 2048 : 16 * 1024), `${route} read ${b.sent()} bytes`);
  }
});
