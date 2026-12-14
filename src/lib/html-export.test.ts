/* 5B HTML export: content is escaped, nothing can run, custom blocks have readable fallbacks, and the zip holds the images. */
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { Worker } from "node:worker_threads";
import { cleanHtml, fileIdsIn, htmlTreeToFiles, type HtmlPage } from "./html-export";
import { readZip, makeZip } from "./zip";

const IMG = "33333333-3333-4333-8333-333333333333";
const ROOT = "11111111-1111-4111-8111-111111111111";
const KID = "22222222-2222-4222-8222-222222222222";
const text = (b: Uint8Array) => new TextDecoder().decode(b);

/** The real converter (server/blocknote-worker.mjs): blocks -> Yjs -> HTML, as the export route runs it. */
async function toHTML(blocks: unknown[]): Promise<string> {
  const w = new Worker(path.join(process.cwd(), "server", "blocknote-worker.mjs"));
  const call = (id: number, op: string, arg: unknown) =>
    new Promise<unknown>((resolve, reject) => {
      const on = (m: { id: number; result?: unknown; error?: string }) => {
        if (m.id !== id) return;
        w.off("message", on);
        if (m.error !== undefined) reject(new Error(m.error));
        else resolve(m.result);
      };
      w.on("message", on);
      w.postMessage({ id, op, arg });
    });
  try {
    return (await call(2, "stateToHTML", await call(1, "blocksToState", blocks))) as string;
  } finally {
    await w.terminate();
  }
}

test("page content and titles are escaped; custom blocks come out as readable fallbacks", async () => {
  const html = await toHTML([
    { type: "paragraph", content: [{ type: "text", text: `<script>alert("x")</script> & <img src=x onerror=alert(1)>`, styles: {} }] },
    { type: "callout", props: { icon: "💡" }, content: "Heads <b>up</b>" },
    { type: "columnList", children: [{ type: "column", children: [{ type: "paragraph", content: "Left" }] }, { type: "column", children: [{ type: "paragraph", content: "Right" }] }] },
    { type: "board", props: { items: JSON.stringify([{ id: "a", kind: "text", text: "note <x>" }, { id: "b", kind: "file", url: "javascript:alert(1)", name: "bad" }]) } },
    { type: "embed", props: { url: "https://www.youtube.com/watch?v=abc", title: "A <video>" } },
    { type: "component", props: { kind: "chart" } },
  ]);
  const [page] = htmlTreeToFiles([{ key: ROOT, parent: null, title: `Q3 <script>alert(1)</script> "plan"`, icon: null, cover: null, html }], [], "https://pbs.test");
  const doc = text(page.data);
  assert.equal(page.name, "Q3 -script-alert(1)--script- -plan-.html");
  assert.ok(!/<script/i.test(doc), "no script element anywhere");
  assert.ok(!/javascript:/i.test(doc.replace(/data-items="[^"]*"/g, "")), "no javascript: URL outside inert data attributes");
  assert.ok(!/<[a-z][^>]*\sonerror=/i.test(doc), "no handler attribute on a real tag");
  assert.match(doc, /<title>Q3 &lt;script&gt;alert\(1\)&lt;\/script&gt; &quot;plan&quot;<\/title>/);
  assert.match(doc, /&lt;script&gt;alert\("x"\)&lt;\/script&gt; &amp; &lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(doc, /<blockquote data-callout[^>]*><span data-pbs-callout-icon="">💡<\/span> <span[^>]*>Heads &lt;b&gt;up&lt;\/b&gt;<\/span><\/blockquote>/);
  assert.match(doc, /<div class="pbs-columns"><div class="pbs-column"[^>]*><p[^>]*>Left<\/p><\/div><div class="pbs-column"/);
  assert.match(doc, /<p>note &lt;x&gt;<\/p>/);
  assert.match(doc, /<figure data-pbs-video=""[^>]*><a href="https:\/\/www.youtube.com\/watch\?v=abc"[^>]*>.*<figcaption>A &lt;video&gt;<\/figcaption>/);
  assert.match(doc, /Chart: a live component/);
  assert.match(doc, /Content-Security-Policy" content="default-src 'none'/);
});

test("cleanHtml drops what could run and keeps safe links", () => {
  const out = cleanHtml(
    `<a href="javascript:alert(1)">a</a><a href=" java\tscript:x">b</a><a href="&#106;avascript:x">c</a><img src="x.png" onerror="alert(1)"><iframe src="https://x"></iframe><a href="https://ok.test/?a=1&amp;b=2">d</a><a href="#top">e</a><a href="mailto:a@b.test">f</a>`,
  );
  assert.equal(out, `<a>a</a><a>b</a><a>c</a><img src="x.png"></iframe><a href="https://ok.test/?a=1&amp;b=2">d</a><a href="#top">e</a><a href="mailto:a@b.test">f</a>`);
});

test("the zip holds the images, linked relatively from every depth, and links between pages stay inside", () => {
  const pages: HtmlPage[] = [
    { key: ROOT, parent: null, title: "Home", icon: "🏠", cover: `/api/files/${IMG}`, html: `<p><a href="/p/${KID}">Child</a> <a href="/p/99999999-9999-4999-8999-999999999999">Elsewhere</a></p>` },
    { key: KID, parent: ROOT, title: "Child", icon: null, cover: null, html: `<img src="/api/files/${IMG}" alt="pic"><a href="/p/${ROOT}">Up</a>` },
  ];
  assert.deepEqual(fileIdsIn(pages.map((p) => p.html + (p.cover ?? "")).join("")), [IMG]); // page links aren't files
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  const zip = readZip(makeZip(htmlTreeToFiles(pages, [{ id: IMG, name: "My photo.png", data: png }], "https://pbs.test")));
  const by = new Map(zip.map((e) => [e.name, e.data]));
  assert.deepEqual([...by.keys()], ["Home.html", "Home/Child.html", `assets/${IMG}/My photo.png`]);
  assert.deepEqual(by.get(`assets/${IMG}/My photo.png`), png);
  const home = text(by.get("Home.html")!);
  const child = text(by.get("Home/Child.html")!);
  assert.match(home, new RegExp(`<img class="cover" src="assets/${IMG}/My%20photo.png"`));
  assert.match(home, /<h1>🏠 Home<\/h1>/);
  assert.match(home, /href="Home\/Child.html">Child/);
  assert.match(home, /href="https:\/\/pbs.test\/p\/99999999-9999-4999-8999-999999999999">Elsewhere/);
  assert.match(child, new RegExp(`<img src="../assets/${IMG}/My%20photo.png" alt="pic">`));
  assert.match(child, /href="..\/Home.html">Up/);
});
