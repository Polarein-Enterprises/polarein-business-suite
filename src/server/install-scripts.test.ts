/*
 * 7.8 GP-2: the logic of deploy/polarein, run for real in a throw-away folder with stub docker, curl, id, chown and sleep.
 * No container, image or volume is touched. What this can't show (a real server, certificate and database) is an owner step.
 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

// A stand-in docker: logs every call and keeps the little state the script asks about in files.
const DOCKER = `#!/bin/bash
echo "$*" >> "$S/log"
get() { cat "$S/$1" 2>/dev/null || echo "$2"; }
case "$*" in
  "compose version") ;;
  run*"/src/install_hinglish.py /out") [ -z "$FAIL_CONVERT" ] || exit 1 ;;
  "tag pbs-dedicated:prev pbs-dedicated:latest") echo old > "$S/latest" ;;
  tag*) ;;
  inspect*|"image inspect"*) echo sha256:old ;;
  *" ps -q web") echo c1 ;;
  *" build web") echo new > "$S/latest" ;;
  *"to_regclass('public.workspaces')"*) echo t ;;
  *"count(*) from workspaces"*) get workspaces 0 ;;
  *"to_regclass('public.schema_migrations')"*) [ -f "$S/applied" ] && echo t || echo f ;;
  *"name = '7.3-meetings.sql'"*) echo 1 ;;
  *"count(*) from schema_migrations"*) get applied 0 ;;
  *"count(*) from setup_state"*) get hashed 0 ;;
  *" pg_dump "*) [ -z "$FAIL_DUMP" ] || exit 1; echo DUMP ;;
  *" pg_restore -U "*) cat > /dev/null; [ -z "$FAIL_RESTORE" ] || exit 1 ;;
  *" pg_restore "*) cat > /dev/null ;;
  *"scripts/migrate.ts --mark"*) echo 1 > "$S/applied" ;;
  *"scripts/migrate.ts") if [ -n "$FAIL_MIGRATE" ]; then [ -z "$PARTIAL" ] || echo $(($(get applied 0) + 1)) > "$S/applied"; exit 1; fi; echo $(($(get applied 0) + \${NEW_MIGRATIONS:-1})) > "$S/applied" ;;
  *"scripts/import-workspace.ts"*) [ -z "$FAIL_IMPORT" ] || { echo "[import] tampered" >&2; exit 1; } ;;
  *"scripts/setup-token.ts"*) echo 1 > "$S/hashed"; echo "Setup token: ZZ-TOKEN" ;;
  *" exec -T web node "*) [ -z "$BAD_NEW" ] || [ "$(get latest old)" != new ] ;;
esac
`;
// The health check, or (with -o) a download from $S/remote that continues the file it is given, as curl -C - does.
const CURL = `#!/bin/bash
args="$*"; out=""; url=""
while [ $# -gt 0 ]; do case "$1" in -o) out=$2; shift ;; http*) url=$1 ;; esac; shift; done
if [ -z "$out" ]; then echo '{"ok":true}'; exit 0; fi
echo "$args" >> "$S/downloads"
[ -z "$FAIL_DOWNLOAD" ] || exit 22
name=\${url##*/}; have=0; [ -f "$out" ] && have=$(($(wc -c < "$out")))
if [ "$CUT" = "$name" ] && [ $have = 0 ]; then head -c 3 "$S/remote/$name" > "$out"; exit 18; fi
tail -c +$((have + 1)) "$S/remote/$name" >> "$out"
`;
const DF = `#!/bin/sh\necho head\necho "fs 1 1 \${DF_FREE:-99999999} 1% /"\n`;
const stubs: Record<string, string> = { docker: DOCKER, curl: CURL, df: DF, id: "#!/bin/sh\necho 0\n", chown: "#!/bin/sh\n", sleep: "#!/bin/sh\n", systemctl: '#!/bin/sh\necho "systemctl $*" >> "$S/log"\n[ -z "$NO_TIMERS" ]\n' };

const dirs: string[] = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

