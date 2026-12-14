import assert from "node:assert/strict";
import { test } from "node:test";
import { DefaultThreadStoreAuth } from "@blocknote/core/comments";
import { YjsThreadStore } from "@blocknote/core/yjs";
import * as Y from "yjs";
import { threadsOf, visitorName } from "./threads";

test("threads written by BlockNote's YjsThreadStore read back as plain text, without deleted ones", async () => {
  const doc = new Y.Doc();
  const store = new YjsThreadStore("visitor:Ann", doc.getMap("threads"), new DefaultThreadStoreAuth("visitor:Ann", "editor"));
  const body = [{ type: "paragraph", content: [{ type: "text", text: "Hi ", styles: {} }, { type: "mention", props: { label: "Bo" } }] }];
  const t = await store.createThread({ initialComment: { body }, metadata: { blockId: "b1", quote: "q" } });
  await store.resolveThread({ threadId: t.id });
  const gone = await store.createThread({ initialComment: { body } });
  await store.deleteThread({ threadId: gone.id });
  const [only, ...rest] = threadsOf(Y.encodeStateAsUpdate(doc));
  assert.equal(rest.length, 0);
  assert.equal(only.resolved, true);
  assert.equal(only.metadata?.blockId, "b1");
  assert.equal(only.comments[0].text, "Hi @Bo");
  assert.equal(visitorName(only.comments[0].userId), "Ann");
  assert.deepEqual(threadsOf(null), []);
});
