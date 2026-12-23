/* Every test file is run by exactly one CI job, and the check branch protection requires waits for all of them. */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { jobOf, OWN_JOB, PARTS, split, testFiles, weights } from "../../scripts/test-parts";

const yml = readFileSync(".github/workflows/ci.yml", "utf8");
const jobs = ["checks", "db", "isolation", "lacks"];
const job = (name: string) => new RegExp(`^  ${name}:\\n((?:(?:    .*)?\\n)+)`, "m").exec(yml)?.[1] ?? assert.fail(`no CI job ${name}`);

test("every test file belongs to exactly one job", () => {
  const all = testFiles();
  const elsewhere = (readdirSync(".", { withFileTypes: true }).filter((d) => d.isDirectory() && !["node_modules", ".git", "src", "server"].includes(d.name) && !d.name.startsWith(".next"))
    .flatMap((d) => (readdirSync(d.name, { recursive: true }) as string[]).map((f) => `${d.name}/${f}`)).filter((f) => !f.includes("node_modules") && /\.test\.[cm]?[jt]sx?$/.test(f)));
  const odd = ["src", "server"].flatMap((d) => (readdirSync(d, { recursive: true }) as string[]).filter((f) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(f) && !f.endsWith(".test.ts")));
  assert.deepEqual([...elsewhere, ...odd], [], "a test file no job runs: put it under src/ or server/ and name it *.test.ts");
  const run = [...all.filter((f) => jobOf(f) === "checks"), ...split(all.filter((f) => jobOf(f) === "db"), PARTS, weights()).flatMap((p) => p.files), ...Object.keys(OWN_JOB)];
  assert.deepEqual(run.sort(), all);
});

test("each job runs its share, and ci is green only when all of them are", () => {
  assert.match(job("checks"), /scripts\/test-parts\.ts checks/);
  assert.match(job("db"), new RegExp(`scripts/test-parts\\.ts db \\$\\{\\{ matrix\\.part \\}\\}/${PARTS}`));
  for (const name of ["db", "isolation", "lacks"]) assert.match(job(name), /part: \[1, 2, 3, 4\]/);
  assert.match(job("isolation"), /isolation-parallel\.ts \$\{\{ matrix\.part \}\}\/4\n/);
  assert.match(job("lacks"), /isolation-parallel\.ts \$\{\{ matrix\.part \}\}\/4 lacks/);
  const ci = job("ci");
  assert.match(ci, /if: always\(\)/);
  assert.match(ci, new RegExp(`needs: \\[${jobs.join(", ")}\\]`));
  // "= success" for each: a job that was skipped or cancelled fails the check.
  for (const name of jobs) assert.ok(ci.includes(`test "\${{ needs.${name}.result }}" = success`), name);
});

test("the checks and db jobs set their databases up alike", () => {
  const setup = (name: string) => /- name: Database schema and seed[\s\S]*?seed\.ts\n/.exec(job(name))?.[0] ?? assert.fail(name);
  assert.equal(setup("db"), setup("checks"));
  for (const name of ["checks", "db"]) assert.match(job(name), /apt-get install -y -qq ffmpeg/);
});