function server() {
  const root = mkdtempSync(join(tmpdir(), "zz-polarein-"));
  dirs.push(root);
  cpSync(join(process.cwd(), "deploy"), join(root, "deploy"), { recursive: true });
  const bin = join(root, "bin");
  mkdirSync(bin);
  mkdirSync(join(root, "systemd"));
  for (const [name, body] of Object.entries(stubs)) {
    writeFileSync(join(bin, name), body);
    chmodSync(join(bin, name), 0o755);
  }
  const at = (f: string) => join(root, f);
  return {
    at,
    set: (file: string, value: string | number) => writeFileSync(at(file), `${value}\n`),
    log: () => (existsSync(at("log")) ? readFileSync(at("log"), "utf8") : ""),
    clear: () => rmSync(at("log"), { force: true }),
    run(script: string, args: string[] = [], env: Record<string, string> = {}) {
      const r = spawnSync("bash", [at(`deploy/${script}`), ...args], {
        encoding: "utf8",
        input: "",
        env: { PATH: `${bin}:${process.env.PATH}`, S: root, PBS_BACKUP_DIR: at("backups"), PBS_SYSTEMD_DIR: at("systemd"), PBS_DOMAIN: "zz.example.test", PBS_HEALTH_TRIES: "2", PBS_MODELS_DIR: at("zz models"), NODE_ENV: "test", ...env },
      });
      return { code: r.status, out: r.stdout + r.stderr };
    },
  };
}
/** An installed server: .env written by the installer, then one workspace. */
function installed() {
  const s = server();
  assert.equal(s.run("install.sh").code, 0);
  s.set("workspaces", 1);
  s.clear();
  return s;
}
const order = (log: string, ...parts: string[]) => {
  const at = parts.map((p) => log.indexOf(p));
  assert.ok(at.every((n, i) => n >= 0 && (i === 0 || n > at[i - 1])), `expected in order: ${parts.join(" < ")}\n${log}`);
};

test("backups live outside everything a container mounts", () => {
  const script = readFileSync("deploy/polarein", "utf8");
  assert.match(script, /^BACKUPS="\$\{PBS_BACKUP_DIR:-\/var\/lib\/pbs-backups\}"$/m);
  assert.doesNotMatch(readFileSync("deploy/compose.dedicated.yaml", "utf8"), /pbs-backups/);
});

test("the scripts parse", () => {
  for (const f of ["deploy/polarein", "deploy/install.sh"]) execFileSync("bash", ["-n", f]);
});

test("install: private secrets never shown, schema order, one setup token; a second run changes nothing", () => {
  const s = server();
  const first = s.run("install.sh");
  assert.equal(first.code, 0, first.out);
  const env = readFileSync(s.at(".env"), "utf8");
  assert.equal(statSync(s.at(".env")).mode & 0o777, 0o600);
  const secrets = ["PBS_DB_PASSWORD", "APP_SECRET", "COLLAB_SECRET"].map((n) => new RegExp(`^${n}=([0-9a-f]{64})$`, "m").exec(env)![1]);
  assert.equal(new Set(secrets).size, 3);
  for (const v of secrets) assert.ok(!first.out.includes(v) && !s.log().includes(v));
  assert.doesNotMatch(env, /PBS_DEV_AUTOLOGIN|PBS_PLAIN_HTTP/);
  order(s.log(), "up -d --wait db", "build web", "create extension if not exists pg_trgm", "drizzle-kit push", "migrate.ts --mark 7.3-meetings.sql", "up -d --no-build", "setup-token.ts --yes");
  assert.equal(first.out.match(/ZZ-TOKEN/g)?.length, 1);

  s.clear();
  const again = s.run("install.sh");
  assert.equal(again.code, 0, again.out);
  assert.equal(readFileSync(s.at(".env"), "utf8"), env);
  assert.doesNotMatch(s.log(), /drizzle-kit|setup-token/);
  assert.doesNotMatch(again.out, /ZZ-TOKEN/);

  s.set("workspaces", 1);
  s.clear();
  const done = s.run("install.sh");
  assert.notEqual(done.code, 0);
  assert.match(done.out, /Already installed/);
  assert.doesNotMatch(s.log(), /build|migrate/);
});

