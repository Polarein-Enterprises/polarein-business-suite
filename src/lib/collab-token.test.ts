import assert from "node:assert/strict";
import { test } from "node:test";
import { signCollabToken, verifyCollabToken } from "./collab-token";

test("collab tokens verify, and reject tampering, other secrets and expiry", () => {
  const t = signCollabToken({ u: "a", n: "A", p: "page", l: "comment" }, "s1");
  assert.equal(verifyCollabToken(t, "s1")?.l, "comment");
  assert.equal(verifyCollabToken(t, "s2"), null);
  const [body, sig] = t.split(".");
  const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, "base64url").toString()), l: "full" })).toString("base64url");
  assert.equal(verifyCollabToken(`${forged}.${sig}`, "s1"), null);
  assert.equal(verifyCollabToken(t, "s1", Date.now() + 3 * 60_000), null);
  assert.equal(verifyCollabToken("", "s1"), null);
  assert.throws(() => signCollabToken({ u: "a", n: "A", p: "p", l: "view" }, ""));
});
