/*
 * 7.7 phase 1: deny by default for the new surfaces. Plain unit test: no database. Passes while the directories are empty and keeps
 * working as files are added.
 *  1. every exported function in a 7.7 "use server" file calls a gate (same rule as access-gate.test.ts for 7.6), or carries
 *     `// gate: public (<why>)` inside it;
 *  2. every route under src/app/api/v1 and src/app/mcp calls its gate (authenticateApiRequest; authenticateMcpRequest for /mcp) (the OAuth routes under /oauth and /.well-known
 *     are the public protocol endpoints and are not in this rule);
 *  3. nothing under src/server/api or src/server/mcp imports getCurrentUser, session or next/headers cookies: tokens, not cookies.
 * Keep SEVEN_SEVEN in step with platform-touchpoints.test.ts.
 */
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";

const SEVEN_SEVEN = [
  /^src\/lib\/(search|notify|net|api|mcp)\//,
  /^src\/server\/(search|net|api|mcp|notify|push)\//,
  /^src\/server\/(notify|search-actions|follow-actions|push-actions|notification-prefs-actions|mail-transport-shared|platform-settings|inbox-actions|api-token-actions|mcp-grant-actions)$/,
  /^server\/(search-index|notify-events|notify-comments|push-send|email-send|api-purge|webhooks-deliver)$/,
  /^src\/components\/(search|settings\/api)\//,
  /^src\/components\/settings\/(McpGrants|ConnectorPanel|PushDevices)$/,
  /^src\/components\/shell\/UnreadTitle$/,
  /^src\/app\/(\(app\)\/search|\(app\)\/settings\/organisation\/api|api\/v1|mcp|oauth|\.well-known|api\/notifications\/stream|sw\.js|unsubscribe)(\/|$)/,
  /^scripts\/(perf-search|make-vapid)$/,
];
const noExt = (p: string) => p.replace(/\.(tsx?|mjs)$/, "");
const isSevenSeven = (rel: string) => SEVEN_SEVEN.some((r) => r.test(noExt(rel)));

const GATES = /\b(require[A-Z]\w*|assert[A-Z]\w*|getCurrentUser|getSignedInUser|orgPageUser|authenticateApiRequest|withActor)\s*\(|\/\/ gate: public \(/;

export function exportedFunctions(src: string) {
  const hits = [...src.matchAll(/^export\s+(?:async\s+function\s+(\w+)|const\s+(\w+)\s*=\s*async)/gm)];
  return hits.map((m, i) => ({ name: m[1] ?? m[2], body: src.slice(m.index!, hits[i + 1]?.index ?? src.length) }));
}
export function isUseServer(src: string) {
  let s = src.trimStart();
  for (;;) {
    if (s.startsWith("//")) s = s.slice(s.indexOf("\n") + 1 || s.length).trimStart();
    else if (s.startsWith("/*")) s = s.slice(s.indexOf("*/") + 2 || s.length).trimStart();
    else break;
  }
  return /^["']use server["']/.test(s);
}
export const ungated = (src: string) => exportedFunctions(src).filter((f) => !GATES.test(f.body)).map((f) => f.name);
/** Imports that tie a file to the browser session. */
export const sessionImports = (src: string) =>
  // A type-only import carries no runtime session access.
  [...src.replace(/^\s*import\s+type\b.*$/gm, "").matchAll(/(?:from\s+|import\s*\(\s*|require\s*\(\s*)["']([^"']+)["']/g)].map((m) => m[1]).filter((s) => /(^|\/)session(-actions)?$/.test(s) || s === "next/headers" || /^\.{1,2}\/.*\bcookies\b/.test(s));
const usesGetCurrentUser = (src: string) => /\b(getCurrentUser|getSignedInUser|cookies)\b/.test(src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, ""));

function walk(dir: string, out: string[] = []) {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name.startsWith(".")) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(tsx?|mjs)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) out.push(p);
  }
  return out;
}
const root = process.cwd();
const files = (dirs: string[]) => dirs.flatMap((d) => walk(join(root, d))).map((f) => ({ rel: relative(root, f), src: readFileSync(f, "utf8") }));

test("the checkers: gate, route, and cookie rules", () => {
  assert.deepEqual(ungated(`export async function a() { await requireAdmin(u); }\nexport async function b() { return 1; }`), ["b"]);
  assert.deepEqual(ungated(`export async function c() { return withActor(a, () => 1); }\nexport async function d() { // gate: public (signed token)\n }`), []);
  assert.equal(isUseServer(`/* x */\n"use server";`), true);
  assert.deepEqual(sessionImports(`import { getCurrentUser } from "@/server/session";\nimport { cookies } from "next/headers";\nimport z from "zod";`), ["@/server/session", "next/headers"]);
  assert.equal(usesGetCurrentUser(`// getCurrentUser is not used here\nconst a = 1;`), false);
  assert.equal(isSevenSeven("src/server/api/auth.ts"), true);
  assert.equal(isSevenSeven("src/server/search.ts"), false);
});

test("every exported action in a 7.7 server-action file calls a gate", () => {
  const bad: string[] = [];
  let checked = 0;
  for (const f of files(["src", "server"])) {
    if (!isSevenSeven(f.rel) || !isUseServer(f.src)) continue;
    checked++;
    for (const name of ungated(f.src)) bad.push(`${f.rel}: ${name}`);
  }
  assert.deepEqual(bad, [], `7.7 server actions without a gate call (${checked} files checked)`);
});

test("every /api/v1 and /mcp route calls its gate (authenticateApiRequest, or authenticateMcpRequest for /mcp)", () => {
  const bad: string[] = [];
  for (const f of files(["src/app/api/v1", "src/app/mcp"])) {
    if (!/(^|\/)route\.tsx?$/.test(f.rel)) continue;
    const gate = f.rel.startsWith("src/app/mcp") ? /\bauthenticateMcpRequest\s*\(/ : /\bauthenticateApiRequest\s*\(/;
    if (!gate.test(f.src)) bad.push(f.rel);
  }
  assert.deepEqual(bad, [], "routes that never call authenticateApiRequest");
});

test("nothing under src/server/api or src/server/mcp reads the browser session", () => {
  const bad: string[] = [];
  for (const f of files(["src/server/api", "src/server/mcp"])) {
    for (const s of sessionImports(f.src)) bad.push(`${f.rel} imports ${s}`);
    if (usesGetCurrentUser(f.src)) bad.push(`${f.rel} uses getCurrentUser or cookies`);
  }
  assert.deepEqual(bad, [], "API and MCP code must act for a token, never for a cookie");
});