test("install: a bad domain or a failing certificate stops it", () => {
  const bad = server();
  assert.notEqual(bad.run("install.sh", [], { PBS_DOMAIN: "https://x.test/y" }).code, 0);
  assert.ok(!existsSync(bad.at(".env")));
  const s = server();
  writeFileSync(s.at("bin/curl"), "#!/bin/sh\nexit 35\n");
  const r = s.run("install.sh");
  assert.notEqual(r.code, 0);
  assert.match(r.out, /does not answer over HTTPS/);
  assert.doesNotMatch(s.log(), /setup-token/);
});

test("install: a server without bzip2 (one speech model is packed with it) gets it, and an installed Docker is left alone", () => {
  const s = server();
  writeFileSync(s.at("bin/apt-get"), '#!/bin/sh\necho "apt-get $*" >> "$S/log"\n', { mode: 0o755 });
  writeFileSync(s.at("no-bzip2"), 'command() { [ "$2" != bzip2 ] && builtin command "$@"; }\n');
  const r = s.run("install.sh", [], { BASH_ENV: s.at("no-bzip2") });
  assert.equal(r.code, 0, r.out);
  assert.match(s.log(), /^apt-get install -y curl ca-certificates bzip2$/m);
});

test("update: backup read back before anything, then migrate and restart", () => {
  const s = installed();
  const r = s.run("polarein", ["update"]);
  assert.equal(r.code, 0, r.out);
  order(s.log(), "pg_dump", "pg_restore -f /dev/null", "build web", "scripts/migrate.ts", "up -d --no-build --force-recreate");
  assert.match(r.out, /database WAS changed \(1 migrations applied\)/);
  assert.equal(readdirSync(s.at("backups")).filter((f) => /^pbs-\d.*\.dump$/.test(f)).length, 1);
  assert.equal(statSync(s.at("backups")).mode & 0o777, 0o700, "only root can look in or swap files");
  assert.equal(statSync(s.at(`backups/${readdirSync(s.at("backups"))[0]}`)).mode & 0o777, 0o600);
});

test("update: an unhealthy new version goes back to the previous image and says where the backup is", () => {
  const s = installed();
  const r = s.run("polarein", ["update"], { BAD_NEW: "1", NEW_MIGRATIONS: "0" });
  assert.notEqual(r.code, 0);
  order(s.log(), "build web", "up -d --no-build --force-recreate", "tag pbs-dedicated:prev pbs-dedicated:latest");
  assert.match(s.log().split("tag pbs-dedicated:prev pbs-dedicated:latest")[1], /up -d --no-build --force-recreate/);
  assert.match(r.out, /previous version is running again and healthy/);
  assert.match(r.out, /database was NOT changed/);
  assert.match(r.out, /Backup from before the update: .*\.dump/);
  assert.doesNotMatch(s.log(), /dropdb|createdb|pg_restore -U|down|volume|prune/);
});

test("update: a failing migration says whether the database changed; a failing dump stops before the build", () => {
  for (const [PARTIAL, says] of [["", /database was NOT changed/], ["1", /database WAS partly changed/]] as const) {
    const s = installed();
    const r = s.run("polarein", ["update"], { FAIL_MIGRATE: "1", PARTIAL });
    assert.notEqual(r.code, 0);
    assert.match(r.out, says);
    assert.doesNotMatch(s.log(), /force-recreate|dropdb/);
    assert.match(s.log(), /tag pbs-dedicated:prev pbs-dedicated:latest/);
  }
  const s = installed();
  const r = s.run("polarein", ["update"], { FAIL_DUMP: "1" });
  assert.notEqual(r.code, 0);
  assert.doesNotMatch(s.log(), /build|migrate/);
});

