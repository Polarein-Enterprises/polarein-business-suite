/* H4: regex functions in formulas run on the server; evil patterns are refused fast, normal ones still work, and nothing accepted is slow. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { badPattern } from "./functions";
import { FUNCS } from "./index";

const run = (name: string, ...args: string[]) => (FUNCS[name].impl as (a: string[]) => unknown)(args);
const EVIL = ["^(a|a)+$", "(a+)+$", "(a*)*b", "(a|aa)+$", "(.*a){12}x", "(a?)*$", "(\\w+\\s?)*$", "(x+x+)+y", "a**", "(a)\\1+", "(?<=a)b", "(?<!a)b", "\\d+\\d+\\d+\\d+x", "(?:a|b)*c", "x".repeat(201)];
const GOOD = ["\\d+", "^[A-Z]{2}-\\d{3}$", "(foo|bar)", "\\w+@\\w+\\.com", "^(\\w+)=\\d+$", "a+?b", "(?:foo)bar", "(?<year>\\d{4})-\\d{2}", "[a-z]+(\\d)", "colou?r", "[+*?]+", "\\(a+\\)"];

test("evil patterns are refused quickly", () => {
  const t0 = performance.now();
  for (const p of EVIL) assert.ok(badPattern(p), p);
  assert.throws(() => run("test", "a".repeat(32) + "!", "^(a|a)+$"), /run forever|repeats/);
  assert.ok(performance.now() - t0 < 50);
});

test("common patterns still work", () => {
  for (const p of GOOD) assert.equal(badPattern(p), null, p);
  assert.equal(run("test", "AB-123", "^[A-Z]{2}-\\d{3}$"), true);
  assert.equal(run("test", "a bar b", "(foo|bar)"), true);
  assert.equal(run("test", "me@site.com", "\\w+@\\w+\\.com"), true);
  assert.equal(run("replace", "a1b22", "\\d+", "#"), "a#b22");
  assert.equal(run("replaceAll", "a1b22", "\\d+", "#"), "a#b#");
});

test("long text is refused for every pattern function", () => {
  for (const fn of ["test", "match"]) assert.throws(() => run(fn, "a".repeat(201), "a"), /Text too long for a pattern/);
  for (const fn of ["replace", "replaceAll"]) assert.throws(() => run(fn, "a".repeat(201), "a", "b"), /Text too long for a pattern/);
  assert.equal(run("test", "a".repeat(200), "^a+$"), true);
});

/** Milliseconds of CPU this test file's own process has used: a busy machine stretches the clock, not this. */
const cpu = () => { const u = process.cpuUsage(); return (u.user + u.system) / 1000; };
test("fuzz: no accepted short pattern is slow on adversarial text", () => {
  let seed = 7;
  const rnd = (n: number) => ((seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff), (seed >>> 8) % n);
  const atoms = ["a", "b", ".", "\\w", "\\d", "\\s", "[ab]", "[^a]", "(a|b)", "(ab)", "(?:a|aa)", "(a+)", "x"];
  const quants = ["", "", "*", "+", "?", "{2,}", "{1,3}", "*?"];
  const texts = ["a".repeat(200), "a".repeat(199) + "!", "ab".repeat(100), " ".repeat(200) + "x", "a1 ".repeat(66) + "!", "1".repeat(200)];
  let accepted = 0;
  let slowest = 0;
  for (let n = 0; n < 2000; n++) {
    let p = Array.from({ length: 1 + rnd(7) }, () => atoms[rnd(atoms.length)] + quants[rnd(quants.length)]).join("");
    if (rnd(3) === 0) p = `^${p}$`;
    if (badPattern(p)) continue;
    accepted++;
    const r = new RegExp(p);
    for (const t of texts) {
      const took = () => { const t0 = cpu(); r.test(t); return cpu() - t0; };
      // The first run also pays for the engine compiling the pattern (25 ms and more here, 4 ms after); a slow pattern is slow again.
      let ms = took();
      if (ms >= 50) ms = took();
      slowest = Math.max(slowest, ms);
      assert.ok(ms < 50, `${p} took ${ms.toFixed(0)} ms`);
    }
  }
  assert.ok(accepted > 100, `only ${accepted} accepted`);
  console.log(`fuzz: ${accepted} accepted patterns, slowest ${slowest.toFixed(1)} ms`);
});
