import assert from "node:assert/strict";
import { test } from "node:test";
import { backStep, firmErrors } from "./logic";

test("back never crosses the owner's claim", () => {
  assert.equal(backStep("firm"), null);
  assert.equal(backStep("google"), "firm");
  assert.equal(backStep("email"), null);
  assert.equal(backStep("teamspaces"), "email");
});

test("first step names the fields that are wrong", () => {
  const good = { name: "Acme", googleDomain: "@Acme.com", timezone: "Asia/Kolkata", language: "en" };
  assert.deepEqual([...firmErrors(good, ["en"])], []);
  assert.deepEqual([...firmErrors({ name: " ", googleDomain: "acme", timezone: "Mars/Base", language: "hi" }, ["en"])].sort(), ["googleDomain", "language", "name", "timezone"]);
});
