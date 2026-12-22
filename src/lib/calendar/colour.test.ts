import assert from "node:assert/strict";
import { test } from "node:test";
import { nearestTagColour } from "./colour";

test("nearestTagColour: Google's palette lands on the right tag colour", () => {
  assert.equal(nearestTagColour("#4285F4"), "blue");
  assert.equal(nearestTagColour("#D50000"), "red");
  assert.equal(nearestTagColour("#33B679"), "green");
  assert.equal(nearestTagColour("#F6BF26"), "amber");
  assert.equal(nearestTagColour("#8E24AA"), "purple");
  assert.equal(nearestTagColour("#E67C73"), "red");
  assert.equal(nearestTagColour("#616161"), "gray");
  assert.equal(nearestTagColour("#039BE5"), "blue");
  assert.equal(nearestTagColour("not a colour"), "blue");
});
