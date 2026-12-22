/*
 * 7.8 GP-1: every table of the running database has a declared way to its organisation (or is declared installation-wide).
 * general/manifest.test.ts holds schema.ts to that; this one asks the database itself, so a table made only by a migration in
 * docs/migrations can't slip past, and it checks the column each scope names is really there. Skipped without DATABASE_URL:
 * pnpm exec tsx --env-file=.env --test src/server/general-manifest.test.ts
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import postgres from "postgres";
import { MANIFEST } from "./general/manifest";

const url = process.env.DATABASE_URL;
const sql = url ? postgres(url, { max: 1 }) : null;
after(() => sql?.end());

/** Tables of the database that no code declares on purpose (retired, or a migration's own bookkeeping), with the reason. */
const UNDECLARED: Record<string, string> = {
  page_events: "retired by 7.4-page-stats.sql: no longer written or read, holds page ids only",
};

test("every table in the database is classified, and each scope column exists", { skip: !sql }, async () => {
  const columns = await sql!<{ t: string; c: string }[]>`
    select c.table_name as t, c.column_name as c from information_schema.columns c
    join information_schema.tables x on x.table_schema = c.table_schema and x.table_name = c.table_name and x.table_type = 'BASE TABLE'
    where c.table_schema = 'public'`;
  const have = new Map<string, Set<string>>();
  for (const { t, c } of columns) (have.get(t) ?? have.set(t, new Set()).get(t)!).add(c);
  const rules = new Set(MANIFEST.map((r) => r.table));
  assert.deepEqual([...have.keys()].filter((t) => !rules.has(t) && !UNDECLARED[t]).sort(), [], "tables with no declared path to an organisation: classify them in general/manifest.ts");
  for (const r of MANIFEST) {
    if (r.scope === "global") continue;
    assert.ok(have.get(r.table)?.has(r.scope.column), `${r.table}.${r.scope.column} is not in the database`);
  }
  // A table carrying workspace_id is scoped by it, not through a parent that could disagree.
  const indirect = MANIFEST.filter((r) => r.scope !== "global" && r.scope.column !== "workspace_id" && r.table !== "workspaces" && have.get(r.table)?.has("workspace_id"));
  assert.deepEqual(indirect.map((r) => r.table), []);
});