test("the timers: a dump and a health check are set up; a failure there never stops the install; daily dumps are pruned apart", () => {
  const s = server();
  assert.equal(s.run("install.sh").code, 0);
  assert.deepEqual(readdirSync(s.at("systemd")).sort(), ["pbs-backup.service", "pbs-backup.timer", "pbs-health.service", "pbs-health.timer"]);
  assert.match(s.log(), /^systemctl enable --now pbs-backup\.timer pbs-health\.timer$/m);

  for (const env of [{ NO_TIMERS: "1" }, { PBS_SYSTEMD_DIR: "/dev/null/none" }] as Record<string, string>[]) {
    const r = server().run("install.sh", [], env);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /The timers could not be started/);
    assert.match(r.out, /ZZ-TOKEN/, "the setup link still comes");
  }

  const kept = installed();
  for (const n of ["daily-20200101-000000", "daily-20200102-000000", "20200101-000000"]) writeFileSync(kept.at(`backups/pbs-${n}.dump`), "x");
  const b = kept.run("polarein", ["backup", "--daily"], { BACKUP_KEEP: "2" });
  assert.equal(b.code, 0, b.out);
  const left = readdirSync(kept.at("backups")).filter((f) => f.endsWith(".dump"));
  assert.equal(left.filter((f) => f.startsWith("pbs-daily-")).length, 2);
  assert.ok(!left.includes("pbs-daily-20200101-000000.dump"));
  assert.ok(left.includes("pbs-20200101-000000.dump"), "a full backup is never pushed out by the daily ones");
});

test("backup keeps BACKUP_KEEP dumps; restore only goes into an empty install", () => {
  const s = installed();
  mkdirSync(s.at("backups"), { recursive: true });
  for (const n of ["20200101-000000", "20200102-000000"]) writeFileSync(s.at(`backups/pbs-${n}.dump`), "x");
  const b = s.run("polarein", ["backup"], { BACKUP_KEEP: "2" });
  assert.equal(b.code, 0, b.out);
  const left = readdirSync(s.at("backups")).filter((f) => /^pbs-\d.*\.dump$/.test(f)).sort();
  assert.equal(left.length, 2);
  assert.equal(left[0], "pbs-20200102-000000.dump");

  const dump = s.at(`backups/${left[1]}`);
  s.clear();
  const refused = s.run("polarein", ["restore", dump, "--yes"]);
  assert.match(refused.out, /already has a workspace/);
  assert.doesNotMatch(s.log(), /dropdb/);
  s.set("workspaces", 0);
  const unconfirmed = s.run("polarein", ["restore", dump]);
  assert.notEqual(unconfirmed.code, 0);
  assert.doesNotMatch(s.log(), /dropdb/);
  const ok = s.run("polarein", ["restore", dump, "--yes"]);
  assert.equal(ok.code, 0, ok.out);
  order(s.log(), "create role pbs_app nologin", "createdb -U pbs pbs_restored", "pg_restore -U pbs -d pbs_restored", "stop web collab", "rename to pbs_before_restore_", "scripts/migrate.ts", "up -d --no-build");
  assert.doesNotMatch(s.log(), /dropdb [^\n]* pbs$/m, "the database in use is never dropped");
  assert.match(ok.out, /kept as pbs_before_restore_\d{8}_\d{6}/);

  // Migrations that fail on the restored data put the old database back.
  rmSync(s.at("uploads"), { recursive: true, force: true });
  s.clear();
  const old = s.run("polarein", ["restore", dump, "--yes"], { FAIL_MIGRATE: "1" });
  assert.notEqual(old.code, 0);
  assert.match(old.out, /is back, unchanged/);
  order(s.log(), "scripts/migrate.ts", "rename to pbs_restored", "-c alter database pbs_before_restore_", "up -d --no-build");
});

