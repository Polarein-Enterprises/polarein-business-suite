import assert from "node:assert/strict";
import { test } from "node:test";
import { formatKeys, shortcutFor, SHORTCUTS } from "./shortcuts";

test("the shortcut map has no duplicates, per platform", () => {
  for (const mac of [true, false]) {
    const all = SHORTCUTS.flatMap((s) => ("alt" in s ? [s.keys, s.alt] : [s.keys])).map((k) => formatKeys(k, mac));
    assert.deepEqual(all.filter((k, i) => all.indexOf(k) !== i), [], mac ? "Mac" : "Windows/Linux");
  }
  const ids = SHORTCUTS.map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length);
});

test("keys format per platform", () => {
  assert.equal(formatKeys("Mod+Shift+L", true), "⌘⇧L");
  assert.equal(formatKeys("Mod+Shift+L", false), "Ctrl+Shift+L");
  assert.equal(formatKeys("Mod+Alt+P", true), "⌘⌥P");
});

const ev = (o: Partial<KeyboardEvent>) => ({ key: "", code: "", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...o });

test("key presses map to shortcuts with exact modifiers", () => {
  assert.equal(shortcutFor(ev({ key: "k", code: "KeyK", metaKey: true }), true), "palette");
  assert.equal(shortcutFor(ev({ key: "p", code: "KeyP", ctrlKey: true }), false), "palette");
  assert.equal(shortcutFor(ev({ key: "k", code: "KeyK", ctrlKey: true }), true), undefined, "Ctrl isn't ⌘ on a Mac");
  assert.equal(shortcutFor(ev({ key: "π", code: "KeyP", metaKey: true, altKey: true }), true), "present");
  assert.equal(shortcutFor(ev({ key: "L", code: "KeyL", metaKey: true, shiftKey: true }), true), "theme");
  assert.equal(shortcutFor(ev({ key: "l", code: "KeyL", metaKey: true }), true), "copyLink");
  assert.equal(shortcutFor(ev({ key: "[", code: "BracketLeft", metaKey: true }), true), "back");
  assert.equal(shortcutFor(ev({ key: "?", code: "Slash", shiftKey: true }), true), "shortcuts");
  assert.equal(shortcutFor(ev({ key: "/", code: "Slash" }), true), "slash");
});
