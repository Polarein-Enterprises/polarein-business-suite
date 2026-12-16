import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const css = (f: string) => readFileSync(new URL(`../app/${f}`, import.meta.url), "utf8");

test("app chrome uses the system font stack, no bundled UI face", () => {
  assert.match(css("globals.css"), /--font-sans: -apple-system, BlinkMacSystemFont, "SF Pro Text"/);
});

test("effects.css stays flat: no gradients, glows, sheens or grain", () => {
  const e = css("effects.css").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(e, /gradient|glow|sheen|grain|noise/i);
});

test("radius scale is 5 / 8 / 12 / 14", () => {
  const g = css("globals.css");
  for (const r of ["--radius-xs: 5px", "--radius-sm: 8px", "--radius-md: 12px", "--radius-lg: 14px"]) assert.ok(g.includes(r), r);
});
