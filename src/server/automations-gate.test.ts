/*
 * 7.9: deny by default for the new surfaces. Plain unit test: no database. Every exported function of a 7.9 "use server" file, and
 * every 7.9 route file, calls a gate (require*, assert*, getCurrentUser, getSignedInUser, orgPageUser) or says why it is open with
 * `// gate: public (<why>)` (a signed webhook, a hashed address). A new 7.9 path goes in test-support/automations-paths.ts.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { isAutomations, isUseServer, noExt, walk } from "./test-support/automations-paths";

const GATES = /\b(require[A-Z]\w*|assert[A-Z]\w*|getCurrentUser|getSignedInUser|orgPageUser)\s*\(|\/\/ gate: public \(/;

const FUNCTION = /^export\s+(?:(?:async\s+)?function\s+(\w+)|const\s+(\w+)\s*=\s*async)/gm;
/** Exports the list above can't look into (a wrapped handler, `export { GET }`, a default): not allowed. Types and route settings are. */
const unread = (src: string) =>
  [...src.replace(FUNCTION, "").matchAll(/^export\s+(?!type\b|interface\b|const\s+(?:dynamic|runtime|revalidate|maxDuration|preferredRegion|fetchCache|dynamicParams)\b)[^\n]*/gm)].map((m) => m[0]);
const exported = (src: string) => {
  const hits = [...src.matchAll(FUNCTION)];
  return hits.map((m, i) => ({ name: m[1] ?? m[2], body: src.slice(m.index!, hits[i + 1]?.index ?? src.length) }));
};
const ungated = (src: string) => exported(src).filter((f) => !GATES.test(f.body)).map((f) => f.name);

test("the checkers", () => {
  assert.deepEqual(ungated(`export async function a() { await requireAdmin(); }\nexport async function b() { return 1; }`), ["b"]);
  assert.deepEqual(ungated(`export async function c() { // gate: public (signed)\n }`), []);
  assert.deepEqual(ungated(`export function d() {}`), ["d"]);
  assert.deepEqual(unread(`export const GET = wrap(h);\nexport { POST };\nexport default x;\nexport const runtime = "nodejs";\nexport type A = 1;\nexport async function e() {}`), ["export const GET = wrap(h);", "export { POST };", "export default x;"]);
  assert.equal(isUseServer(`/* x */\n"use server";`), true);
  assert.equal(isAutomations("src/app/api/connectors/webhook/[token]/route"), true);
  assert.equal(isAutomations("src/app/api/connections/google/callback/route"), false);
});

test("every exported action and every route of 7.9 calls a gate", () => {
  const root = process.cwd();
  const bad: string[] = [];
  for (const file of walk(join(root, "src"))) {
    const rel = relative(root, file);
    if (!isAutomations(noExt(rel))) continue;
    const src = readFileSync(file, "utf8");
    const route = /\/route\.tsx?$/.test(rel);
    if (!route && !isUseServer(src)) continue;
    bad.push(...ungated(src).map((n) => `${rel}: ${n}`), ...unread(src).map((l) => `${rel}: ${l}`));
    if (route && !GATES.test(src)) bad.push(rel);
  }
  assert.deepEqual(bad, [], "7.9 actions or routes without a gate call");
});
