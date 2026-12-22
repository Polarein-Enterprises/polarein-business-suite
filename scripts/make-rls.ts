/*
 * 7.8 GP-1: writes docs/migrations/7.8-rls.sql from the export manifest and the foreign keys of the database named by
 * DATABASE_URL (a fresh one with every migration applied). The file is checked in; rls.db.test.ts fails when it falls
 * behind. A migration that adds a table later writes that table's grant and policy itself (7.9-automations.sql also
 * replaces pbs_cross_references() with one that reads the foreign keys from the catalog).
 *   DATABASE_URL=postgres://localhost:5432/pbs_scratch pnpm exec tsx scripts/make-rls.ts
 */
import { writeFileSync } from "node:fs";
import postgres from "postgres";
import { GLOBAL_GRANTS } from "../src/server/db/rls-grants";
import { AUTOMATION_TABLES, MANIFEST } from "../src/server/general/manifest";

const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
const keys = await sql<{ t: string; target: string; cols: string[]; refs: string[] }[]>`
  select c.conrelid::regclass::text as t, c.confrelid::regclass::text as target,
    array(select a.attname::text from unnest(c.conkey) with ordinality k(n, i) join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.n order by k.i) as cols,
    array(select a.attname::text from unnest(c.confkey) with ordinality k(n, i) join pg_attribute a on a.attrelid = c.confrelid and a.attnum = k.n order by k.i) as refs
  from pg_constraint c where c.contype = 'f' and c.connamespace = 'public'::regnamespace`;
await sql.end();

// Tables added by a later migration bring their own grants and policies.
const scoped = MANIFEST.filter((r) => r.scope !== "global" && !AUTOMATION_TABLES.has(r.table));
const isScoped = new Set(scoped.map((r) => r.table));
const sees = new Map<string, string>(); // function name -> definition
const policies: string[] = [];
const checks: string[] = []; // for pbs_cross_references()

for (const { table, scope } of scoped) {
  if (scope === "global") continue;
  const own = "parent" in scope ? `exists (select 1 from ${scope.parent} p where p.id = ${table}.${scope.column})` : `${scope.column} = (select pbs_ws())`;
  const writes = keys
    .filter((k) => k.t === table && isScoped.has(k.target) && k.target !== "workspaces")
    // the scope column is already checked by the line above
    .filter((k) => !("parent" in scope && k.target === scope.parent && k.cols.join() === scope.column))
    .map((k) => {
      if (k.cols.length !== 1) throw new Error(`${table}: a foreign key over several columns needs its own check`);
      const [col] = k.cols;
      const [ref] = k.refs;
      const fn = ref === "id" ? `pbs_sees_${k.target}` : `pbs_sees_${k.target}_${ref}`;
      const type = ref === "id" ? "uuid" : `${k.target}.${ref}%type`;
      // Volatile (the default), so a row inserted earlier by the same statement is seen.
      sees.set(fn, `create or replace function ${fn}(v ${type}) returns boolean language plpgsql as $$ begin return v is null or exists (select 1 from ${k.target} where ${ref} = v); end $$;`);
      checks.push(`      ('${table}', '${col}', '${fn}')`);
      return `${fn}(${col})`;
    })
    .sort();
  policies.push(
    `grant select, insert, update, delete on ${table} to pbs_app;`,
    `alter table ${table} enable row level security;`,
    `drop policy if exists pbs_org on ${table};`,
    `create policy pbs_org on ${table} to pbs_app using (${own})\n  with check (${[own, ...writes].join("\n    and ")});`,
    "",
  );
}

const out = `-- 7.8 GP-1: organisations are separated by the database itself (docs/general/DATABASE-SEPARATION.md).
-- Made by scripts/make-rls.ts from src/server/general/manifest.ts and the foreign keys; do not edit by hand.
-- Changes nothing for the app's own login, which owns the tables: row level security is enabled, not forced. It limits
-- the role pbs_app, which connections switch to only with PBS_RLS=1. Idempotent.
-- Apply to the dev DB:  psql postgres://localhost:5432/pbs -v ON_ERROR_STOP=1 -f docs/migrations/7.8-rls.sql
-- Live DB: only after Aman's yes, after a backup:  docker exec -i pbs-db-1 psql -U pbs -d pbs -v ON_ERROR_STOP=1 < docs/migrations/7.8-rls.sql

-- The role belongs to the whole server, so several databases may be doing this at once.
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'pbs_app') then create role pbs_app nologin; end if;
exception when duplicate_object or unique_violation then null;
end $$;
do $$ begin
  if not pg_has_role(current_user, 'pbs_app', 'usage') then execute format('grant pbs_app to %I', current_user); end if;
exception when others then
  if not pg_has_role(current_user, 'pbs_app', 'usage') then raise; end if;
end $$;

grant usage on schema public to pbs_app;
grant usage, select on all sequences in schema public to pbs_app;
alter default privileges in schema public grant usage, select on sequences to pbs_app;
-- No default privileges for tables: a new table is closed to pbs_app until its migration grants it and gives it a policy.

create or replace function pbs_ws() returns uuid language sql stable as $$ select nullif(current_setting('app.workspace_id', true), '')::uuid $$;

-- A write may only point at rows of the current organisation: each function looks under the target's own policy.
${[...sees.keys()].sort().map((k) => sees.get(k)).join("\n")}

${policies.join("\n")}
-- Installation-wide tables: only what a request needs. No row level security, so the grant is the whole rule.
${Object.entries(GLOBAL_GRANTS).map(([t, g]) => `grant ${g} on ${t} to pbs_app;`).join("\n")}

-- Before switching on: references that cross organisations, which pbs_app could no longer update. Run as the owner:
--   select * from pbs_cross_references();
create or replace function pbs_cross_references() returns table (organisation uuid, table_name text, column_name text, row_count bigint) language plpgsql as $$
declare w uuid; c record; n bigint;
begin
  for w in select id from workspaces loop
    for c in select * from (values
${checks.sort().join(",\n")}
    ) as v(t, col, fn) loop
      perform set_config('app.workspace_id', w::text, true);
      perform set_config('role', 'pbs_app', true);
      execute format('select count(*) from %I where not %I(%I)', c.t, c.fn, c.col) into n;
      perform set_config('role', 'none', true);
      if n > 0 then organisation := w; table_name := c.t; column_name := c.col; row_count := n; return next; end if;
    end loop;
  end loop;
  perform set_config('app.workspace_id', '', true);
end $$;
`;
writeFileSync("docs/migrations/7.8-rls.sql", out);
console.log(`${scoped.length} tables, ${checks.length} write checks`);
