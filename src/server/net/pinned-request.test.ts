import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { OutboundError, pinnedRequest, type PinnedDeps } from "./pinned-request";

let server: http.Server;
let port = 0;
let seenHost = "";
before(async () => {
  server = http.createServer((req, res) => {
    seenHost = String(req.headers.host);
    if (req.url === "/redirect") { res.writeHead(302, { location: "http://127.0.0.1/" }); return res.end(); }
    if (req.url === "/slow") return void setTimeout(() => res.end("late"), 2000);
    if (req.url === "/big") return void res.end("x".repeat(5000));
    res.end("ok");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
});
after(() => { server.closeAllConnections(); server.close(); });

// Test-only wiring: plain http to the local server, fake DNS answer, and the URL rules relaxed to allow its port.
const open: PinnedDeps = {
  transport: "http",
  resolve: async () => ["127.0.0.1"],
  isPublic: () => true,
  checkUrl: (raw) => { const url = new URL(raw); return { ok: true, url, hostname: url.hostname }; },
};
const code = (p: Promise<unknown>) => p.then(() => "none", (e) => (e instanceof OutboundError ? e.code : "other"));

test("production defaults refuse a loopback server (name, literal, and DNS answer)", async () => {
  assert.equal(await code(pinnedRequest(`https://127.0.0.1:${port}/`)), "BLOCKED"); // port rule + private literal
  assert.equal(await code(pinnedRequest("https://localhost/")), "BLOCKED");
  assert.equal(await code(pinnedRequest("http://example.com/")), "BLOCKED");
  // A public-looking name that resolves to loopback (DNS rebinding) is refused by the real address check.
  assert.equal(await code(pinnedRequest("https://rebind.example.com/", {}, { resolve: async () => ["127.0.0.1"] })), "BLOCKED");
  // One bad address in a mixed answer refuses the whole request.
  assert.equal(await code(pinnedRequest("https://mixed.example.com/", {}, { resolve: async () => ["8.8.8.8", "10.0.0.5"] })), "BLOCKED");
  assert.equal(await code(pinnedRequest("https://none.example.com/", {}, { resolve: async () => [] })), "BLOCKED");
  assert.equal(await code(pinnedRequest("https://gone.example.com/", {}, { resolve: async () => { throw new Error("nx"); } })), "NETWORK");
});

test("connects to the validated address and keeps the original Host", async () => {
  const r = await pinnedRequest(`http://pinned.example.com:${port}/`, {}, open);
  assert.equal(r.status, 200);
  assert.equal(r.body.toString(), "ok");
  assert.equal(seenHost, `pinned.example.com:${port}`);
});

test("redirects are refused, not followed", async () => {
  assert.equal(await code(pinnedRequest(`http://a.example.com:${port}/redirect`, {}, open)), "REDIRECT");
});

test("timeout", async () => {
  assert.equal(await code(pinnedRequest(`http://a.example.com:${port}/slow`, { timeoutMs: 100 }, open)), "TIMEOUT");
});

test("body cap", async () => {
  assert.equal(await code(pinnedRequest(`http://a.example.com:${port}/big`, { maxBytes: 1000 }, open)), "TOO_LARGE");
  assert.equal((await pinnedRequest(`http://a.example.com:${port}/big`, { maxBytes: 10_000 }, open)).body.length, 5000);
});

test("the time limit covers the name lookup", async () => {
  const start = Date.now();
  assert.equal(await code(pinnedRequest(`http://hang.example.com:${port}/`, { timeoutMs: 300 }, { ...open, resolve: () => new Promise<string[]>(() => {}) })), "TIMEOUT");
  assert.ok(Date.now() - start < 2000);
});

test("truncate: the status is returned with the body cut at the cap", async () => {
  const r = await pinnedRequest(`http://big.example.com:${port}/big`, { maxBytes: 100, truncate: true }, open);
  assert.deepEqual([r.status, r.body.length <= 100], [200, true]);
});
