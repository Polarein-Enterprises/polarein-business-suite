/*
 * 7.8 GP-1: the database separation covers the schema. Fails when a table has no policy, a policy disagrees with the
 * manifest's scope, a foreign key to an organisation-owned table is not checked on write, or the limited role can reach a
 * table it should not. Run (after docs/migrations/7.8-rls.sql): pnpm exec tsx --env-file=.env --test src/server/db/rls-schema.db.test.ts
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import postgres from "postgres";
import { MANIFEST } from "../general/manifest";
import { GLOBAL_GRANTS } from "./rls-grants";

const sql = postgres(process.env.DATABASE_URL ?? "postgres://localhost:5432/pbs", { max: 1 });
const [there] = await sql`select to_regprocedure('pbs_ws()') is not null as yes`.catch(() => [{ yes: false }]);
after(() => sql.end());
const skip = there?.yes ? false : "needs a database with docs/migrations/7.8-rls.sql applied";

const scoped = MANIFEST.filter((r) => r.scope !== "global");

test("every organisation-owned table has row security and a policy that follows its manifest scope", { skip }, async () => {
  const policies = await sql`select p.tablename, p.roles::text, p.cmd, p.qual, p.with_check, c.relrowsecurity from pg_policies p
    join pg_class c on c.oid = format('public.%I', p.tablename)::regclass where p.schemaname = 'public' and p.policyname = 'pbs_org'`;
  const byTable = new Map(policies.map((p) => [p.tablename, p]));
  assert.deepEqual(scoped.filter((r) => !byTable.has(r.table)).map((r) => r.table), [], "tables without a policy");
  for (const { table, scope } of scoped) {
    if (scope === "global") continue;
    const p = byTable.get(table)!;
    assert.ok(p.relrowsecurity, `${table}: row security is off`);
    assert.equal(p.roles, "{pbs_app}", table);
    assert.equal(p.cmd, "ALL", table);
    const want = "parent" in scope
      ? new RegExp(`EXISTS.*FROM ${scope.parent} p\\s+WHERE \\(p\\.id = ${table}\\.${scope.column}\\)`, "s")
      : new RegExp(`^\\(${scope.column} = \\( SELECT pbs_ws\\(\\)`);
    assert.match(p.qual as string, want, `${table}: policy does not follow the manifest`);
    assert.match(p.with_check as string, /pbs_ws|FROM/, `${table}: no write check`);
  }
});

test("every foreign key to an organisation-owned table is checked on write", { skip }, async () => {
  const names = scoped.map((r) => r.table);
  const keys = await sql`
    select c.conrelid::regclass::text as t, c.confrelid::regclass::text as target,
      (select a.attname from pg_attribute a where a.attrelid = c.conrelid and a.attnum = c.conkey[1]) as col, cardinality(c.conkey) as n
    from pg_constraint c where c.contype = 'f' and c.connamespace = 'public'::regnamespace`;
  const checks = new Map((await sql`select tablename, with_check from pg_policies where policyname = 'pbs_org'`).map((p) => [p.tablename, p.with_check as string]));
  const missing = keys
    .filter((k) => names.includes(k.t) && names.includes(k.target) && k.target !== "workspaces")
    .filter((k) => {
      const rule = scoped.find((r) => r.table === k.t)!.scope;
      if (rule !== "global" && "parent" in rule && rule.parent === k.target && rule.column === k.col) return false;
      return k.n !== 1 || !new RegExp(`pbs_sees_${k.target}(_\\w+)?\\(${k.col}\\)`).test(checks.get(k.t) ?? "");
    })
    .map((k) => `${k.t}.${k.col} -> ${k.target}`);
  assert.deepEqual(missing, [], "add them to the table's policy (a new migration; scripts/make-rls.ts shows the shape)");
});

test("the limited role reaches no other table than the listed installation-wide ones", { skip }, async () => {
  const rows = await sql`select c.relname as t,
      (select string_agg(lower(p), ', ' order by o) from unnest(array['SELECT','INSERT','UPDATE','DELETE']) with ordinality x(p, o) where has_table_privilege('pbs_app', c.oid, p)) as can
    from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm')`;
  const names = new Set(scoped.map((r) => r.table));
  const got = Object.fromEntries(rows.filter((r) => !names.has(r.t) && r.can).map((r) => [r.t, r.can]));
  assert.deepEqual(got, GLOBAL_GRANTS);
  const sequences = await sql`select relname from pg_class where relnamespace = 'public'::regnamespace and case when relkind = 'S' then not has_sequence_privilege('pbs_app', oid, 'usage') else false end`;
  assert.deepEqual(sequences.map((s) => s.relname), []);
});

test("the report of references across organisations runs", { skip }, async () => {
  assert.ok(Array.isArray([...(await sql`select * from pbs_cross_references()`)]));
});
