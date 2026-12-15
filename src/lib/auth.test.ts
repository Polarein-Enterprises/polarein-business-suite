import assert from "node:assert/strict";
import { test } from "node:test";
import { checkGoogleClaims, googleAuthUrl, googleConfig, hashToken, isToken, newToken, pickWorkspace, pkceChallenge, safeEqual } from "./auth";

test("tokens are 256-bit base64url, hashed to hex, and compared in constant time", () => {
  const t = newToken();
  assert.ok(isToken(t));
  assert.notEqual(t, newToken());
  assert.match(hashToken(t), /^[0-9a-f]{64}$/);
  assert.notEqual(hashToken(t), t);
  assert.ok(safeEqual(t, t));
  assert.ok(!safeEqual(t, t.slice(1)));
  assert.ok(!isToken("short") && !isToken(`${t}/`) && !isToken(undefined));
});

test("workspace selection: the cookie's workspace if it's one of mine, else the first", () => {
  const rows = [{ workspaceId: "a" }, { workspaceId: "b" }];
  assert.equal(pickWorkspace(rows, "b")?.workspaceId, "b");
  assert.equal(pickWorkspace(rows, "someone-elses")?.workspaceId, "a");
  assert.equal(pickWorkspace(rows, undefined)?.workspaceId, "a");
  assert.equal(pickWorkspace([], "a"), null);
});

test("PKCE S256 matches RFC 7636's example", () => {
  assert.equal(pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
});

test("Google: off without all three env vars; the auth URL carries state, PKCE and the redirect", () => {
  assert.equal(googleConfig({ GOOGLE_CLIENT_ID: "x", APP_URL: "https://a" }), null);
  const c = googleConfig({ GOOGLE_CLIENT_ID: "cid", GOOGLE_CLIENT_SECRET: "s", APP_URL: "https://pbs.example/" })!;
  const u = new URL(googleAuthUrl(c, "st", "ver"));
  assert.equal(u.searchParams.get("redirect_uri"), "https://pbs.example/api/auth/google/callback");
  assert.equal(u.searchParams.get("state"), "st");
  assert.equal(u.searchParams.get("code_challenge"), pkceChallenge("ver"));
  assert.equal(u.searchParams.get("code_challenge_method"), "S256");
  assert.ok(!u.searchParams.has("client_secret"));
});

test("Google ID token claims: aud, iss, email_verified and exp are all required", () => {
  const ok = { aud: "cid", iss: "https://accounts.google.com", email_verified: "true", exp: String(Date.now() / 1000 + 60), email: "A@X.com" };
  assert.equal(checkGoogleClaims(ok, "cid"), "a@x.com");
  assert.equal(checkGoogleClaims({ ...ok, aud: "other" }, "cid"), null);
  assert.equal(checkGoogleClaims({ ...ok, iss: "evil.com" }, "cid"), null);
  assert.equal(checkGoogleClaims({ ...ok, email_verified: "false" }, "cid"), null);
  assert.equal(checkGoogleClaims({ ...ok, exp: "1" }, "cid"), null);
});
