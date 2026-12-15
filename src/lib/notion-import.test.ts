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

/* 5B: Notion export zip planned for the in-app import. */
import { FILE_TOKEN, isNotionExport, PAGE_TOKEN, parseCsv, planNotionImport } from "./notion-import";

const enc = (s: string) => new TextEncoder().encode(s);
const H = (n: number) => String(n).repeat(32).slice(0, 32);
const notionZip = [
  { name: `Export/Home ${H(1)}.md`, data: enc(`# Home\n\nIntro ![shot](Home%20${H(1)}/shot.png)\n\n[Zeta](Home%20${H(1)}/Zeta%20${H(2)}.md)\n\n[Alpha](Home%20${H(1)}/Alpha%20${H(3)}.md)\n\n[Job Applications](Home%20${H(1)}/Job%20Applications%20${H(4)}.csv)`) },
  { name: `Export/Home ${H(1)}/shot.png`, data: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) },
  { name: `Export/Home ${H(1)}/Zeta ${H(2)}.md`, data: enc(`# Zeta\n\nBack to [Home](../Home%20${H(1)}.md)`) },
  { name: `Export/Home ${H(1)}/Alpha ${H(3)}.md`, data: enc(`# Alpha\n\nA`) },
  { name: `Export/Home ${H(1)}/Job Applications ${H(4)}.csv`, data: enc(`Name,Email\nRavi,r@x.test\n`) },
  { name: `Export/Home ${H(1)}/Job Applications ${H(4)}_all.csv`, data: enc(`﻿Name,Email\nRavi,r@x.test\nSita,s@x.test\n`) },
  { name: `Export/Home ${H(1)}/Job Applications ${H(4)}/Ravi ${H(5)}.md`, data: enc(`# Ravi\n\nEmail: r@x.test`) },
  { name: `Export/Home ${H(1)}/Books ${H(6)}.csv`, data: enc(`Name,Notes\n"Dune","Sand, ""spice"""\n`) },
  { name: "__MACOSX/._x", data: enc("") },
];

test("a Notion export is told apart from plain Markdown", () => {
  assert.equal(isNotionExport(notionZip), true);
  assert.equal(isNotionExport([{ name: "Notes/Plan.md", data: enc("# Plan") }]), false);
});

test("parseCsv reads quotes, doubled quotes and CRLF", () => {
  assert.deepEqual(parseCsv('﻿a,b\r\n"x, y","say ""hi"""\r\n\r\n'), [["a", "b"], ["x, y", 'say "hi"']]);
});

test("Notion zip: pages nest, siblings keep the parent's order, images become file tokens, personal tables stay out", () => {
  const plan = planNotionImport(notionZip, null);
  assert.deepEqual(plan.tables.map((t) => [t.title, t.rows, t.personal]), [["Books", 1, false], ["Job Applications", 2, true]]);
  assert.deepEqual(plan.skipped, ["Job Applications"]);
  assert.deepEqual(plan.pages.map((p) => p.title), ["Home", "Zeta", "Alpha", "Books"]);
  const home = plan.pages[0];
  const ref = (t: string) => plan.pages.find((p) => p.title === t)!.ref;
  assert.equal(home.parent, null);
  assert.ok(plan.pages.slice(1).every((p) => p.parent === home.key));
  assert.deepEqual(plan.files, [`Export/Home ${H(1)}/shot.png`]);
  assert.match(home.markdown, new RegExp(`!\\[shot\\]\\(${FILE_TOKEN}0/\\)`));
  assert.match(home.markdown, new RegExp(`\\[Zeta\\]\\(${PAGE_TOKEN}${ref("Zeta")}/\\)`));
  assert.match(home.markdown, /^Job Applications$/m); // a link to a table left out keeps only its text
  assert.match(plan.pages.find((p) => p.title === "Zeta")!.markdown, new RegExp(`\\[Home\\]\\(${PAGE_TOKEN}${home.ref}/\\)`));
  assert.match(plan.pages.find((p) => p.title === "Books")!.markdown, /\| Dune \| Sand, "spice" \|/);
  assert.ok(!plan.pages.some((p) => p.title === "Ravi"));
});

test("Notion zip: a personal table ticked in comes with its rows", () => {
  const plan = planNotionImport(notionZip, [`Export/Home ${H(1)}/Job Applications ${H(4)}`]);
  assert.deepEqual(plan.skipped, ["Books"]);
  const jobs = plan.pages.find((p) => p.title === "Job Applications")!;
  assert.equal(plan.pages.find((p) => p.title === "Ravi")!.parent, jobs.key);
  assert.match(jobs.markdown, /\| Sita \| s@x.test \|/);
});

test("front-matter export: databases that look personal are left out with their rows", () => {
  const file = (id: string, parent: string, kind: string, title: string, body = "") => ({ name: `hq/${id}.md`, data: enc(`---\nid: ${id}\nparent: ${parent}\nkind: ${kind}\ntitle: ${title}\n---\n${body}`) });
  const plan = planNotionImport([file(H(1), "root", "page", "HQ", `<page url="https://www.notion.so/${H(2)}">Website Enquiries</page>`), file(H(2), H(1), "database", "Website Enquiries"), file(H(3), H(2), "page", "Enquiry 1")], null);
  assert.deepEqual(plan.pages.map((p) => p.title), ["HQ"]);
  assert.deepEqual(plan.skipped, ["Website Enquiries"]);
});
