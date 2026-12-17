import assert from "node:assert/strict";
import { test } from "node:test";
import { applyMention, atQuery, matchPeople, mentionParts } from "./at-mention";

test("@ opens the picker at a word start, not inside an email", () => {
  assert.deepEqual(atQuery("@", 1), { start: 0, query: "" });
  assert.deepEqual(atQuery("ask @am", 7), { start: 4, query: "am" });
  assert.deepEqual(atQuery("(@Aman Ra", 9), { start: 1, query: "Aman Ra" });
  assert.equal(atQuery("a@b.com", 7), null);
  assert.equal(atQuery("a@", 2), null);
  assert.equal(atQuery("mail me @ home", 14), null);
  assert.equal(atQuery("@one two three four", 19), null);
  assert.equal(atQuery("no at here", 5), null);
  assert.deepEqual(atQuery("@am later", 3), { start: 0, query: "am" }); // caret inside the text
});

test("people match by name or email, accents ignored", () => {
  const people = [{ id: "1", name: "Aman Raj", email: "aman@x.test" }, { id: "2", name: "Zoë", email: "z@x.test" }];
  assert.deepEqual(matchPeople(people, "").map((p) => p.id), ["1", "2"]);
  assert.deepEqual(matchPeople(people, "zoe").map((p) => p.id), ["2"]);
  assert.deepEqual(matchPeople(people, "aman@").map((p) => p.id), ["1"]);
  assert.deepEqual(matchPeople(people, "nobody"), []);
});

test("picking writes @Name and a space", () => {
  assert.deepEqual(applyMention("ask @am", 4, 7, "Aman Raj"), { text: "ask @Aman Raj ", caret: 14 });
  assert.deepEqual(applyMention("@am later", 0, 3, "Aman Raj"), { text: "@Aman Raj later", caret: 10 });
});

test("known names show as mentions, the rest stays text", () => {
  const names = ["Aman", "Aman Raj"];
  assert.deepEqual(mentionParts("ask @Aman Raj today", names), [{ text: "ask ", mention: false }, { text: "@Aman Raj", mention: true }, { text: " today", mention: false }]);
  assert.deepEqual(mentionParts("@Amanda and x@Aman", names), [{ text: "@Amanda and x@Aman", mention: false }]);
  assert.deepEqual(mentionParts("plain", names), [{ text: "plain", mention: false }]);
  assert.deepEqual(mentionParts("@Aman", names), [{ text: "@Aman", mention: true }]);
});
