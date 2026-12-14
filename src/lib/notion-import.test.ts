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
  assert.match(md, /📄 \[Dictionary\]\(https:\/\/app\.notion\.com\/p\/b04fbb849ff346c9ad284483e3bc249c\)/);
  assert.doesNotMatch(md, /<[a-z]/);
});
