/* 7.8 GP-1: with PBS_RLS=1 a server refuses to start on a database without the separation in place. */
import { MANIFEST } from "../general/manifest";
import { rlsOn } from "./tenant";

type Sql = (strings: TemplateStringsArray) => PromiseLike<readonly Record<string, unknown>[]>;

export async function assertRowSecurity(sql: Sql) {
  if (!rlsOn()) return;
  const fail = (why: string) => {
    throw new Error(`PBS_RLS=1 but ${why}. Apply docs/migrations/7.8-rls.sql (scripts/migrate.ts) as the database owner, or unset PBS_RLS.`);
  };
  const [role] = await sql`select pg_has_role(current_user, oid, 'member') as member from pg_roles where rolname = 'pbs_app'`;
  if (!role?.member) fail("the role pbs_app is missing or this login may not switch to it");
  const rows = await sql`select c.relname as name from pg_class c join pg_policy p on p.polrelid = c.oid where c.relnamespace = 'public'::regnamespace and c.relrowsecurity and p.polname = 'pbs_org'`;
  const done = new Set(rows.map((r) => r.name));
  const missing = MANIFEST.filter((r) => r.scope !== "global" && !done.has(r.table)).map((r) => r.table);
  if (missing.length) fail(`these tables have no row level security: ${missing.join(", ")}`);
}
