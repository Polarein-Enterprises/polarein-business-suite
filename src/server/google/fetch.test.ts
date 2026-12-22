import assert from "node:assert/strict";
import { test } from "node:test";
import { googleFetch, isGoogleHost } from "./fetch";

test("the Google bearer token goes only to Google hosts", async () => {
  for (const ok of ["https://www.googleapis.com/drive/v3/files", "https://gmail.googleapis.com/gmail/v1/x", "https://meet.googleapis.com/v2/x", "https://lh3.googleusercontent.com/a=s1600"]) assert.ok(isGoogleHost(ok), ok);
  for (const bad of ["http://www.googleapis.com/x", "https://evil.com/x", "https://googleapis.com.evil.com/x", "https://evilgoogleapis.com/x", "https://www.googleapis.com@evil.com/x", "not a url", "https://drive.google.com/x"]) assert.equal(isGoogleHost(bad), false, bad);
  let tokenAsked = false;
  const cfg = { backoffMs: [], unavailable: () => new Error("u"), reconnect: () => new Error("r") };
  await assert.rejects(googleFetch({ workspaceId: "w", userId: "u", email: "e" }, "https://evil.com/x", {}, { token: async () => ((tokenAsked = true), { ok: true as const, token: "t" }), fetch: async () => new Response("") }, cfg), /Google's own hosts/);
  assert.equal(tokenAsked, false, "refused before any token is read");
});