test("import: into an empty install only, database first, then the app; a refusal leaves the server as it was", () => {
  const s = installed();
  const archive = s.at("ZZ full export.tar.gz");
  writeFileSync(archive, "x", { mode: 0o600 });
  for (const args of [["import"], ["import", s.at("missing.tar.gz")], ["import", s.at("deploy")]]) {
    const r = s.run("polarein", args);
    assert.notEqual(r.code, 0);
    assert.match(r.out, /Usage: .* import/);
  }
  assert.equal(s.log(), "");
  const full = s.run("polarein", ["import", archive]);
  assert.notEqual(full.code, 0);
  assert.match(full.out, /already has a workspace.*nothing was changed/);
  assert.doesNotMatch(s.log(), /build|migrate|import-workspace|stop|up -d --no-build/);

  s.set("workspaces", 0);
  s.clear();
  const bad = s.run("polarein", ["import", archive], { FAIL_IMPORT: "1" });
  assert.notEqual(bad.code, 0);
  assert.match(bad.out, /tampered[\s\S]*was not imported/);
  assert.doesNotMatch(s.log(), /stop|up -d --no-build|dropdb/);

  s.clear();
  const ok = s.run("polarein", ["import", archive]);
  assert.equal(ok.code, 0, ok.out);
  order(s.log(), "up -d --wait db", "build web", "scripts/migrate.ts", "export.tar.gz:/tmp/export.tar.gz:ro web pnpm exec tsx scripts/import-workspace.ts", "up -d --no-build");
  const copy = /-v (\S+):\/tmp\/export/.exec(s.log())![1];
  assert.ok(!existsSync(copy), "the readable copy is removed");
  assert.ok(existsSync(archive));
});

test("env-check refuses automatic sign-in and a readable .env, and prints no value", () => {
  const s = installed();
  assert.equal(s.run("polarein", ["env-check"]).code, 0);
  const env = readFileSync(s.at(".env"), "utf8");
  writeFileSync(s.at(".env"), `${env}PBS_DEV_AUTOLOGIN=1\n`);
  const r = s.run("polarein", ["env-check"]);
  assert.notEqual(r.code, 0);
  assert.match(r.out, /Remove PBS_DEV_AUTOLOGIN/);
  assert.doesNotMatch(r.out, /[0-9a-f]{64}/);
  writeFileSync(s.at(".env"), env);
  chmodSync(s.at(".env"), 0o644);
  assert.match(s.run("polarein", ["env-check"]).out, /read by others/);
});

const hasCompose = spawnSync("docker", ["compose", "version"]).status === 0;
test("compose file: only the proxy is published, no dev sign-in or plain http, realtime address built in", { skip: !hasCompose }, () => {
  // A copy with made-up values: `config` prints env files, so it must never see a real .env.
  const s = server();
  writeFileSync(s.at(".env"), "PBS_DOMAIN=zz.example.test\nPBS_DB_PASSWORD=made-up\n");
  const c = JSON.parse(execFileSync("docker", ["compose", "-f", s.at("deploy/compose.dedicated.yaml"), "--env-file", s.at(".env"), "config", "--format", "json"], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: "test" } }));
  assert.equal(c.name, "pbs-dedicated");
  assert.deepEqual(Object.entries(c.services).filter(([, v]) => (v as { ports?: unknown }).ports).map(([k]) => k), ["caddy"]);
  assert.deepEqual(c.services.caddy.ports.map((p: { published: string }) => p.published), ["80", "443"]);
  assert.equal(c.services.web.build.args.NEXT_PUBLIC_REALTIME_URL, "wss://zz.example.test");
  assert.equal(c.services.web.build.args.NEXT_PUBLIC_COLLAB_URL, "wss://zz.example.test/collab");
  assert.equal(c.services.db.image, "postgres:16");
  assert.doesNotMatch(JSON.stringify(c), /PBS_DEV_AUTOLOGIN|PBS_PLAIN_HTTP/);
});

