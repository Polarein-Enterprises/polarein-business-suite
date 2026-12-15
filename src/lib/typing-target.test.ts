import { test } from "node:test";
import assert from "node:assert/strict";
import { isTypingTarget } from "./typing-target";

test("isTypingTarget", () => {
  assert.equal(isTypingTarget({ tagName: "INPUT", type: "text" } as never), true);
  assert.equal(isTypingTarget({ tagName: "TEXTAREA" } as never), true);
  assert.equal(isTypingTarget({ tagName: "SELECT" } as never), true);
  assert.equal(isTypingTarget({ tagName: "DIV", isContentEditable: true } as never), true);
  assert.equal(isTypingTarget({ tagName: "INPUT", type: "checkbox" } as never), false);
  assert.equal(isTypingTarget({ tagName: "BUTTON" } as never), false);
  assert.equal(isTypingTarget(null), false);
});
