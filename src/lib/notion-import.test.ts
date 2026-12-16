import assert from "node:assert/strict";
import { test } from "node:test";
import { notionToMarkdown, parseExportFile } from "./notion-import";

test("parseExportFile reads front matter and keeps the body as is", () => {
  const p = parseExportFile("---\nid: 96f5174a-eb24-41b4-8138-6a3f85774330\nparent: root\nkind: page\ntitle: A: B\nicon: 🧭\n---\n## Hi\n")!;
  assert.equal(p.id, "96f5174aeb2441b481386a3f85774330");
  assert.equal(p.parent, null);
  assert.equal(p.title, "A: B");
  assert.equal(p.body, "## Hi\n");
  assert.equal(parseExportFile("no front matter"), null);
});

test("notionToMarkdown rewrites tags and links to imported pages", () => {
  const link = (id: string) => (id === "c2eb04d2284f41cbb607778991fe0fbd" ? "/p/new" : null);
  const md = notionToMarkdown(
    '<callout icon="🧭" color="blue_bg">\nOne centre.\n</callout>\n<ul>\n<li><b>Run:</b> <mention url="https://app.notion.com/p/c2eb04d2284f41cbb607778991fe0fbd">Run-OS</mention></li>\n</ul>\n<table><tr><td>A</td><td>B</td></tr><tr><td>1</td><td>2</td></tr></table>\n<page url="https://app.notion.com/p/b04fbb849ff346c9ad284483e3bc249c">\nDictionary\n</page>',
    link,
  );
  assert.match(md, /^> 🧭 One centre\./);
  assert.match(md, /- \*\*Run:\*\* \[Run-OS\]\(\/p\/new\)/);
  assert.match(md, /\| A \| B \|\n\| --- \| --- \|\n\| 1 \| 2 \|/);
  assert.match(md, /^📄 Dictionary$/m);
  assert.doesNotMatch(md, /<[a-z]/);
});

test("notionToMarkdown keeps date tags' dates", () => {
  assert.equal(notionToMarkdown('Due <date start="2026-10-23" /> and <date start="2026-11-01" end="2026-11-03"/>.', () => null), "Due 2026-10-23 and 2026-11-01 → 2026-11-03.");
});

test("notionToMarkdown turns unimported Notion links into plain text", () => {
  const link = (id: string) => (id === "c2eb04d2284f41cbb607778991fe0fbd" ? "/p/new" : null);
  const n = "https://app.notion.com/p/40c42776e02c4119bfe4ebb7872ee1d7";
  // The self-closing mention comes before a paired one: it must not swallow the text in between.
  const md = notionToMarkdown(
    `<mention url="${n}">Rohit</mention>, <mention url="${n}" />, <mention url="${n}" title="Tracker"/>.\n\n## Heading\n\n<mention url="${n}">Later</mention> see ${n} and [site](https://example.com/x) and [Run](https://www.notion.so/c2eb04d2284f41cbb607778991fe0fbd) and [${n}](${n})`,
    link,
  );
  assert.match(md, /^Rohit, , Tracker\./);
  assert.match(md, /^## Heading$/m);
  assert.match(md, /^Later see {2}and \[site\]\(https:\/\/example\.com\/x\) and \[Run\]\(\/p\/new\) and$/m);
  assert.doesNotMatch(md, /notion/);
});

test("notionToMarkdown drops table columns whose body cells are all empty", () => {
  const md = notionToMarkdown(
    "| Task | Priority | Module | Due |\n| --- | --- | --- | --- |\n| Ship a\\|b |  | CDN | 2026-10-19 |\n| Test |  |  | 2026-10-21 |\n\n<table><tr><th>A</th><th>Empty</th><th>B</th></tr><tr><td>1</td><td> </td><td>2</td></tr></table>\n\n| Only | Header |\n| --- | --- |",
    () => null,
  );
  assert.match(md, /^\| Task \| Module \| Due \|\n\| --- \| --- \| --- \|\n\| Ship a\\\|b \| CDN \| 2026-10-19 \|\n\| Test \|  \| 2026-10-21 \|$/m);
  assert.match(md, /^\| A \| B \|\n\| --- \| --- \|\n\| 1 \| 2 \|$/m);
  assert.match(md, /^\| Only \| Header \|\n\| --- \| --- \|$/m);
});

import { parseCsv } from "./notion-import";

test("parseCsv reads quotes, doubled quotes and CRLF", () => {
  assert.deepEqual(parseCsv('\ufeffa,b\r\n"x, y","say ""hi"""\r\n\r\n'), [["a", "b"], ["x, y", 'say "hi"']]);
});
