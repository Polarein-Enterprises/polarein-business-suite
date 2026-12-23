/*
 * 7.9 AU-2: rules only notify. No code path from the rule engine to a row write: nothing rules.ts, recipients.ts or deliver.ts
 * loads, directly or not, is a row writer, and their own code writes no page. Plain unit test: reads source only.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { closure } from "./test-support/automations-paths";

/** Modules that write rows or their cells. A new row writer goes here. (table-engine's recompute is reachable for reading columns; see below.) */
const WRITERS = [
  /^src\/server\/automations\/rows\./,
  /^src\/server\/workflows\//,
  /^src\/server\/connectors\/(webhooks-in|tally|github|phone|whatsapp)\./,
  /^src\/server\/(actions|database-actions|relation-actions|template-actions|import-actions|copy-actions|duplicate|form-submit|button-actions|calendar-row-actions|subtable-actions|capture-actions|editor-actions|more-types|relations)\./,
  /^src\/server\/(api|mcp|calendar)\//,
  /^server\/(recurrence|meeting-actions-sync|meetings-worker)\./,
];
const ENGINE = ["src/server/automations/rules.ts", "src/server/automations/recipients.ts", "src/server/automations/deliver.ts"];

test("the rule engine loads no row writer", () => {
  const root = process.cwd();
  const bad = ENGINE.flatMap((entry) =>
    [...closure(root, join(root, entry))].filter(([file]) => WRITERS.some((w) => w.test(file))).map(([file, chain]) => `${[...chain, file].join(" -> ")}`),
  );
  assert.deepEqual(bad, []);
  assert.ok(WRITERS.some((w) => w.test("src/server/automations/rows.ts")));
});

test("the rule engine's own code writes no page and calls no writer", () => {
  for (const file of ENGINE) {
    const src = readFileSync(join(process.cwd(), file), "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    assert.doesNotMatch(src, /\.(insert|update|delete)\(\s*(schema\.)?(pages|rowLinks|objectLinks)\b/, file);
    assert.doesNotMatch(src, /\b(insert\s+into|update|delete\s+from)\s+(pages|row_links|object_links)\b/i, file);
    assert.doesNotMatch(src, /\b(writeRow|recompute|setRowLinks)\s*\(/, file);
  }
});
