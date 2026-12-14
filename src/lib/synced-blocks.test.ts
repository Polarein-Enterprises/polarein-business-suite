import assert from "node:assert/strict";
import { test } from "node:test";
import { PgDialect } from "drizzle-orm/pg-core";
import { realPage } from "@/server/page-filters";
import { parseSyncedRef, stripBlockIds } from "./synced-blocks";

test("realPage SQL excludes synced blocks and inline tables", () => {
  const q = new PgDialect().sqlToQuery(realPage);
  assert.match(q.sql, /"pages"\."kind" <> \$1/);
  assert.deepEqual(q.params, ["synced"]);
  assert.match(q.sql, /coalesce\("pages"\."props"->>'inline', ''\) = 'true'/);
});

test("parseSyncedRef extracts synced block UUID from tag or bare UUID", () => {
  const id = "123e4567-e89b-12d3-a456-426614174000";
  assert.equal(parseSyncedRef(`#pbs-synced:${id}`), id);
  assert.equal(parseSyncedRef(`https://localhost:3100/p/abc#pbs-synced:${id.toUpperCase()}`), id);
  assert.equal(parseSyncedRef(id), id);
  assert.equal(parseSyncedRef("not a synced ref"), null);
});

test("stripBlockIds removes nested block ids on Unsync", () => {
  const out = stripBlockIds([
    { id: "a", type: "paragraph", content: "hi", children: [{ id: "b", type: "paragraph", content: "sub" }] },
  ]);
  assert.equal("id" in out[0], false);
  assert.equal("id" in out[0].children![0], false);
  assert.equal(out[0].children![0].content, "sub");
});
