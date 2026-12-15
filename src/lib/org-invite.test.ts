import assert from "node:assert/strict";
import { test } from "node:test";
import { isInviteEmail, parseInviteEmails } from "./org-invite";

test("parseInviteEmails splits on commas, spaces and new lines, lower-cases and drops duplicates", () => {
  assert.deepEqual(parseInviteEmails(" A@x.com, b@x.com\n\nc@x.com;a@x.com  d@x.com,,"), ["a@x.com", "b@x.com", "c@x.com", "d@x.com"]);
  assert.deepEqual(parseInviteEmails("  \n , "), []);
});

test("isInviteEmail", () => {
  assert.equal(isInviteEmail("a@x.com"), true);
  assert.equal(isInviteEmail("nope"), false);
  assert.equal(isInviteEmail("a@"), false);
  assert.equal(isInviteEmail(`${"a".repeat(250)}@x.com`), false);
});
