import assert from "node:assert/strict";
import { test } from "node:test";
import { shouldEditOnDblClick } from "./dblclick-edit";

const el = (o: Record<string, unknown> = {}, hit = false) => ({ closest: () => (hit ? {} : null), ...o });

test("shouldEditOnDblClick", () => {
  assert.equal(shouldEditOnDblClick(el({ tagName: "P" })), true);
  assert.equal(shouldEditOnDblClick(el({ tagName: "TEXTAREA", readOnly: true })), true); // the read-only title
  assert.equal(shouldEditOnDblClick(el({ tagName: "SPAN" }, true)), false); // link, button, menu
  assert.equal(shouldEditOnDblClick(el({ tagName: "INPUT" })), false);
  assert.equal(shouldEditOnDblClick(el({ tagName: "DIV", isContentEditable: true })), false);
  assert.equal(shouldEditOnDblClick(null), false);
});
