import assert from "node:assert/strict";
import { test } from "node:test";
import { isFileUrl, isIconEmojiValue, parseTeamspaceIcon } from "./teamspace-icon";

const url = "/api/files/0b8c3f5e-1d2a-4c6b-9e7f-112233445566";

test("an uploaded image wins over the emoji", () => {
  assert.deepEqual(parseTeamspaceIcon("🚀", url), { kind: "image", url });
  assert.deepEqual(parseTeamspaceIcon("icon:rocket", null), { kind: "icon", name: "rocket" });
  assert.deepEqual(parseTeamspaceIcon("🚀", null), { kind: "emoji", emoji: "🚀" });
  assert.equal(parseTeamspaceIcon(null, null), null);
  assert.equal(parseTeamspaceIcon("icon:nope"), null);
  // A bad URL falls back to the emoji.
  assert.deepEqual(parseTeamspaceIcon("🚀", "https://evil.example/x.png"), { kind: "emoji", emoji: "🚀" });
});

test("only internal /api/files/<uuid> paths are image icons", () => {
  assert.ok(isFileUrl(url));
  for (const bad of ["https://example.com/a.png", "/api/files/123", `${url}/x`, `//evil.example${url}`, `${url}?x=1`, "javascript:alert(1)"]) assert.equal(isFileUrl(bad), false, bad);
});

test("icon_emoji accepts emoji and known icon names only", () => {
  assert.ok(isIconEmojiValue("🏢"));
  assert.ok(isIconEmojiValue("icon:briefcase"));
  assert.equal(isIconEmojiValue("icon:unknown"), false);
  assert.equal(isIconEmojiValue("<img>"), false);
  assert.equal(isIconEmojiValue(""), false);
  assert.equal(isIconEmojiValue("x".repeat(17)), false);
});
