import assert from "node:assert/strict";
import { test } from "node:test";
import { validateAuthorizeParams, validateRegistration } from "./oauth-params";
import { s256, verifyPkce } from "./pkce";
import { checkRedirectList, checkRedirectUri, redirectMatches } from "./redirect";

const V = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"; // RFC 7636 appendix B
const C = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

test("PKCE S256 matches the RFC vector and refuses everything else", () => {
  assert.equal(s256(V), C);
  assert.ok(verifyPkce(V, C, "S256"));
  assert.ok(!verifyPkce(V, V, "plain"), "plain refused");
  assert.ok(!verifyPkce(C, C, "plain"));
  assert.ok(!verifyPkce(V, C, undefined));
  assert.ok(!verifyPkce(V, C, "s256"));
  assert.ok(!verifyPkce(V + "x", C, "S256"));
  assert.ok(!verifyPkce("short", s256("short"), "S256"), "verifier under 43 chars");
  assert.ok(!verifyPkce("a".repeat(129), s256("a".repeat(129)), "S256"));
  assert.ok(!verifyPkce(V.slice(0, -1) + "!", C, "S256"));
  assert.ok(!verifyPkce(undefined, C, "S256") && !verifyPkce(V, undefined, "S256") && !verifyPkce(V, "", "S256"));
});

test("redirect URI rules", () => {
  for (const ok of ["https://claude.ai/api/mcp/auth_callback", "http://localhost:8123/cb", "http://127.0.0.1:5/cb", "https://app.example.com/a?x=1"])
    assert.ok(checkRedirectUri(ok).ok, ok);
  for (const bad of [
    "http://evil.com/cb", "http://localhost.evil.com/cb", "http://127.0.0.1.evil.com/", "http://[::1]/cb", "http://0.0.0.0/", "http://127.1/cb",
    "javascript:alert(1)", "data:text/html,x", "file:///etc/passwd", "myapp://cb", "ftp://x.com/",
    "https://claude.ai/cb#frag", "https://claude.ai/cb#", "https://*.example.com/cb", "https://example.com/*",
    "https://user:pw@example.com/cb", "https://example.com\\@evil.com", "https://example.com/cb\n", " https://example.com/cb", "https://", "", "/relative", "//evil.com/cb",
    "https://example.com/" + "a".repeat(2000),
  ]) assert.ok(!checkRedirectUri(bad).ok, JSON.stringify(bad));
  assert.ok(!checkRedirectUri(null).ok && !checkRedirectUri(5).ok);
});

test("redirect matching is exact", () => {
  const reg = ["https://claude.ai/api/mcp/auth_callback", "http://localhost:8123/cb"];
  assert.ok(redirectMatches(reg, reg[0]));
  for (const x of ["https://claude.ai/api/mcp/auth_callback/", "https://claude.ai/api/mcp/auth_callback?x=1", "https://CLAUDE.ai/api/mcp/auth_callback", "http://localhost:9999/cb", "https://claude.ai/api/mcp/auth_callback/../x", "", undefined, null])
    assert.ok(!redirectMatches(reg, x), String(x));
  assert.ok(!checkRedirectList([]).ok && !checkRedirectList(Array(6).fill("https://a.com/")).ok && !checkRedirectList(["https://a.com/", "http://b.com/"]).ok && !checkRedirectList("https://a.com/").ok);
  assert.deepEqual(checkRedirectList(["https://a.com/", "https://a.com/"]), { ok: true, uris: ["https://a.com/"] });
});

const RES = "https://pbs.example.com/mcp";
const good = () => new URLSearchParams({ response_type: "code", client_id: "c1", redirect_uri: "https://claude.ai/cb", code_challenge: C, code_challenge_method: "S256", resource: RES, scope: "read write", state: "xyz" });
test("authorize parameters are strict", () => {
  const r = validateAuthorizeParams(good(), RES);
  assert.ok(r.ok && r.value.scopes.includes("write") && r.value.state === "xyz");
  const mut = (k: string, v: string | null) => { const p = good(); v === null ? p.delete(k) : p.set(k, v); return validateAuthorizeParams(p, RES); };
  const unredirectable = [mut("client_id", null), mut("redirect_uri", null), mut("redirect_uri", "")];
  for (const x of unredirectable) assert.ok(!x.ok && !x.redirectable);
  for (const [k, v] of [["response_type", "token"], ["response_type", null], ["code_challenge_method", "plain"], ["code_challenge_method", null], ["code_challenge", null], ["code_challenge", "short"], ["resource", "https://evil.com/mcp"], ["resource", RES + "/"], ["resource", null], ["scope", "read admin"], ["scope", "write"+"\u0000"], ["state", "a".repeat(513)], ["state", "a\nb"]] as const) {
    const x = mut(k, v);
    assert.ok(!x.ok && x.redirectable, `${k}=${v}`);
  }
  const dup = good(); dup.append("redirect_uri", "https://evil.com/cb");
  assert.ok(!validateAuthorizeParams(dup, RES).ok, "duplicate parameter");
  const noScope = good(); noScope.delete("scope");
  const d = validateAuthorizeParams(noScope, RES);
  assert.ok(d.ok && d.value.scopes.join() === "read", "scope defaults to read only");
});

test("registration refuses non-public clients and app scope", () => {
  assert.ok(validateRegistration({ client_name: "Claude", redirect_uris: ["https://claude.ai/cb"], token_endpoint_auth_method: "none" }).ok);
  assert.ok(!validateRegistration({ client_name: "x", token_endpoint_auth_method: "client_secret_basic" }).ok);
  assert.ok(!validateRegistration({ client_name: "x", scope: "read app" }).ok);
  assert.ok(!validateRegistration({ client_name: "x", grant_types: ["password"] }).ok);
  assert.ok(!validateRegistration({ client_name: "  " }).ok && !validateRegistration(null).ok && !validateRegistration([]).ok);
});
