/*
 * 7.8 phase 1: deny by default for the new surfaces. Plain unit test: no database. Passes while no 7.8 file exists and keeps working
 * as they are added. Every exported function of a 7.8 "use server" file, and every 7.8 route file, calls a gate (require*, assert*,
 * getCurrentUser, getSignedInUser, orgPageUser) or says why it is open with `// gate: public (<why>)`. A new gate name goes in GATES;
 * a new 7.8 path goes in GENERAL (test-support/general-paths.ts).
 */
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { isGeneral } from "./test-support/general-paths";

/** Routes the plan makes public on purpose (docs/spec/7.8-build-plan.md), with the reason. */
const PUBLIC_ROUTES: Record<string, string> = { "src/app/api/health/route.ts": "GP-2 health check for the installer and Caddy; answers { ok } only" };

const GATES = /\b(require[A-Z]\w*|assert[A-Z]\w*|getCurrentUser|getSignedInUser|orgPageUser)\s*\(|\/\/ gate: public \(/;

const exported = (src: string) => {
  const hits = [...src.matchAll(/^export\s+(?:async\s+function\s+(\w+)|const\s+(\w+)\s*=\s*async)/gm)];
  return hits.map((m, i) => ({ name: m[1] ?? m[2], body: src.slice(m.index!, hits[i + 1]?.index ?? src.length) }));
};
const ungated = (src: string) => exported(src).filter((f) => !GATES.test(f.body)).map((f) => f.name);
const isUseServer = (src: string) => /^["']use server["']/.test(src.replace(/^(\s|\/\/.*\n|\/\*[\s\S]*?\*\/)+/, ""));

function walk(dir: string, out: string[] = []) {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name.startsWith(".") || e.name.startsWith("zz-")) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) out.push(p);
  }
  return out;
}

test("the checkers", () => {
  assert.deepEqual(ungated(`export async function a() { await requireAdmin(); }\nexport async function b() { return 1; }`), ["b"]);
  assert.deepEqual(ungated(`export async function c() { // gate: public (signed token)\n }`), []);
  assert.equal(isUseServer(`/* x */\n"use server";`), true);
  assert.equal(isUseServer(`import "server-only";`), false);
});

test("every exported action and every route of 7.8 calls a gate", () => {
  const root = process.cwd();
  const bad: string[] = [];
  for (const file of walk(join(root, "src"))) {
    const rel = relative(root, file);
    if (!isGeneral(rel.replace(/\.tsx?$/, ""))) continue;
    const src = readFileSync(file, "utf8");
    if (isUseServer(src)) bad.push(...ungated(src).map((n) => `${rel}: ${n}`));
    else if (/\/route\.tsx?$/.test(rel) && !GATES.test(src) && !(rel in PUBLIC_ROUTES)) bad.push(rel);
  }
  assert.deepEqual(bad, [], "7.8 actions or routes without a gate call");
});
