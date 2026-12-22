/* The page converter's public entry points clean what BlockNote's exporters copy from page content (H2: javascript: hrefs/srcs). */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createRequire } from "node:module";

// "server-only" throws outside Next; stub it as the other server tests do.
const req = createRequire(import.meta.url);
const so = req.resolve("server-only");
req.cache[so] = { id: so, filename: so, loaded: true, exports: {} } as never;

after(() => void (globalThis as { pbsBlocknote?: { worker: { terminate: () => unknown } } }).pbsBlocknote?.worker.terminate());
const bad = async (blocks: unknown[]) => (await import("./blocknote")).blocksToState(blocks as never);
const BLOCKS = [
  { type: "paragraph", content: [{ type: "link", href: "javascript:alert(document.domain)", content: [{ type: "text", text: "click", styles: {} }] }] },
  { type: "video", props: { url: "javascript:alert(1)" } },
  { type: "file", props: { url: "javascript:alert(2)", name: "f" } },
  { type: "image", props: { url: "javascript:alert(3)" } },
  { type: "audio", props: { url: "data:text/html,<script>alert(4)</script>" } },
  { type: "paragraph", content: [{ type: "link", href: "https://example.com/ok", content: [{ type: "text", text: "fine", styles: {} }] }] },
  { type: "image", props: { url: "/api/files/0f8fad5b-d9cb-469f-a165-70867728950e", name: "pic" } },
];

test("stateToHTML and stateToBlocksHTML drop javascript:/data: URLs and keep good ones", async () => {
  const { stateToBlocksHTML, stateToHTML } = await import("./blocknote");
  const state = await bad(BLOCKS);
  const html = await stateToHTML(state);
  const blocks = (await stateToBlocksHTML(state)).map((b) => b.html).join("\n");
  for (const out of [html, blocks]) {
    // data-url is an inert copy of the stored value; what must be gone is any live href/src.
    assert.ok(!/\s(href|src|poster|data)="\s*(javascript|data|vbscript):|<script/i.test(out), out);
    assert.match(out, /href="https:\/\/example\.com\/ok"/);
    assert.match(out, /\/api\/files\/0f8fad5b-d9cb-469f-a165-70867728950e/);
  }
});
