/*
 * 7.6 phase 1: every exported server action in a NEW "use server" file must call an access gate (deny by default).
 * "New" = any "use server" file not in FROZEN below, the files that existed before 7.6 (they are covered by the
 * access tests, and their gates are not touched). A new file is checked: each exported function must call one of
 * GATES in its body, or carry a `// gate: public (<why>)` comment inside it. Do not add to FROZEN to silence the
 * test; add the gate. Plain unit test: no database.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const FROZEN = new Set([
  "src/server/access-actions.ts",
  "src/server/actions.ts",
  "src/server/analytics-actions.ts",
  "src/server/auth-actions.ts",
  "src/server/button-actions.ts",
  "src/server/calendar-actions.ts",
  "src/server/calendar-event-actions.ts",
  "src/server/calendar-google-actions.ts",
  "src/server/calendar-myday-actions.ts",
  "src/server/calendar-palette-actions.ts",
  "src/server/calendar-push-actions.ts",
  "src/server/calendar-row-actions.ts",
  "src/server/calendar-source-actions.ts",
  "src/server/calendar-team-actions.ts",
  "src/server/capture-actions.ts",
  "src/server/component-actions.ts",
  "src/server/copy-actions.ts",
  "src/server/covers.ts",
  "src/server/dashboard-actions.ts",
  "src/server/database-actions.ts",
  "src/server/dev-actions.ts",
  "src/server/drive-actions.ts",
  "src/server/drive-create-actions.ts",
  "src/server/drive-folder-actions.ts",
  "src/server/drive-preview-actions.ts",
  "src/server/drive-upload-actions.ts",
  "src/server/editor-actions.ts",
  "src/server/file-move-actions.ts",
  "src/server/form-actions.ts",
  "src/server/home-actions.ts",
  "src/server/integration-actions.ts",
  "src/server/linked-view-actions.ts",
  "src/server/meeting-actions.ts",
  "src/server/meeting-settings-actions.ts",
  "src/server/member-actions.ts",
  "src/server/mention-actions.ts",
  "src/server/more-actions.ts",
  "src/server/org-actions.ts",
  "src/server/org-details-actions.ts",
  "src/server/org-lifecycle-actions.ts",
  "src/server/page-tools.ts",
  "src/server/proof-actions.ts",
  "src/server/recurrence-actions.ts",
  "src/server/relation-actions.ts",
  "src/server/reminder-actions.ts",
  "src/server/search.ts",
  "src/server/security-actions.ts",
  "src/server/send-actions.ts",
  "src/server/session-actions.ts",
  "src/server/settings-actions.ts",
  "src/server/share-actions.ts",
  "src/server/shortcut-actions.ts",
  "src/server/sidebar-actions.ts",
  "src/server/subtable-actions.ts",
  "src/server/synced-actions.ts",
  "src/server/table-version-actions.ts",
  "src/server/template-actions.ts",
  "src/server/templates.ts",
  "src/server/verify-actions.ts",
  "src/server/view-actions.ts",
]);

/** A call to one of these counts as a gate: page and teamspace levels, admin checks, the signed-in person, origin checks. */
const GATES = /\b(require[A-Z]\w*|assert[A-Z]\w*|getCurrentUser|getSignedInUser|orgPageUser)\s*\(|\/\/ gate: public \(/;

/** Exported functions of a source file and their bodies (text up to the next top-level export). */
export function exportedFunctions(src: string) {
  const re = /^export\s+(?:async\s+function\s+(\w+)|const\s+(\w+)\s*=\s*async)/gm;
  const hits = [...src.matchAll(re)];
  return hits.map((m, i) => ({ name: m[1] ?? m[2], body: src.slice(m.index!, hits[i + 1]?.index ?? src.length) }));
}

/** "use server" is the first statement, after any leading comments. */
export function isUseServer(src: string) {
  let s = src.trimStart();
  for (;;) {
    if (s.startsWith("//")) s = s.slice(s.indexOf("\n") + 1 || s.length).trimStart();
    else if (s.startsWith("/*")) s = s.slice(s.indexOf("*/") + 2 || s.length).trimStart();
    else break;
  }
  return /^["']use server["']/.test(s);
}

/** Names of exported functions in this source that have no gate call. */
export const ungated = (src: string) => exportedFunctions(src).filter((f) => !GATES.test(f.body)).map((f) => f.name);

function walk(dir: string, out: string[] = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name.startsWith(".")) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) out.push(p);
  }
  return out;
}

test("the checker: gated, ungated, and the public marker", () => {
  assert.deepEqual(ungated(`export async function a() { await requirePage(u, id); }\nexport async function b() { return 1; }`), ["b"]);
  assert.deepEqual(ungated(`export const c = async () => { const u = await getCurrentUser(); };\nexport async function d() { // gate: public (sign-in page)\n }`), []);
  assert.equal(isUseServer(`"use server";\nexport async function a() {}`), true);
  assert.equal(isUseServer(`/* header */\n"use server";\n`), true);
  assert.equal(isUseServer(`import x from "y";\n"use server";`), false);
});

test("every exported action in a new 7.6 server-action file calls a gate", () => {
  const root = process.cwd();
  const bad: string[] = [];
  let checked = 0;
  for (const dir of ["src", "server"]) {
    for (const file of walk(join(root, dir))) {
      const rel = file.slice(root.length + 1);
      if (FROZEN.has(rel)) continue;
      const src = readFileSync(file, "utf8");
      if (!isUseServer(src)) continue;
      checked++;
      for (const name of ungated(src)) bad.push(`${rel}: ${name}`);
    }
  }
  assert.deepEqual(bad, [], `server actions without a gate call (${checked} new files checked)`);
});
