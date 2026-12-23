/*
 * A backup can always be restored: a database holding every index the app makes and date cells of every shape goes through a
 * real pg_dump and pg_restore --single-transaction. pg_restore runs with an empty search path, so a function behind an index
 * that names another without its schema stops the whole restore. Makes and drops its own two databases.
 * Run alone: pnpm exec tsx --env-file=.env --test src/server/restore.db.test.ts
 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import postgres from "postgres";
import { viewIndexTick } from "../../server/view-indexes";

const url = process.env.DATABASE_URL;
const tools = !spawnSync("pg_dump", ["--version"]).error && !spawnSync("pg_restore", ["--version"]).error;

test("dump and restore with view indexes and every kind of cell", { skip: !url || !tools, timeout: 600_000 }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "pbs-restore-"));
  const stamp = `${Date.now()}`;
  const [src, dst] = [`pbs_restore_src_${stamp}`, `pbs_restore_dst_${stamp}`];
  const urlOf = (db: string) => Object.assign(new URL(url!), { pathname: `/${db}`, search: "" }).href;
  const run = (cmd: string, args: string[]) => execFileSync(cmd, args, { stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 28 }).toString();
  const psql = (db: string, ...args: string[]) => run("psql", ["-X", "-q", "-v", "ON_ERROR_STOP=1", urlOf(db), ...args]);
  const admin = postgres(url!, { max: 1, onnotice: () => {} });
  let sql: postgres.Sql | undefined;
  let back: postgres.Sql | undefined;
  /** Every table's row count, and every index, of the database. */
  const state = async (s: postgres.Sql) => {
    const tables = await s<{ t: string }[]>`select format('%I.%I', schemaname, tablename) as t from pg_tables where schemaname = 'public' order by 1`;
    const counts: Record<string, number> = {};
    for (const { t } of tables) counts[t] = (await s.unsafe(`select count(*)::int as n from ${t}`))[0].n;
    const indexes = (await s<{ d: string }[]>`select indexdef as d from pg_indexes where schemaname = 'public' order by indexname`).map((r) => r.d);
    return { counts, indexes };
  };
  const restore = (dump: string) => {
    psql("postgres", "-c", `drop database if exists ${dst} with (force)`, "-c", `create database ${dst}`);
    return spawnSync("pg_restore", ["--single-transaction", "--exit-on-error", "-d", urlOf(dst), dump], { encoding: "utf8" });
  };
  const backup = (name: string) => {
    const file = path.join(dir, name);
    run("pg_dump", ["-Fc", "-f", file, urlOf(src)]);
    return file;
  };
  try {
    psql("postgres", "-c", `create database ${src}`);
    run("pg_dump", ["--schema-only", "-f", path.join(dir, "schema.sql"), url!]);
    psql(src, "-f", path.join(dir, "schema.sql"));
    psql(src, "-f", "docs/migrations/7.9-tables.sql");
    sql = postgres(urlOf(src), { max: 3, onnotice: () => {} });

    const ws = randomUUID(), me = randomUUID(), table = randomUUID();
    const [date, number, select, checkbox] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    await sql`insert into workspaces (id, name) values (${ws}, 'ZZ restore')`;
    await sql`insert into users (id, workspace_id, email, name, role) values (${me}, ${ws}, ${`zz-restore-${stamp}@example.com`}, 'ZZ', 'owner')`;
    await sql`insert into pages (id, workspace_id, kind, owner_id, title, position, created_by) values (${table}, ${ws}, 'database', ${me}, 'ZZ', 'a0', ${me})`;
    const dates = ["2026-03-01", "2026-03-01T10:00:00Z", "2026-03-01T23:30:00+05:30", "2026-03-01T23:30+0530", "2026-03-01T10:00:00.123456-08:00", "2024-02-29T00:00:00Z", "2026-02-30T10:00:00Z", "2026-13-01T10:00:00Z", "2026-03-01T25:00:00+05:30", "0001-01-01T00:00:00Z", "9999-12-31T23:59:59-14:00", "2026-03-01 10:00:00+05", "2026-03-01T10:00:00", "01/03/2026", "March 1, 2026", "tomorrow", "", null, 5, true, ["2026-03-01"], { start: "2026-03-01T10:00:00Z", end: "2026-03-02" }];
    const numbers = [0, -1, 1.5, "1", "", null, true, [1], { a: 1 }];
    for (const [i, d] of dates.entries()) {
      const props = { [date]: d, [number]: numbers[i % numbers.length], [select]: i % 2 ? "o1" : d, [checkbox]: i % 3 ? d : true };
      await sql`insert into pages (workspace_id, kind, owner_id, parent_id, title, position, created_by, props) values (${ws}, 'page', ${me}, ${table}, ${`ZZ ${i}`}, ${`a${String(i).padStart(3, "0")}`}, ${me}, ${sql!.json(props as never)})`;
    }
    await sql`insert into pages (workspace_id, kind, owner_id, parent_id, title, position, created_by, props) values (${ws}, 'page', ${me}, ${table}, 'ZZ huge', 'b', ${me}, ${`{"${number}": 1e400}`}::text::jsonb)`;
    await sql`insert into page_docs (page_id, state) select id, convert_to(${`link ${table}`}, 'UTF8') from pages where parent_id = ${table}`;
    for (const f of [`date:${date}`, `number:${number}`, `select:${select}`, `checkbox:${checkbox}`, `created:${randomUUID()}`, `edited:${randomUUID()}`])
      await sql`insert into view_indexes (database_id, field, workspace_id, time_zone) values (${table}, ${f}, ${ws}, 'Asia/Kolkata')`;
    await viewIndexTick(sql);
    const before = await state(sql);
    assert.equal(before.indexes.filter((d) => d.includes("pbs_vx_")).length, 6);
    assert.ok(before.indexes.some((d) => d.includes("page_docs_links")));

    const good = restore(backup("good.dump"));
    assert.equal(good.status, 0, good.stderr);
    back = postgres(urlOf(dst), { max: 2, onnotice: () => {} });
    assert.deepEqual(await state(back), before);

    // Triggers, too, with an empty search path: a change to a watched table's row still reaches its log and outbox.
    await back`insert into webhook_endpoints (workspace_id, direction, name, status, url, table_ids, events, created_by)
      values (${ws}, 'out', 'ZZ', 'active', 'https://hooks.example.com/zz', ${[table]}::uuid[], ${["row.updated"]}, ${me})`;
    await back.begin(async (tx) => {
      await tx`set local search_path = ''`;
      await tx`select set_config('pbs.change_source', ${JSON.stringify({ kind: "workflow", id: randomUUID(), label: "ZZ" })}, true)`;
      await tx`update public.pages set title = 'ZZ changed' where parent_id = ${table} and title = 'ZZ 0'`;
    });
    assert.deepEqual([...(await back`select (select count(*)::int from row_change_log) as log, (select count(*)::int from outbox_events where table_id = ${table}) as out`)], [{ log: 1, out: 1 }]);
    await back.end();
    back = undefined;

    // A database that already got the old function: it can't be restored until the migration has run again.
    const migration = readFileSync("docs/migrations/7.9-tables.sql", "utf8");
    const old = /create or replace function pbs_cell_day[\s\S]*?\nend \$\$;/.exec(migration)![0].replace("public.pbs_iso_moment", "pbs_iso_moment");
    await sql.unsafe(old);
    const broken = restore(backup("old.dump"));
    assert.notEqual(broken.status, 0);
    assert.match(broken.stderr, /pbs_iso_moment/);
    psql(src, "-f", "docs/migrations/7.9-tables.sql");
    const fixed = restore(backup("fixed.dump"));
    assert.equal(fixed.status, 0, fixed.stderr);
    back = postgres(urlOf(dst), { max: 2, onnotice: () => {} });
    assert.deepEqual(await state(back), before);
  } finally {
    await back?.end();
    await sql?.end();
    for (const db of [src, dst]) await admin.unsafe(`drop database if exists ${db} with (force)`);
    await admin.end();
    rmSync(dir, { recursive: true, force: true });
  }
});
