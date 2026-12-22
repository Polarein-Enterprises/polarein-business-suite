/*
 * 7.8 GP-1: every entry point is either called by isolation.db.test.ts or listed in EXCEPTIONS with a reason. No database: a new
 * server action, route, page or MCP tool fails `pnpm test` until someone decides how one organisation is kept out of it.
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { ALL_CASES, EXCEPTIONS, shardOf } from "./test-support/isolation-cases";
import { entryPoints } from "./test-support/isolation-inventory";

test("every entry point has an isolation case or a written exception", () => {
  const found = entryPoints();
  assert.ok(found.length > 500, `the scan found only ${found.length} entry points`);
  assert.deepEqual(found.filter((k) => !ALL_CASES[k] && !EXCEPTIONS[k]), [], "new entry points: add a case in test-support/isolation-cases.ts (or an exception with a reason)");
  // A case for a file that is not there is left alone: 7.8 files land one commit at a time.
  assert.deepEqual([...Object.keys(ALL_CASES), ...Object.keys(EXCEPTIONS)].filter((k) => !found.includes(k) && (k.startsWith("mcp#") || existsSync(`${k.split("#")[0]}.ts`) || existsSync(`${k.split("#")[0]}.tsx`))), [], "cases or exceptions for entry points that no longer exist");
  assert.deepEqual(Object.keys(EXCEPTIONS).filter((k) => ALL_CASES[k]), []);
});

test("the parts of a sharded run cover every case exactly once", () => {
  const all = Object.keys(ALL_CASES);
  for (let n = 1; n <= 8; n++) assert.deepEqual(Array.from({ length: n }, (_, i) => shardOf(all, `${i + 1}/${n}`)).flat().sort(), [...all].sort(), `${n} parts`);
});
