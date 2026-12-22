/*
 * 7.8 GP-2: the migration runner, heartbeat and health route. The runner tests use their own throw-away database
 * (pbs_78_mig_test_<pid>, on the DATABASE_URL server) and throw-away .sql files; docs/migrations is only listed.
 */
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import postgres from "postgres";
import { migrate, ORDER } from "../scripts/migrate-lib";
import { beat, startHeartbeat } from "./heartbeat";

test("every file in docs/migrations is in ORDER exactly once", async () => {
  const files = (await readdir(new URL("../docs/migrations/", import.meta.url))).filter((f) => f.endsWith(".sql"));
  assert.deepEqual([...ORDER].sort(), files.sort());
});

const base = process.env.DATABASE_URL;
const skip = !base;
const name = `pbs_78_mig_test_${process.pid}`;
const url = skip ? "" : Object.assign(new URL(base), { pathname: `/${name}` }).toString();
let admin: ReturnType<typeof postgres>;
let sql: ReturnType<typeof postgres>;
let dir = "";
const quiet = () => {};
const order = ["1.sql", "2.sql"];
const names = async () => (await sql`select name from schema_migrations order by name`).map((r) => r.name);
const reset = () => sql.unsafe("drop schema public cascade; create schema public");
const files = async (one: string, two: string) => {
  await writeFile(path.join(dir, "1.sql"), one);
  await writeFile(path.join(dir, "2.sql"), two);
};
const run = (more: object = {}) => migrate({ url, dir, order, log: quiet, ...more });

before(async () => {
  if (skip) return;
  admin = postgres(base, { max: 1, onnotice: quiet });
  await admin.unsafe(`create database ${name}`);
  sql = postgres(url, { max: 2, onnotice: quiet });
  dir = await mkdtemp(path.join(tmpdir(), "pbs-mig-"));
});
after(async () => {
  if (skip) return;
  await sql.end();
  await admin.unsafe(`drop database if exists ${name} with (force)`);
  await admin.end();
  await rm(dir, { recursive: true, force: true });
});

test("applies in order, records, and a second run changes nothing", { skip }, async () => {
  await reset();
  await files("begin;\ncreate table a (x int);\ncommit;\n", "insert into a values (1);");
  assert.deepEqual(await run(), order);
  assert.deepEqual(await run(), []);
  assert.equal((await sql`select count(*)::int as n from a`)[0].n, 1);
  assert.deepEqual(await names(), order);
});

test("a failing file is named, leaves nothing behind and stops the run", { skip }, async () => {
  await reset();
  await files("begin;\ncreate table a (x int);\ncommit;\nselect nope;", "create table b (x int);");
  await assert.rejects(run(), /1\.sql failed/);
  assert.deepEqual(await names(), []);
  const [r] = await sql`select to_regclass('a') as a, to_regclass('b') as b`;
  assert.deepEqual([r.a, r.b], [null, null]);
});

test("two runs at once apply each file once", { skip }, async () => {
  await reset();
  await files("create table a (x int);", "select pg_sleep(0.3); insert into a values (1);");
  const [x, y] = await Promise.all([run(), run()]);
  assert.equal(x.length + y.length, 2);
  assert.equal((await sql`select count(*)::int as n from a`)[0].n, 1);
});

test("dry run writes nothing; marking records without running", { skip }, async () => {
  await reset();
  await files("create table a (x int);", "create table b (x int);");
  assert.deepEqual(await run({ dryRun: true }), order);
  assert.equal((await sql`select to_regclass('schema_migrations') as t`)[0].t, null);
  assert.deepEqual(await run({ markThrough: "1.sql" }), ["1.sql"]);
  assert.deepEqual(await run(), ["2.sql"]);
  assert.equal((await sql`select to_regclass('a') as t`)[0].t, null);
  await assert.rejects(run({ mark: ["3.sql"] }), /Unknown/);
  await assert.rejects(migrate({ url, dir, order: ["1.sql"], log: quiet }), /Not in the ordered list.*2\.sql/);
});

test("heartbeat writes one row, and a database error does not throw", { skip }, async () => {
  await reset();
  await sql`create table service_heartbeats (name text primary key, at timestamptz not null default now())`;
  await beat(sql);
  await beat(sql);
  assert.equal((await sql`select count(*)::int as n from service_heartbeats`)[0].n, 1);
  await reset();
  const errors: unknown[][] = [];
  const real = console.error;
  console.error = (...a) => void errors.push(a);
  try {
    clearInterval(startHeartbeat(sql));
    await new Promise((r) => setTimeout(r, 200));
  } finally {
    console.error = real;
  }
  assert.equal(errors[0]?.[0], "[heartbeat]");
});
