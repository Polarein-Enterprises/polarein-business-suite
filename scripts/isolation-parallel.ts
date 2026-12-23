/*
 * The isolation suite (src/server/isolation.db.test.ts) in parts that run at the same time, each on its own scratch database
 * pbs_iso_<n>, set up with CI's steps and dropped again. Only a database server on localhost:5432; only databases it created.
 *   pnpm exec tsx --env-file=.env scripts/isolation-parallel.ts [4]     all parts (at most 4)
 *   pnpm exec tsx scripts/isolation-parallel.ts 2/4                     one part (what each CI job runs)
 *   pnpm exec tsx scripts/isolation-parallel.ts 2/4 lacks               one part of lacks-sweep.db.test.ts instead (its own CI job)
 *   PBS_RLS=1 before either: the same with the database's own separation switched on.
 */
import { spawn } from "node:child_process";
import { createWriteStream, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const arg = process.argv[2] ?? "4";
const one = /^([1-4])\/([1-4])$/.exec(arg);
if (!one && !/^[1-4]$/.test(arg)) throw new Error("Usage: isolation-parallel.ts [1-4 | i/n]");
const shards = one ? [arg] : Array.from({ length: Number(arg) }, (_, i) => `${i + 1}/${arg}`);

/** The second suite's profiles, shared out so that the parts take about as long as each other. */
const LACKS = process.argv[3] === "lacks" ? ["closed,left", "rowshare,locked,ended", "trashed,hidden,nosession", "control,clientfields,clienttrash,orgdeleted,links"] : null;
if (LACKS && !one?.[2]?.startsWith("4")) throw new Error("lacks runs in four parts: 1/4 to 4/4");

const base = new URL(process.env.DATABASE_URL ?? "postgres://localhost:5432/pbs");
if (!["localhost", "127.0.0.1", "[::1]"].includes(base.hostname) || (base.port || "5432") !== "5432") throw new Error(`Only localhost:5432 (the live database is elsewhere), not ${base.host}.`);
base.search = ""; // ?host= and friends would override the host just checked
const urlOf = (db: string) => Object.assign(new URL(base), { pathname: `/${db}` }).href;

// CI's migration list, read from the workflow so the two cannot drift.
const migrations = /for f in ([^;]+); do/.exec(readFileSync(".github/workflows/ci.yml", "utf8"))![1].trim().split(/\s+/);
const logs = mkdtempSync(path.join(tmpdir(), "pbs-iso-logs-"));

/** Runs a command with only what CI sets (nothing from .env reaches it); resolves to its exit code and output. */
function run(cmd: string, args: string[], db: string, extra: Record<string, string> = {}, log?: string) {
  const env = { PATH: process.env.PATH!, HOME: process.env.HOME!, NODE_ENV: "test" as const, DATABASE_URL: urlOf(db), APP_SECRET: "ci-dummy-app-secret-not-real-0000000000000000", COLLAB_SECRET: "ci-dummy-collab-secret-not-real-000000000000", PBS_DEV_USER_EMAIL: "ci-dev@example.com", ...(process.env.PBS_RLS ? { PBS_RLS: process.env.PBS_RLS } : {}), ...extra };
  return new Promise<{ code: number; out: string }>((done) => {
    const child = spawn(cmd, args, { env });
    const file = log ? createWriteStream(log) : null;
    let out = "";
    for (const s of [child.stdout, child.stderr]) s.on("data", (d: Buffer) => { out += d; file?.write(d); });
    child.on("error", (e) => done({ code: 1, out: String(e) }));
    child.on("close", (code) => { file?.end(); done({ code: code ?? 1, out }); });
  });
}
async function must(cmd: string, args: string[], db: string) {
  const r = await run(cmd, args, db);
  if (r.code) throw new Error(`${cmd} ${args.join(" ")} failed on ${db}:\n${r.out.slice(-3000)}`);
}
const psql = (db: string, ...args: string[]) => must("psql", ["-X", "-q", "-v", "ON_ERROR_STOP=1", urlOf(db), ...args], db);

const made: string[] = [];
async function create() {
  for (let n = 1; n <= 50; n++) {
    const db = `pbs_iso_${n}`;
    const r = await run("psql", ["-X", "-q", "-v", "ON_ERROR_STOP=1", urlOf("postgres"), "-c", `create database ${db}`], "postgres");
    if (!r.code) return made.push(db), db;
    if (!r.out.includes("already exists")) throw new Error(r.out);
  }
  throw new Error("pbs_iso_1 to pbs_iso_50 all exist; drop the leftovers.");
}
const drop = async () => {
  for (const db of made.splice(0)) await psql("postgres", "-c", `drop database if exists ${db} with (force)`).catch((e) => console.error(e.message));
};
for (const s of ["SIGINT", "SIGTERM"] as const) process.once(s, () => void drop().then(() => process.exit(1)));

async function main() {
  const started = Date.now();
  const since = () => `${Math.round((Date.now() - started) / 1000)}s`;
  try {
    const dbs: string[] = [];
    for (let i = 0; i < shards.length; i++) dbs.push(await create());
    // One at a time: creating extensions and pushing the schema is short, and tidier to read when it fails.
    for (const db of dbs) {
      await psql(db, "-c", "create extension if not exists pg_trgm");
      await must("pnpm", ["exec", "drizzle-kit", "push", "--force"], db);
      for (const f of migrations) await psql(db, "-f", `docs/migrations/${f}.sql`);
      await must("pnpm", ["exec", "tsx", "scripts/seed.ts"], db);
    }
    console.log(`${dbs.length} scratch database(s) ready after ${since()}; output in ${logs}`);
    const { ISOLATION_ONLY, ISOLATION_REPORT } = process.env;
    const results = await Promise.all(
      shards.map(async (shard, i) => {
        const extra: Record<string, string> = LACKS ? { LACKS: LACKS[Number(shard[0]) - 1]!, ...(process.env.LACKS_ONLY ? { LACKS_ONLY: process.env.LACKS_ONLY } : {}) } : { ISOLATION_SHARD: shard, ...(ISOLATION_ONLY ? { ISOLATION_ONLY } : {}), ...(ISOLATION_REPORT ? { ISOLATION_REPORT: `${ISOLATION_REPORT}.${i + 1}` } : {}) };
        const r = await run("pnpm", ["exec", "tsx", "--test", LACKS ? "src/server/lacks-sweep.db.test.ts" : "src/server/isolation.db.test.ts"], dbs[i], extra, path.join(logs, `part-${i + 1}.log`));
        const count = (re: RegExp) => Number(re.exec(r.out)?.[1] ?? 0);
        const summary = { calls: count(LACKS ? /(\d+) calls/ : /(\d+) attacking calls/), controls: count(/(\d+) controls/), code: r.code || (/^# pass [1-9]/m.test(r.out) ? 0 : 1) };
        console.log(`part ${shard}: ${summary.code ? "FAILED" : "passed"}, ${summary.calls} attacking calls, ${summary.controls} controls, done after ${since()}`);
        if (summary.code) console.log(r.out.slice(-20_000));
        return summary;
      }),
    );
    console.log(`total: ${results.reduce((a, r) => a + r.calls, 0)} attacking calls, ${results.reduce((a, r) => a + r.controls, 0)} controls, ${results.filter((r) => r.code).length} part(s) failed, ${since()}`);
    if (results.some((r) => r.code)) process.exitCode = 1;
  } finally {
    await drop();
  }
}
void main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
