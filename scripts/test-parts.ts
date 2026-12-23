/*
 * Which test files each CI job runs, and the runner for them.
 *   pnpm test                                 every file: the others together, then the *.db.test.ts files one at a time
 *   tsx scripts/test-parts.ts checks          CI job "checks": every file that needs no database of its own, several at once
 *   tsx scripts/test-parts.ts db 2/4          CI job "db": one part of the *.db.test.ts files, one at a time on that job's database
 * The isolation suite and the lacks sweep have their own jobs (scripts/isolation-parallel.ts).
 *
 * Database files never run side by side on one database: they share the outbox, the job queues and the table locks, and two of
 * them (table-work, table-writes) can leave each other waiting for good.
 */
import { spawn } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

export const PARTS = 4;
export const OWN_JOB: Record<string, "isolation" | "lacks"> = { "src/server/isolation.db.test.ts": "isolation", "src/server/lacks-sweep.db.test.ts": "lacks" };
const DIRS = ["src", "server"];
const MINUTE = 60_000;
/** A file that hangs is stopped and named; the two whole suites (only `pnpm test` runs them here) are long by nature. */
const limit = (f: string) => (f in OWN_JOB ? 45 : 5) * MINUTE;

export const testFiles = (root = ".") =>
  DIRS.flatMap((d) => (readdirSync(path.join(root, d), { recursive: true }) as string[]).filter((f) => f.endsWith(".test.ts")).map((f) => `${d}/${f.split(path.sep).join("/")}`)).sort();

export const jobOf = (f: string): "checks" | "db" | "isolation" | "lacks" => OWN_JOB[f] ?? (f.endsWith(".db.test.ts") ? "db" : "checks");

/** Seconds per file, for those that take more than a few (scripts/test-weights.json); the rest count as DEFAULT_SECONDS. */
export const weights = (): Record<string, number> => JSON.parse(readFileSync(new URL("./test-weights.json", import.meta.url), "utf8"));
export const DEFAULT_SECONDS = 8;

/** Longest first, each to the part with the least so far. */
export function split(files: string[], n: number, secs: Record<string, number>): { files: string[]; seconds: number }[] {
  const out = Array.from({ length: n }, () => ({ files: [] as string[], seconds: 0 }));
  const of = (f: string) => secs[f] ?? DEFAULT_SECONDS;
  for (const f of [...files].sort((a, b) => of(b) - of(a) || a.localeCompare(b))) {
    const part = out.reduce((a, b) => (b.seconds < a.seconds ? b : a));
    part.files.push(f);
    part.seconds += of(f);
  }
  return out;
}

/** One `tsx --test` over these files; past `ms` the whole process group is stopped. Resolves to the exit code, 124 for the limit. */
function run(files: string[], ms?: number) {
  return new Promise<number>((done) => {
    const child = spawn(path.resolve("node_modules/.bin/tsx"), ["--test", ...files], { stdio: "inherit", detached: true });
    let late = false;
    const stop = () => { try { process.kill(-child.pid!, "SIGKILL"); } catch {} };
    const timer = ms ? setTimeout(() => { late = true; stop(); }, ms) : undefined;
    for (const s of ["SIGINT", "SIGTERM"] as const) process.once(s, () => { stop(); process.exit(1); });
    child.on("error", () => done(1));
    child.on("close", (code) => { clearTimeout(timer); done(late ? 124 : (code ?? 1)); });
  });
}

async function oneByOne(files: string[]) {
  const failed: string[] = [];
  for (const f of files) {
    const started = Date.now();
    console.log(`\n# file ${f}`);
    const code = await run([f], limit(f));
    console.log(`# took ${Math.round((Date.now() - started) / 1000)}s ${f}`);
    if (code) failed.push(code === 124 ? `${f} (still running after ${limit(f) / MINUTE} minutes)` : f);
  }
  return failed;
}

async function main() {
  const [mode = "all", which] = process.argv.slice(2);
  const all = testFiles();
  const of = (job: string) => all.filter((f) => jobOf(f) === job);
  let failed: string[] = [];
  if (mode === "checks") process.exitCode = await run(of("checks"));
  else if (mode === "db") {
    const m = /^(\d+)\/(\d+)$/.exec(which ?? "");
    if (!m || Number(m[2]) !== PARTS || Number(m[1]) < 1 || Number(m[1]) > PARTS) throw new Error(`Usage: test-parts.ts db i/${PARTS}`);
    if (!process.env.DATABASE_URL) throw new Error("db parts need DATABASE_URL: without it every file would be skipped and pass.");
    failed = await oneByOne(split(of("db"), PARTS, weights())[Number(m[1]) - 1]!.files);
  } else if (mode === "all") {
    // Without a database the *.db.test.ts files skip themselves, so one run over everything is enough.
    if (!process.env.DATABASE_URL) process.exitCode = await run(all);
    else {
      if (await run(of("checks"))) failed.push("files without a database (see above)");
      failed.push(...(await oneByOne(all.filter((f) => jobOf(f) !== "checks"))));
    }
  } else throw new Error("Usage: test-parts.ts [all | checks | db i/4]");
  if (failed.length) {
    console.log(`\n${failed.length} failed:\n${failed.map((f) => `  ${f}`).join("\n")}`);
    process.exitCode = 1;
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve("scripts/test-parts.ts")) void main().catch((e) => { console.error(e.message); process.exitCode = 1; });
