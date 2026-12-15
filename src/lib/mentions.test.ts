import assert from "node:assert/strict";
import { test } from "node:test";
import * as Y from "yjs";
import { personMentions } from "./mentions";

const A = "11111111-1111-4111-8111-111111111111", B = "22222222-2222-4222-8222-222222222222", ME = "33333333-3333-4333-8333-333333333333";

function mention(attrs: Record<string, string>) {
  const el = new Y.XmlElement("mention");
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

test("finds person mentions in the body and in comments, once per mention id", () => {
  const doc = new Y.Doc();
  const frag = doc.getXmlFragment("document-store");
  const group = new Y.XmlElement("blockGroup"), container = new Y.XmlElement("blockContainer"), para = new Y.XmlElement("paragraph");
  container.setAttribute("id", "b1");
  frag.insert(0, [group]);
  group.insert(0, [container]);
  container.insert(0, [para]);
  para.insert(0, [
    new Y.XmlText("hi "),
    mention({ kind: "user", id: A, label: "Ann", mid: "m1", by: ME }),
    mention({ kind: "user", id: A, label: "Ann", mid: "m1", by: ME }), // pasted copy: same id, no second notice
    mention({ kind: "page", id: B, label: "Spec", mid: "m2", by: ME }),
    mention({ kind: "date", id: "2026-12-14", label: "", mid: "m3", by: ME }),
    mention({ kind: "user", id: "not-a-uuid", label: "x", mid: "m4", by: ME }),
  ]);

  const threads = doc.getMap("threads");
  const thread = new Y.Map(), comments = new Y.Array(), c1 = new Y.Map(), c2 = new Y.Map();
  threads.set("t1", thread);
  thread.set("metadata", { blockId: "b1", quote: "hi" });
  thread.set("comments", comments);
  comments.push([c1, c2]);
  c1.set("userId", ME);
  c1.set("body", [{ type: "paragraph", content: [{ type: "text", text: "ping " }, { type: "mention", props: { kind: "user", id: B, label: "Bea", mid: "c1" } }], children: [] }]);
  c2.set("userId", ME);
  c2.set("deletedAt", 1);
  c2.set("body", [{ type: "paragraph", content: [{ type: "mention", props: { kind: "user", id: A, mid: "gone" } }] }]);

  assert.deepEqual(personMentions(doc), [
    { userId: A, mentionId: "m1", by: ME, inComment: false, blockId: "b1", text: "hi @Ann@Ann@Spec@x" },
    { userId: B, mentionId: "c1", by: ME, inComment: true, blockId: "b1", text: "ping @Bea" },
  ]);
});

test("an empty doc has no mentions", () => {
  assert.deepEqual(personMentions(new Y.Doc()), []);
});
