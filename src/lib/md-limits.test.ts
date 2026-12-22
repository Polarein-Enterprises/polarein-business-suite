import assert from "node:assert/strict";
import { test } from "node:test";
import { markdownRefusal, markdownZipRefusal } from "./md-limits";
import { splitTitle } from "./md-tree";

const sentence = "The team agreed to review the **quarterly plan** and send [the notes](https://example.com/n) before Friday. ";
const page = `## A heading\n\n${sentence.repeat(5)}\n\n${sentence.repeat(5)}\n\n- one\n- two\n- three\n\n${sentence.repeat(5)}\n\n${sentence.repeat(3)}\n\n| A | B |\n|-|-|\n| 1 | 2 |\n\n`;

test("a document of 300 pages passes", () => {
  assert.equal(markdownRefusal(page.repeat(300)), null);
});

test("each shape that costs more than a few seconds is refused with the limit in the sentence", () => {
  const cases: [string, string, RegExp][] = [
    ["characters", "word ".repeat(150_000), /700,000 characters/],
    ["lines", "- item\n".repeat(6001), /6,000 lines/],
    ["table", "|a|b|c|d|e|f|\n".repeat(1500), /10,000 table cells/],
    ["quotes", `${">".repeat(33)} x`, /32 levels/],
    ["list depth", `${" ".repeat(130)}- x`, /32 levels/],
    ["brackets", "[".repeat(5001), /5,000 formatting marks/],
    ["emphasis", "*a **".repeat(2000), /5,000 formatting marks/],
    ["many marked paragraphs", `${"_a ".repeat(4900)}\n\n`.repeat(3), /5,000 formatting marks/],
    ["html", "<b>".repeat(1501), /1,500 HTML tags/],
    ["www chain", "www.a.".repeat(21), /20 web addresses/],
    ["spaces", `a${" ".repeat(1001)}b`, /1,000 spaces/],
  ];
  for (const [name, md, says] of cases) assert.match(markdownRefusal(md) ?? "(passed)", says, name);
});

test("ordinary links, indented code and short addresses pass", () => {
  assert.equal(markdownRefusal("see www.example.com and http://www.example.org/a today\n".repeat(500)), null);
  assert.equal(markdownRefusal("```\n" + " ".repeat(200) + "x = 1\n```"), null);
});

test("a zip has a total on top of the per-file limit, and names the file", () => {
  assert.equal(markdownZipRefusal([{ title: "A", markdown: page.repeat(100) }]), null);
  assert.match(markdownZipRefusal([{ title: "A", markdown: "x" }, { title: "Big", markdown: "- i\n".repeat(6001) }]) ?? "", /^“Big”: .*6,000 lines/);
  assert.match(markdownZipRefusal(Array.from({ length: 5 }, (_, i) => ({ title: `p${i}`, markdown: "word ".repeat(130_000) }))) ?? "", /3,000,000 characters/);
  assert.match(markdownZipRefusal(Array.from({ length: 6 }, (_, i) => ({ title: `p${i}`, markdown: "- i\n".repeat(5500) }))) ?? "", /30,000 lines/);
});

test("a title line full of spaces does not stall the title reader", () => {
  const t = performance.now();
  assert.equal(splitTitle("f", `# a${" ".repeat(20_000)}b\nbody`).markdown, "body");
  assert.ok(performance.now() - t < 500);
  assert.deepEqual(splitTitle("f", "# Title ##\n\nx"), { title: "Title", markdown: "x" });
  assert.deepEqual(splitTitle("f", "\n\n#  C#  \nx"), { title: "C", markdown: "x" });
  assert.deepEqual(splitTitle("file", "# \nx"), { title: "file", markdown: "# \nx" });
});
