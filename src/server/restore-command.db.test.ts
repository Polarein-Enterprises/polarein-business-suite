/*
 * "deploy/polarein restore" and "backup" against a real database server, with a stand-in docker that runs the PostgreSQL
 * tools here. Every database name the script uses is rewritten to a scratch one, so nothing called pbs is touched.
 * Run alone: pnpm exec tsx --env-file=.env --test src/server/restore-command.db.test.ts
 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const url = process.env.DATABASE_URL ? new URL(process.env.DATABASE_URL) : null;
const tools = !spawnSync("pg_dump", ["--version"]).error && !spawnSync("pg_restore", ["--version"]).error;

const DOCKER = `#!/bin/bash
if [ "$1 $2" = "compose version" ]; then exit 0; fi
all="$*"
case "$all" in
  *" exec -T db "*)
    while [ "$1" != db ] || [ "$2" = "--wait" ]; do shift; done; shift
    args=() user=-1
    for a in "$@"; do
      a=$(printf '%s' "$a" | sed -E "s/\\bpbs(_restored|_before_restore_[0-9_]+)?\\b/$SCRATCH\\1/g")
      args+=("$a")
    done
    # The user stays the server's own; a database still called pbs is never passed on.
    for i in "\${!args[@]}"; do
      if [ "\${args[$i]}" = "-U" ]; then args[$((i + 1))]="$PGUSER"; user=$((i + 1)); continue; fi
      [ "$i" = "$user" ] || [ "\${args[$i]}" != pbs ] || exit 99
    done
    if [ "\${args[0]}" = pg_dump ] && [ -n "$CUT_DUMP" ]; then "\${args[@]}" | head -c "$CUT_DUMP"; exit 0; fi
    exec "\${args[@]}" ;;
  *" run "*scripts/migrate.ts*) [ -z "$FAIL_MIGRATE" ] || exit 1 ;;
esac
`;

test("restore swaps only after a good restore; a cut-off or unrestorable backup changes nothing; backup fails on an incomplete dump", { skip: !url || !tools, timeout: 600_000 }, () => {
  const root = mkdtempSync(join(tmpdir(), "zz-restore-"));
  const scratch = `zz_rs_${Date.now()}`;
  const env = { PATH: `${join(root, "bin")}:${process.env.PATH}`, PGHOST: url!.hostname, PGPORT: url!.port || "5432", PGUSER: decodeURIComponent(url!.username) || "pbs", PGPASSWORD: decodeURIComponent(url!.password) || process.env.PGPASSWORD || "", SCRATCH: scratch, PBS_BACKUP_DIR: join(root, "backups"), PBS_HEALTH_TRIES: "1", PBS_MODELS_DIR: join(root, "models"), NODE_ENV: "test" as const };
  const psql = (db: string, sql: string) => execFileSync("psql", ["-X", "-q", "-At", "-v", "ON_ERROR_STOP=1", "-d", db, "-c", sql], { env, encoding: "utf8" }).trim();
  const run = (args: string[], extra: Record<string, string> = {}) => {
    const r = spawnSync("bash", [join(root, "deploy/polarein"), ...args], { encoding: "utf8", input: "", env: { ...env, ...extra } });
    return { code: r.status, out: r.stdout + r.stderr };
  };
  const databases = () => psql("postgres", `select datname from pg_database where datname like '${scratch}%' order by 1`).split("\n");
  try {
    cpSync(join(process.cwd(), "deploy"), join(root, "deploy"), { recursive: true });
    mkdirSync(join(root, "bin"));
    for (const [name, body] of Object.entries({ docker: DOCKER, id: "#!/bin/sh\necho 0\n", chown: "#!/bin/sh\n", sleep: "#!/bin/sh\n" })) {
      writeFileSync(join(root, "bin", name), body);
      chmodSync(join(root, "bin", name), 0o755);
    }
    writeFileSync(join(root, ".env"), ["PBS_DOMAIN=zz.example.test", "APP_URL=https://zz.example.test", ...["PBS_DB_PASSWORD", "APP_SECRET", "COLLAB_SECRET"].map((n) => `${n}=${"z".repeat(64)}`), ""].join("\n"), { mode: 0o600 });
    mkdirSync(join(root, "uploads"));
    mkdirSync(join(root, "data"));

    // The source of the backups, and the empty install ("pbs") they go into, which holds a mark of its own.
    psql("postgres", `create database ${scratch}_src`);
    psql(`${scratch}_src`, "create table workspaces (name text); insert into workspaces select 'ZZ ' || g from generate_series(1, 2000) g;");
    psql("postgres", `create database ${scratch}`);
    psql(scratch, "create table mine (note text); insert into mine values ('still here')");
    const dump = (file: string) => execFileSync("pg_dump", ["-Fc", "-f", join(root, file), `${scratch}_src`], { env });
    dump("good.dump");
    const good = readFileSync(join(root, "good.dump"));
    // An index on a function that names another without its schema: reads fine, cannot be restored.
    psql(`${scratch}_src`, "create function zz_in(t text) returns text language sql immutable as 'select t'; create function zz_out(t text) returns text language plpgsql immutable as 'begin return zz_in(t); end'; create index zz_i on workspaces (zz_out(name));");
    dump("unrestorable.dump");
    writeFileSync(join(root, "cut.dump"), good.subarray(0, Math.floor(good.length * 0.7)));
    writeFileSync(join(root, "tail.dump"), good.subarray(0, good.length - 20));

    for (const [file, says] of [["cut.dump", /not a readable database dump\. Nothing was changed/], ["tail.dump", /Nothing was changed/], ["unrestorable.dump", /could not be restored[\s\S]*Nothing was changed/]] as const) {
      const r = run(["restore", join(root, file), "--yes"]);
      assert.notEqual(r.code, 0, `${file}: ${r.out}`);
      assert.match(r.out, says, file);
      assert.deepEqual(databases(), [scratch, `${scratch}_src`], file);
      assert.equal(psql(scratch, "select note from mine"), "still here");
    }

    const failed = run(["restore", join(root, "good.dump"), "--yes"], { FAIL_MIGRATE: "1" });
    assert.notEqual(failed.code, 0);
    assert.match(failed.out, /is back, unchanged/);
    assert.equal(psql(scratch, "select note from mine"), "still here");

    const ok = run(["restore", join(root, "good.dump"), "--yes"]);
    assert.equal(ok.code, 0, ok.out);
    assert.equal(psql(scratch, "select count(*) from workspaces"), "2000");
    const kept = /kept as pbs(_before_restore_\d{8}_\d{6})/.exec(ok.out)![1];
    assert.equal(psql(`${scratch}${kept}`, "select note from mine"), "still here");

    // Backup: whole, or no file and a failing exit.
    for (const cut of ["1000", String(good.length - 20), "0"]) {
      const r = run(["backup"], { CUT_DUMP: cut });
      assert.notEqual(r.code, 0, `cut at ${cut}: ${r.out}`);
      assert.match(r.out, /backup failed/);
      assert.deepEqual(readdirSync(join(root, "backups")), [], cut);
    }
    const whole = run(["backup"]);
    assert.equal(whole.code, 0, whole.out);
    assert.deepEqual(readdirSync(join(root, "backups")).map((f) => f.replace(/^pbs-[\d-]+/, "")).sort(), [".dump", ".files.tar.gz"]);

    // FL-4: tar's "a file changed while it was read" (1) still gives a backup, and says so; anything worse does not.
    writeFileSync(join(root, "bin", "tar"), `#!/bin/bash\nif [ "$1" = "$TAR_FAILS" ]; then /usr/bin/tar "$@"; [ -z "$TAR_RC" ] || exit "$TAR_RC"; exit; fi\nexec /usr/bin/tar "$@"\n`);
    chmodSync(join(root, "bin", "tar"), 0o755);
    rmSync(join(root, "backups"), { recursive: true, force: true });
    const changed = run(["backup"], { TAR_FAILS: "-czf", TAR_RC: "1" });
    assert.equal(changed.code, 0, changed.out);
    assert.match(changed.out, /changed while/);
    assert.equal(readdirSync(join(root, "backups")).length, 2);
    rmSync(join(root, "backups"), { recursive: true, force: true });
    const broken = run(["backup"], { TAR_FAILS: "-czf", TAR_RC: "2" });
    assert.notEqual(broken.code, 0);
    assert.match(broken.out, /not complete/);
    assert.deepEqual(readdirSync(join(root, "backups")).map((f) => f.replace(/^pbs-[\d-]+/, "")), [".dump"]);

    // FL-7: a restore whose files do not unpack says how to finish it and start PBS again.
    writeFileSync(join(root, "uploads", "zz"), "zz");
    assert.equal(run(["backup"]).code, 0);
    rmSync(join(root, "uploads", "zz"));
    const dumpFile = readdirSync(join(root, "backups")).filter((f) => f.endsWith(".dump") && readdirSync(join(root, "backups")).includes(f.replace(/dump$/, "files.tar.gz"))).sort().at(-1)!;
    psql("postgres", `drop database ${scratch} with (force)`);
    psql("postgres", `create database ${scratch}`);
    psql(scratch, "create table workspaces (name text)");
    const unpack = run(["restore", join(root, "backups", dumpFile), "--yes"], { TAR_FAILS: "-xzf", TAR_RC: "2" });
    assert.notEqual(unpack.code, 0);
    assert.match(unpack.out, /sudo tar -xzf[\s\S]*sudo deploy\/polarein restart/);
  } finally {
    for (const db of databases().filter(Boolean)) psql("postgres", `drop database if exists ${db} with (force)`);
    rmSync(root, { recursive: true, force: true });
  }
});