// The speech files, with made-up contents: the copied script gets their checksums in place of the real ones.
const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
const SPEECH = [
  "diarization/3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx",
  "diarization/sherpa-onnx-pyannote-segmentation-3-0/model.onnx",
  "vad/silero_vad.onnx",
  "diarization/wespeaker_en_voxceleb_resnet34_LM.onnx",
  ...["config.json", "preprocessor_config.json", "tokenizer.json", "vocabulary.json", "model.bin"].map((f) => `faster-whisper/large-v3-turbo/${f}`),
];
function fakeSpeech(s: ReturnType<typeof server>) {
  rmSync(s.at("downloads"), { force: true }); // what an earlier install asked for
  const remote = s.at("remote");
  const member = "sherpa-onnx-pyannote-segmentation-3-0/model.onnx";
  mkdirSync(join(remote, "sherpa-onnx-pyannote-segmentation-3-0"), { recursive: true });
  writeFileSync(join(remote, member), "made-up segmentation");
  execFileSync("tar", ["-cjf", join(remote, "sherpa-onnx-pyannote-segmentation-3-0.tar.bz2"), "-C", remote, member]);
  const rows = SPEECH.map((path) => {
    const url = `https://zz.example.test/${path === SPEECH[1] ? "sherpa-onnx-pyannote-segmentation-3-0.tar.bz2" : path.split("/").pop()}`;
    const file = join(remote, url.split("/").pop()!);
    if (path !== SPEECH[1]) writeFileSync(file, `made-up ${path}`);
    const body = readFileSync(file);
    return [sha(body), body.length, path, url, ...(path === SPEECH[1] ? [member, sha("made-up segmentation")] : [])].join(" ");
  });
  const script = readFileSync(s.at("deploy/polarein"), "utf8");
  writeFileSync(s.at("deploy/polarein"), script.replace(/^speech_files\(\) \{[\s\S]*?^\}$/m, `speech_files() {\n  cat <<EOF\n${rows.join("\n")}\nEOF\n}`));
}
const downloads = (s: ReturnType<typeof server>) => (existsSync(s.at("downloads")) ? readFileSync(s.at("downloads"), "utf8").trim().split("\n") : []);
const inPlace = (s: ReturnType<typeof server>) => SPEECH.filter((p) => existsSync(s.at(`zz models/${p}`)));

test("speech models: the real list is pinned, and compose points at the files in it", () => {
  const script = readFileSync("deploy/polarein", "utf8");
  assert.match(script, /resolve\/4df90f75321148c3a29a9e2351b7ddf8f5b115a8\n/);
  assert.match(script, /^e76620f83d5f5b69efd3d87e3dc180c1bd21df9fbebacfd4335e5e1efcc018da 1617884929 \$w\/model\.bin /m);
  const compose = readFileSync("deploy/compose.dedicated.yaml", "utf8");
  for (const p of SPEECH.slice(0, 3)) assert.ok(compose.includes(`: /models/${p}\n`), p);
  assert.ok(compose.includes("WHISPER_MODEL: /models/faster-whisper/large-v3-turbo\n"));
});

test("speech models: install fetches them after the setup link; readable; present files are left, a damaged one is fetched again", () => {
  const s = server();
  fakeSpeech(s);
  const r = s.run("install.sh");
  assert.equal(r.code, 0, r.out);
  assert.ok(r.out.indexOf("ZZ-TOKEN") < r.out.indexOf("Downloading the speech models"), r.out);
  assert.deepEqual(inPlace(s), SPEECH, r.out);
  assert.equal(readFileSync(s.at(`zz models/${SPEECH[1]}`), "utf8"), "made-up segmentation");
  for (const p of SPEECH) assert.equal(statSync(s.at(`zz models/${p}`)).mode & 0o777, 0o644, p);
  for (const d of ["zz models", "zz models/faster-whisper/large-v3-turbo", "zz models/diarization", "zz models/vad"]) assert.equal(statSync(s.at(d)).mode & 0o777, 0o755, d);
  assert.deepEqual(readdirSync(s.at("zz models")).sort(), ["diarization", "faster-whisper", "vad"]);

  rmSync(s.at("downloads"));
  assert.equal(s.run("polarein", ["speech-models"]).code, 0);
  assert.equal(downloads(s).length, 0);
  writeFileSync(s.at(`zz models/${SPEECH[2]}`), "damaged");
  s.set("workspaces", 1);
  assert.equal(s.run("polarein", ["update"]).code, 0);
  assert.equal(downloads(s).length, 0, "update only fetches what is missing");
  assert.equal(s.run("polarein", ["speech-models"]).code, 0);
  assert.equal(downloads(s).length, 1);
  rmSync(s.at(`zz models/${SPEECH[2]}`));
  assert.match(s.run("polarein", ["env-check"]).out, /speech model files are missing/);
  assert.equal(s.run("polarein", ["update"]).code, 0);
  assert.deepEqual(inPlace(s), SPEECH);
  assert.doesNotMatch(s.run("polarein", ["env-check"]).out, /missing/);
});

