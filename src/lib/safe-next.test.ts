import assert from "node:assert/strict";
import { test } from "node:test";
import { safeNext } from "./safe-next";

test("safeNext keeps relative paths and drops everything else", () => {
  assert.equal(safeNext("/oauth/authorize?client_id=a&state=b"), "/oauth/authorize?client_id=a&state=b");
  assert.equal(safeNext("/"), "/");
  for (const bad of ["//evil.com", "/\\evil.com", "https://evil.com", "javascript:alert(1)", "evil", "", "/a\nb", "/a b", "/a\\b", "/\t/x", null, undefined, 5, "/" + "a".repeat(2001)])
    assert.equal(safeNext(bad), null, String(bad));
});
