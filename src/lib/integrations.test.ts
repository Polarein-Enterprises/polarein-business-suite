import assert from "node:assert/strict";
import test from "node:test";
import { hintOf, isPlatform, jitsiRoom, jitsiUrl, maskedHint, PROVIDERS } from "./integrations";

test("Jitsi link: unguessable 18-character room on meet.jit.si or the configured server", () => {
  const a = jitsiUrl(null);
  assert.match(a, /^https:\/\/meet\.jit\.si\/[a-z0-9]{18}$/);
  assert.notEqual(a, jitsiUrl(null));
  assert.match(jitsiUrl("https://jitsi.example.com/"), /^https:\/\/jitsi\.example\.com\/[a-z0-9]{18}$/);
  assert.match(jitsiUrl("https://example.com/meet"), /^https:\/\/example\.com\/meet\/[a-z0-9]{18}$/);
  assert.match(jitsiUrl("http://insecure.example.com"), /^https:\/\/meet\.jit\.si\//, "plain http falls back");
  assert.match(jitsiUrl("javascript:alert(1)"), /^https:\/\/meet\.jit\.si\//);
  assert.equal(jitsiRoom().length, 18);
  assert.equal(new Set(Array.from({ length: 200 }, () => jitsiRoom())).size, 200);
});

test("platform ids and the key screen's providers", () => {
  assert.ok(isPlatform("google_meet") && isPlatform("jitsi") && !isPlatform("none") && !isPlatform("skype"));
  for (const id of ["anthropic", "google", "zoom", "microsoft", "jitsi"]) assert.ok(PROVIDERS.some((p) => p.id === id), id);
  for (const id of ["deepgram", "sarvam", "voice_embed"]) assert.ok(!PROVIDERS.some((p) => p.id === id), `${id} is gone (speech is local)`);
});

test("masking shows the last 4 only for values long enough not to give them away", () => {
  assert.equal(hintOf("sk-ant-abcdef1234"), "1234");
  assert.equal(hintOf("short"), "");
  assert.equal(maskedHint("1234"), "••••1234");
  assert.equal(maskedHint(""), "••••");
});