test("speech models: a broken download continues; half a model never gets the model's name", () => {
  const s = installed();
  fakeSpeech(s);
  const cut = s.run("polarein", ["speech-models"], { CUT: "model.bin" });
  assert.notEqual(cut.code, 0);
  assert.match(cut.out, /Run the command again/);
  assert.ok(!existsSync(s.at("zz models/faster-whisper/large-v3-turbo")));
  assert.equal(statSync(s.at("zz models/.partial/model.bin")).size, 3);
  rmSync(s.at("downloads"));
  const again = s.run("polarein", ["speech-models"]);
  assert.equal(again.code, 0, again.out);
  assert.equal(downloads(s).length, 1);
  assert.match(downloads(s)[0], / -C - .*model\.bin$/);
  assert.deepEqual(inPlace(s), SPEECH);
  assert.equal(readFileSync(s.at(`zz models/${SPEECH.at(-1)}`), "utf8"), `made-up ${SPEECH.at(-1)}`);
});

test("speech models: wrong content is not kept; no space downloads nothing; a failed download does not fail the install or update", () => {
  const wrong = installed();
  fakeSpeech(wrong);
  writeFileSync(wrong.at("remote/model.bin"), "somebody else's file");
  const w = wrong.run("polarein", ["speech-models"]);
  assert.notEqual(w.code, 0);
  assert.match(w.out, /Wrong checksum, not kept/);
  assert.ok(!existsSync(wrong.at("zz models/.partial/model.bin")) && !existsSync(wrong.at("zz models/faster-whisper/large-v3-turbo")));

  const full = installed();
  fakeSpeech(full);
  const n = full.run("polarein", ["speech-models"], { DF_FREE: "1000" });
  assert.notEqual(n.code, 0);
  assert.match(n.out, /Not enough free space/);
  assert.equal(downloads(full).length, 0);

  const s = server();
  fakeSpeech(s);
  const r = s.run("install.sh", [], { FAIL_DOWNLOAD: "1" });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Try again: sudo deploy\/polarein speech-models/);
  assert.deepEqual(inPlace(s), []);
  s.set("workspaces", 1);
  const u = s.run("polarein", ["update"], { FAIL_DOWNLOAD: "1" });
  assert.equal(u.code, 0, u.out);
  assert.match(u.out, /Try again/);
});

test("speech models: the Hinglish model is converted in a throw-away container from a pinned revision; a failure stops nothing", () => {
  const cfg = JSON.parse(readFileSync("docker/stt-faster-whisper/hinglish-model.json", "utf8"));
  assert.match(cfg.revision, /^[0-9a-f]{40}$/);
  for (const [name, digest] of Object.entries(cfg.files)) assert.match(digest as string, /^[0-9a-f]{64}$/, name);
  for (const p of [...cfg.packages, cfg.torch.package]) assert.match(p, /==/);

  const s = installed();
  fakeSpeech(s);
  cpSync(join(process.cwd(), "docker/stt-faster-whisper"), s.at("docker/stt-faster-whisper"), { recursive: true });
  assert.equal(s.run("polarein", ["speech-models"]).code, 0);
  assert.match(s.log(), new RegExp(`^run --rm -v .*stt-faster-whisper:/src:ro -v .*/faster-whisper:/out ${cfg.image} python -I /src/install_hinglish.py /out$`, "m"));
  const failed = s.run("polarein", ["speech-models"], { FAIL_CONVERT: "1" });
  assert.equal(failed.code, 0, failed.out);
  assert.match(failed.out, /Hinglish meetings use large-v3-turbo/);

  mkdirSync(s.at("zz models/faster-whisper/hinglish"), { recursive: true });
  writeFileSync(s.at("zz models/faster-whisper/hinglish/model.bin"), "x");
  writeFileSync(s.at("zz models/faster-whisper/hinglish/pbs-model.json"), JSON.stringify({ revision: cfg.revision }));
  s.clear();
  assert.equal(s.run("polarein", ["speech-models"]).code, 0);
  assert.doesNotMatch(s.log(), /install_hinglish/);
});
