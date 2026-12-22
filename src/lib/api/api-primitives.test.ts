import assert from "node:assert/strict";
import { test } from "node:test";
import { apiError, unauthenticated } from "./errors";
import { canonicalJson, requestFingerprint, validIdempotencyKey } from "./fingerprint";
import { authorizeScope, OPERATIONS } from "./scopes";
import { generateToken, hashToken, parseBearer, safeEqual } from "./token";

test("token shape, hash and prefix", () => {
  const a = generateToken(), b = generateToken();
  assert.match(a.token, /^plb_[A-Za-z0-9_-]{43}$/);
  assert.notEqual(a.token, b.token);
  assert.equal(a.hash, hashToken(a.token));
  assert.equal(a.hash.length, 64);
  assert.equal(a.prefix8, a.token.slice(4, 12));
  assert.ok(!a.hash.includes(a.token));
});

test("parseBearer refuses malformed input", () => {
  const { token } = generateToken();
  assert.equal(parseBearer(`Bearer ${token}`), token);
  for (const h of [null, "", token, `bearer ${token}`, `Bearer  ${token}`, `Bearer ${token} x`, `Bearer ${token}x`, `Bearer plb_short`, `Bearer plm_${token.slice(4)}`, `Basic ${token}`, `Bearer ${token}\n`, "Bearer " + "a".repeat(500)])
    assert.equal(parseBearer(h as string | null), null, String(h));
  assert.equal(parseBearer(`Bearer plm_${token.slice(4)}`, "plm_"), `plm_${token.slice(4)}`);
});

test("safeEqual", () => {
  assert.ok(safeEqual("abc", "abc"));
  assert.ok(!safeEqual("abc", "abd"));
  assert.ok(!safeEqual("abc", "abcd"));
});

test("one error body shape and status", () => {
  assert.deepEqual(apiError("VALIDATION", "Bad.", "name"), { status: 422, body: { error: { code: "VALIDATION", message: "Bad.", field: "name" } } });
  assert.equal(apiError("RATE_LIMITED", "x").status, 429);
  assert.deepEqual(unauthenticated(), unauthenticated());
});

test("fingerprint ignores key order, sees real changes", () => {
  const f = (b: unknown, q?: Record<string, string>) => requestFingerprint("post", "/api/v1/tables/1/rows", q, b);
  assert.equal(f({ a: 1, b: { x: 1, y: [1, 2] } }), f({ b: { y: [1, 2], x: 1 }, a: 1 }));
  assert.notEqual(f({ a: 1 }), f({ a: 2 }));
  assert.notEqual(f({ a: [1, 2] }), f({ a: [2, 1] }));
  assert.notEqual(f({ a: 1 }), requestFingerprint("PUT", "/api/v1/tables/1/rows", undefined, { a: 1 }));
  assert.notEqual(f({ a: 1 }, { x: "1" }), f({ a: 1 }));
  assert.equal(canonicalJson({ a: undefined, b: 1 }), canonicalJson({ b: 1 }));
  assert.ok(validIdempotencyKey("abcdefgh") && !validIdempotencyKey("short") && !validIdempotencyKey("a".repeat(65)) && !validIdempotencyKey("has space1") && !validIdempotencyKey(5));
});

const T = { type: "table", id: "t1" } as const, S = { type: "teamspace", id: "s1" } as const;
test("scope: deny by default, read vs write, not_found hides scope", () => {
  const ro = { mode: "read", scopes: [T] }, rw = { mode: "read_write", scopes: [T] };
  assert.equal(authorizeScope(ro, "queryRows", { tableId: "t1" }), "ok");
  assert.equal(authorizeScope(ro, "createRow", { tableId: "t1" }), "forbidden");
  assert.equal(authorizeScope(rw, "createRow", { tableId: "t1" }), "ok");
  assert.equal(authorizeScope({ mode: "write", scopes: [T] }, "createRow", { tableId: "t1" }), "ok"); // "write" is what the database stores
  assert.equal(authorizeScope(rw, "createRow", { tableId: "t2" }), "not_found");
  assert.equal(authorizeScope(rw, "getPage", { teamspaceId: "s1" }), "not_found"); // table scope doesn't cover a plain page
  assert.equal(authorizeScope({ mode: "read", scopes: [S] }, "getTable", { tableId: "t9", teamspaceId: "s1" }), "ok");
  assert.equal(authorizeScope({ mode: "read", scopes: [S] }, "getTable", { tableId: "t9", teamspaceId: "s2" }), "not_found");
  assert.equal(authorizeScope(rw, "getRow", {}), "not_found");
  assert.equal(authorizeScope({ mode: "read_write", scopes: [] }, "me"), "not_found");
  assert.equal(authorizeScope(rw, "me"), "ok");
});

test("structure changes and prototype names are not operations", () => {
  for (const op of ["renameField", "deleteRow", "deleteTable", "movePage", "sharePage", "restorePage", "updateSettings", "createToken", "trashPage", "constructor", "__proto__", "toString", "hasOwnProperty", ""])
    assert.equal(authorizeScope({ mode: "read_write", scopes: [S] }, op, { teamspaceId: "s1" }), "not_found", op);
  assert.ok(!Object.keys(OPERATIONS).some((k) => /delete|rename|move|share|restore|trash|remove/i.test(k)));
});
