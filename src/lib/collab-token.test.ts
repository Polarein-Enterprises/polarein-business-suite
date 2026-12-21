import assert from "node:assert/strict";
import { test } from "node:test";
import { signCollabToken, verifyCollabToken } from "./collab-token";

const S1 = "a".repeat(40);
const S2 = "b".repeat(40);

test("collab tokens verify, and reject tampering, other secrets and expiry", () => {
  const t = signCollabToken({ u: "a", n: "A", p: "page", l: "comment" }, S1);
  assert.equal(verifyCollabToken(t, S1)?.l, "comment");
  assert.equal(verifyCollabToken(t, S2), null);
  const [body, sig] = t.split(".");
  const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, "base64url").toString()), l: "full" })).toString("base64url");
  assert.equal(verifyCollabToken(`${forged}.${sig}`, S1), null);
  assert.equal(verifyCollabToken(t, S1, Date.now() + 3 * 60_000), null);
  assert.equal(verifyCollabToken("", S1), null);
  assert.throws(() => signCollabToken({ u: "a", n: "A", p: "p", l: "view" }, ""));
});

test("collab tokens: a missing, short or placeholder secret neither signs nor verifies", () => {
  const good = signCollabToken({ u: "a", n: "A", p: "p", l: "view" }, S1);
  for (const weak of ["", "short", "change-me-run-openssl-rand-hex-32"]) {
    assert.throws(() => signCollabToken({ u: "a", n: "A", p: "p", l: "view" }, weak), /COLLAB_SECRET/);
    assert.equal(verifyCollabToken(good, weak), null);
  }
});
