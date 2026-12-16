import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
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

test("filled-accent elements never take grey/ink text; button colour sits in a cascade layer", () => {
  const g = css("globals.css");
  assert.match(g, /@layer base \{\s*button,[^}]*color: inherit;/, "colour: inherit must be in @layer base so utilities beat it");
  const walk = (d: URL): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(new URL(`${e.name}/`, d)) : /\.tsx$/.test(e.name) ? [new URL(e.name, d).pathname] : []));
  for (const f of walk(new URL("../components/", import.meta.url))) {
    for (const [i, line] of readFileSync(f, "utf8").split("\n").entries()) {
      for (const str of line.match(/"[^"]*"|`[^`]*`/g) ?? []) {
        if (/(?<![-\w:])bg-(accent|danger|success)(?![-\w])/.test(str) && /(?<![-\w:])text-ink(-\d)?(?![-\w])/.test(str)) assert.fail(`${f}:${i + 1} bg-accent with text-ink*`);
        if (/(?<![-\w:])bg-(danger|success)(?![-\w])/.test(str) && /(?<![-\w:])text-white(?![-\w])/.test(str)) assert.fail(`${f}:${i + 1} white text on bg-danger/success (3:1 only): use bg-danger-fill`);
      }
    }
  }
});
