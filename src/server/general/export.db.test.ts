/*
 * 7.8 GP-4/GP-5: export, import and purge. Makes its own two databases (pbs_78_exp_a and _b, on the DATABASE_URL server, with the
 * schema copied from the DATABASE_URL database by pg_dump) and its own temporary upload, meetings and export folders; all are
 * removed at the end. Skips without DATABASE_URL. Run alone:
 *   pnpm exec tsx --env-file=.env --test src/server/general/export.db.test.ts
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createWriteStream, existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { gunzipSync } from "node:zlib";
import { copySchema } from "../test-support/copy-schema";
import postgres from "postgres";
import { importWorkspace } from "../../../scripts/import-workspace";
import { ORDER } from "../../../scripts/migrate-lib";
import { type ArchiveInput, writeArchive } from "./archive";
import { EXPORT_FORMAT, inside, issueDownload, reapExports, requestExport, rowJson, runExportJob, scope, type Sql, takeDownload } from "./export";
import { exportedTables, MANIFEST, ruleFor } from "./manifest";
import { purgeDue, purgeWorkspace } from "./purge";

const base = process.env.DATABASE_URL;
const skip = !base;
const DBS = ["pbs_78_exp_a", "pbs_78_exp_b"];
const urlOf = (db: string) => Object.assign(new URL(base!), { pathname: `/${db}` }).toString();
const quiet = () => {};
const sha = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");

let admin: Sql;
let a: Sql;
let b: Sql;
let tmp = "";
const dir = (name: string) => path.join(tmp, name);
const fresh = (db: string) => {
  execFileSync("psql", ["-q", "-d", urlOf("postgres"), "-c", `drop database if exists ${db} with (force)`, "-c", `create database ${db}`]);
  copySchema(base!, urlOf(db));
};

before(async () => {
  if (skip) return;
  tmp = await mkdtemp(path.join(tmpdir(), "pbs-exp-"));
  Object.assign(process.env, { UPLOAD_DIR: dir("uploads-a"), MEETINGS_DATA_DIR: dir("meetings-a"), EXPORT_DIR: dir("exports"), DATABASE_URL: urlOf(DBS[0]) });
  for (const d of ["uploads-a", "uploads-b", "meetings-a", "exports"]) await mkdir(dir(d), { recursive: true });
  admin = postgres(base!, { max: 1, onnotice: quiet });
  for (const db of DBS) fresh(db);
  a = postgres(urlOf(DBS[0]), { max: 3, onnotice: quiet });
  b = postgres(urlOf(DBS[1]), { max: 2, onnotice: quiet });
});
after(async () => {
  if (skip) return;
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
  await a.end();
  await b.end();
  for (const db of DBS) await admin.unsafe(`drop database if exists ${db} with (force)`);
  await admin.end();
  await rm(tmp, { recursive: true, force: true });
});

/* ---- A generic seeder: at least one row in every table, secrets planted in every column that may not leave. ---- */

/** Values the CHECK constraints need, per table. */
const VALUES: Record<string, Record<string, unknown>> = {
  users: { role: "member", custom_role_id: null },
  files: { storage: "app", storage_key: "2026/01/zz-seeded" },
  client_view_scopes: { field_ids: ["7d444840-9dc0-41d1-b5d4-9c9c9c9c9c9c"] },
  recording_gaps: { start_ms: 1, end_ms: 2 },
  calendar_events: { status: "confirmed", my_response: "none", attendees: [] },
  push_subscriptions: { endpoint: "https://zz.example/ZZSECRET-push_subscriptions-endpoint" },
  api_tokens: { token_prefix: "zzpref", token_hash: "5ec2e7".padEnd(64, "a") },
  mcp_oauth_clients: { redirect_uris: ["https://zz.example/cb"] },
  api_token_scopes: { scope_type: "table", teamspace_id: null },
  invitations: { email: "zz-invitee@example.com" },
  setup_state: { singleton: true },
  calendar_working_hours: { weekday: 1, start_minute: 60, end_minute: 120 },
  calendar_sources: { kind: "table" },
  drive_folder_mappings: { page_id: null },
  view_shares: { team_id: null },
  page_shares: { teamspace_id: null, team_id: null, scope: "user", level: "view" },
  object_links: { teamspace_id: null, kind: "user" },
  workflows: { status: "active" },
  alert_rules: { channels: ["inbox"] },
  connector_events: { endpoint_id: null },
};

type Column = { table_name: string; column_name: string; data_type: string; udt_name: string; is_nullable: string; column_default: string | null; max: number | null };
type Seeded = { secrets: string[]; ids: Record<string, Record<string, unknown>>; failed: string[] };

/** Returns what was planted. */
async function seed(sql: Sql, tag: string): Promise<Seeded> {
  const columns = await sql<Column[]>`
    select table_name, column_name, data_type, udt_name, is_nullable, column_default, character_maximum_length as max
    from information_schema.columns where table_schema = current_schema() and is_generated = 'NEVER' and is_identity = 'NO' order by ordinal_position`;
  const fks = await sql<{ tbl: string; col: string; ref: string; refcol: string }[]>`
    select c.conrelid::regclass::text as tbl, a.attname as col, c.confrelid::regclass::text as ref, f.attname as refcol
    from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
    join pg_attribute f on f.attrelid = c.confrelid and f.attnum = c.confkey[1] where c.contype = 'f'`;
  const enums = new Map((await sql<{ t: string; v: string }[]>`select t.typname as t, min(e.enumlabel) as v from pg_type t join pg_enum e on e.enumtypid = t.oid group by 1`).map((r) => [r.t, r.v]));
  const checks = new Map<string, string>();
  for (const c of await sql<{ tbl: string; def: string }[]>`select conrelid::regclass::text as tbl, pg_get_constraintdef(oid) as def from pg_constraint where contype = 'c'`)
    checks.set(c.tbl, `${checks.get(c.tbl) ?? ""} ${c.def}`);

  const out: Seeded = { secrets: [], ids: {}, failed: [] };
  let n = 0;
  // The OAuth client is global (last in the manifest) but grants point at it.
  const order = [...MANIFEST].sort((x, y) => Number(y.table === "mcp_oauth_clients") - Number(x.table === "mcp_oauth_clients"));
  for (const { table } of order) {
    if (["setup_state", "schema_migrations", "service_heartbeats"].includes(table)) continue;
    const rule = ruleFor(table);
    const row: Record<string, unknown> = {};
    for (const c of columns.filter((c) => c.table_name === table)) {
      const fk = fks.find((f) => f.tbl === table && f.col === c.column_name);
      const hidden = rule.secret?.[c.column_name] || (rule.excluded && ["text", "character varying"].includes(c.data_type));
      const fixed = VALUES[table]?.[c.column_name];
      const inCheck = new RegExp(`\\b${c.column_name}\\b[^)]*?(?:ANY|=)[^']*'([^']*)'`).exec(checks.get(table) ?? "")?.[1];
      let value: unknown;
      if (fixed !== undefined) {
        // Unique per organisation: the second one gets its own.
        value = typeof fixed === "string" && rule.secret?.[c.column_name] ? `${fixed.slice(0, -3)}${tag === "one" ? "111" : "222"}` : fixed;
        if (rule.secret?.[c.column_name]) out.secrets.push(value as string);
      }
      else if (fk) value = rule.defer?.includes(c.column_name) ? undefined : out.ids[fk.ref]?.[fk.refcol];
      // 7.9: outbox_events and row_change_log carry the organisation without a foreign key.
      else if (c.column_name === "workspace_id") value = out.ids.workspaces?.id;
      else if (c.data_type === "USER-DEFINED") value = enums.get(c.udt_name);
      else if (inCheck !== undefined && c.data_type === "text") value = c.column_default === null && c.is_nullable === "NO" ? inCheck : undefined;
      else if (hidden && ["text", "character varying"].includes(c.data_type)) {
        value = `ZZSECRET-${tag}-${table}-${c.column_name}`.slice(0, c.max ?? 200);
        out.secrets.push(value as string);
      } else if (c.column_name === "id" && c.data_type === "text") value = `zz-${tag}-${table}`;
      else if (c.column_default !== null) value = undefined;
      else if (c.data_type === "uuid") value = c.is_nullable === "NO" ? randomUUID() : undefined;
      else if (c.data_type === "boolean") value = false;
      else if (["integer", "bigint", "smallint", "real", "double precision", "numeric"].includes(c.data_type)) value = 1;
      else if (c.data_type.startsWith("timestamp")) value = c.is_nullable === "NO" ? "2030-01-02T03:04:05.123456Z" : undefined;
      else if (c.data_type === "date") value = "2030-01-02";
      else if (c.data_type === "time without time zone") value = "09:00";
      else if (c.data_type === "bytea") value = randomBytes(64);
      else if (c.data_type === "jsonb") value = c.is_nullable === "NO" ? {} : undefined;
      else if (c.data_type === "ARRAY") value = c.is_nullable === "NO" ? "{}" : undefined;
      else if (c.data_type === "tsvector") value = undefined;
      else value = c.is_nullable === "NO" ? `ZZ ${tag} ${++n}`.slice(0, c.max ?? 100) : undefined;
      if (value !== undefined) row[c.column_name] = value;
    }
    const names = Object.keys(row);
    try {
      const what = names.length ? `(${names.map((x) => `"${x}"`).join(",")}) values (${names.map((_, i) => `$${i + 1}`).join(",")})` : "default values";
      const [made] = await sql.unsafe(`insert into "${table}" ${what} returning *`, names.map((x) => row[x]) as never[]);
      out.ids[table] = made;
    } catch (e) {
      out.failed.push(`${table}: ${(e as Error).message}`);
    }
  }
  return out;
}

/** Every exported row of one workspace, as the database writes it, with secrets and regenerated tokens left out. */
async function dump(sql: Sql, workspaceId: string) {
  const all: Record<string, string[]> = {};
  for (const r of exportedTables()) {
    const { where, params } = scope(r.table, workspaceId);
    all[r.table] = (await sql.unsafe(`select ${rowJson(r.table)} as j from "${r.table}" t where ${where}`, params)).map((x) => x.j as string).sort();
  }
  return all;
}
async function tree(root: string, under = ""): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const e of await readdir(path.join(root, under), { withFileTypes: true }).catch(() => [])) {
    const rel = path.join(under, e.name);
    if (e.isDirectory()) Object.assign(out, await tree(root, rel));
    else out[rel] = sha(await readFile(path.join(root, rel)));
  }
  return out;
}
const person = async (sql: Sql, workspaceId: string, role: string, email: string, extra = "") => {
  const [u] = await sql<{ id: string }[]>`insert into users (workspace_id, email, name, role) values (${workspaceId}, ${email}, ${`ZZ ${role}${extra}`}, ${role}) returning id`;
  return { id: u.id, workspaceId };
};

/* ---- Archive helpers for the hostile cases. ---- */
type Entry = { name: string; data: Buffer };
/** Our own reader is under test elsewhere; this is a plain walk over the ustar blocks. */
function entriesOf(gz: Buffer): Entry[] {
  const t = gunzipSync(gz);
  const out: Entry[] = [];
  for (let at = 0; t[at]; ) {
    const field = (from: number, len: number) => t.subarray(at + from, at + from + len).toString().replace(/\0.*$/s, "");
    const size = parseInt(field(124, 12), 8);
    const prefix = field(345, 155);
    out.push({ name: (prefix ? `${prefix}/` : "") + field(0, 100), data: t.subarray(at + 512, at + 512 + size) });
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return out;
}
async function pack(file: string, entries: Entry[]) {
  await writeArchive(createWriteStream(file), entries.map((e): ArchiveInput => ({ name: e.name, size: e.data.length, data: e.data })));
  return file;
}
const edit = (entries: Entry[], name: string, change: (json: any) => void) =>
  entries.map((e) => {
    if (e.name !== name) return e;
    const json = JSON.parse(e.data.toString());
    change(json);
    return { name, data: Buffer.from(JSON.stringify(json)) };
  });

test("storage paths cannot leave their folder, through the key or a link", { skip }, async () => {
  const root = dir("uploads-a");
  for (const bad of ["../x", "a/../../x", "/etc/passwd", "a//b", ".hidden", "a/.import-1/b", "a\\b", ""]) assert.equal(await inside(root, bad), null, bad);
  await symlink(tmpdir(), path.join(root, "link"));
  assert.equal(await inside(root, "link/x"), null);
  await rm(path.join(root, "link"));
  assert.equal(await inside(root, "2026/01/abc"), path.join(root, "2026/01/abc"));
});

test("export, download, import and purge", { skip, timeout: 240_000 }, async () => {
  const one = await seed(a, "one");
  assert.deepEqual(one.failed, [], "every table has a row");
  const ws = one.ids.workspaces.id as string;
  const [{ name: wsName }] = await a`update workspaces set name = 'ZZ Export One', settings = ${JSON.stringify({ "workspace.timezone": "Asia/Kolkata", email: { mode: "smtp", smtp: { host: "smtp.example.com", pass: "ZZSECRET-smtp-pass" } } })}::text::jsonb where id = ${ws} returning name`;
  one.secrets.push("ZZSECRET-smtp-pass", "ZZSECRET-form-link", one.ids.sessions.id as string);
  const seededUser = one.ids.users.id as string;
  const owner = { id: seededUser, workspaceId: ws };
  await a`update users set role = 'owner', email = 'zz-owner@example.com' where id = ${seededUser}`;
  const second = await person(a, ws, "owner", "zz-second@example.com", " second");
  const adminUser = await person(a, ws, "admin", "zz-admin@example.com");
  const member = await person(a, ws, "member", "zz-member@example.com");
  const former = await person(a, ws, "owner", "zz-former@example.com", " former");
  await a`update users set role = 'admin' where id = ${former.id}`;

  // Deferred columns, user ids inside JSON, a page tree, and a document.
  const page = one.ids.pages.id as string;
  const [child] = await a<{ id: string }[]>`insert into pages (workspace_id, teamspace_id, parent_id, title, created_by, position, props)
    values (${ws}, ${one.ids.teamspaces.id as string}, ${page}, 'ZZ child', ${owner.id}, 'a1', ${JSON.stringify({ people: [member.id], big: 12345678901234 })}::text::jsonb) returning id`;
  await a`update users set client_company_id = ${one.ids.client_companies.id as string} where id = ${member.id}`;
  await a`update teamspaces set progress_table = ${page} where id = ${one.ids.teamspaces.id as string}`;
  await a`update notifications set push_state = 'pending', email_state = 'pending', detail = ${JSON.stringify({ message: "ZZ form is open", href: "/f/ZZSECRET-form-link" })}::text::jsonb`;
  await a`update reminders set remind_at = now() - interval '1 day', sent_at = null`;
  await a`update database_forms set opens_at = now() - interval '1 day'`;

  // Files: two real ones, one gone from disk, and audio (never carried).
  const fileRow = async (key: string, bytes: Buffer | null) => {
    if (bytes) {
      await mkdir(path.dirname(path.join(dir("uploads-a"), key)), { recursive: true });
      await writeFile(path.join(dir("uploads-a"), key), bytes);
    }
    await a`insert into files (workspace_id, page_id, name, mime, size, storage_key, created_by) values (${ws}, ${child.id}, 'ZZ.bin', 'application/octet-stream', ${bytes?.length ?? 1}, ${key}, ${owner.id})`;
  };
  await a`delete from file_moves where workspace_id = ${ws}`;
  await a`update files set storage = 'drive', drive_file_id = 'zz-drive', storage_key = null where workspace_id = ${ws}`;
  await fileRow(`2026/01/${randomUUID()}`, randomBytes(100_000));
  await fileRow(`forms/2026/02/${randomUUID()}`, Buffer.from("ZZ form upload"));
  await fileRow(`2026/03/${randomUUID()}`, null);
  const audio = `ws/${ws}/${one.ids.recordings.id}/mic.webm`;
  const voice = `ws/${ws}/voice/${owner.id}.webm`;
  for (const k of [audio, voice]) {
    await mkdir(path.dirname(path.join(dir("meetings-a"), k)), { recursive: true });
    await writeFile(path.join(dir("meetings-a"), k), "ZZSECRET-audio");
  }
  one.secrets.push("ZZSECRET-audio");
  await a`update recording_chunks set storage_key = ${audio}`;
  await a`update voice_profiles set sample_key = ${voice}`;

  /* Who may ask. */
  const two = await seed(a, "two"); // a second organisation, which nothing below may touch
  assert.deepEqual(two.failed.filter((f) => !/^(sessions|login_tokens|form_rate_limits|mcp_oauth_clients|meeting_jobs):/.test(f)), []);
  const ws2 = two.ids.workspaces.id as string;
  await a`update users set role = 'owner', email = 'zz-owner@example.com' where id = ${two.ids.users.id as string}`; // the same person in both
  const otherOwner = await person(a, ws2, "owner", "zz-other-owner@example.com", " other");
  await mkdir(dir("uploads-a/2027/01"), { recursive: true });
  const otherKey = `2027/01/${randomUUID()}`;
  await writeFile(path.join(dir("uploads-a"), otherKey), "ZZ other organisation");
  await a`delete from file_moves where workspace_id = ${ws2}`;
  await a`update files set storage_key = ${otherKey} where workspace_id = ${ws2}`;
  await a`delete from workspace_exports`; // the seeded ones are queued jobs
  const otherBefore = await dump(a, ws2);
  // A form token or notification link of the other organisation is its own business.
  assert.equal(otherBefore.pages.length, 1);

  for (const who of [adminUser, member, former, otherOwner, { id: otherOwner.id, workspaceId: ws }])
    await assert.rejects(requestExport(a, who.workspaceId === ws2 && who.id === otherOwner.id ? { id: otherOwner.id, workspaceId: ws } : who, wsName), /Only organisation owners/);
  await assert.rejects(requestExport(a, owner, "wrong name"), /name exactly/);
  const exportId = await requestExport(a, owner, wsName);
  await assert.rejects(requestExport(a, second, wsName), /already being made/);
  const told = await a`select user_id from notifications where source_id = ${`workspace_export:${exportId}`}`;
  assert.deepEqual(told.map((r) => r.user_id).sort(), [owner.id, second.id].sort(), "every owner is told");
  assert.equal((await a`select 1 from audit_log where action = 'workspace.export_requested' and workspace_id = ${ws}`).length, 1);
  /** The export's own traces in the source, so it can be compared with the copy. */
  const forget = async () => {
    await a`delete from notifications where source_id like 'workspace_export:%'`;
    await a.begin(async (tx) => {
      await tx`select set_config('pbs.purge', 'on', true)`;
      await tx`delete from audit_log where action like 'workspace.export%'`;
    });
  };
  await forget();
  const before_ = await dump(a, ws);

  /* A crash in the middle: no room, then a killed process. */
  assert.equal(await runExportJob(a, { freeBytes: 10 }), true);
  assert.match((await a`select error from workspace_exports where id = ${exportId}`)[0].error, /free disk space/);
  assert.deepEqual(await readdir(dir("exports")), []);
  const dead = `${randomBytes(24).toString("hex")}.tar.gz`;
  const [killed] = await a`insert into workspace_exports (workspace_id, requested_by, status, file_name, updated_at) values (${ws}, ${owner.id}, 'running', ${dead}, now() - interval '5 minutes') returning id`;
  await writeFile(path.join(dir("exports"), `${dead}.part`), "half an archive");
  await reapExports(a);
  assert.equal((await a`select status from workspace_exports where id = ${killed.id}`)[0].status, "failed");
  assert.deepEqual(await readdir(dir("exports")), []);
  await a`delete from workspace_exports where id in (${killed.id}, ${exportId})`;
  const id = await requestExport(a, owner, wsName);
  await forget();
  assert.equal(await runExportJob(a), true);
  const [job] = await a`select * from workspace_exports where id = ${id}`;
  assert.equal(job.status, "ready", job.error);
  assert.match(job.file_name, /^[0-9a-f]{48}\.tar\.gz$/);
  const file = path.join(dir("exports"), job.file_name);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  const archive = await readFile(file);
  const raw = gunzipSync(archive);
  for (const secret of one.secrets) assert.equal(raw.includes(secret), false, `${secret} is in the archive`);
  assert.equal(raw.includes("ZZSECRET-"), false);
  assert.equal(raw.includes(ws2), false, "nothing of the other organisation");
  assert.ok(one.secrets.length > 30, `${one.secrets.length} secrets planted`);

  /* Who may download. */
  for (const who of [adminUser, member, former, { id: otherOwner.id, workspaceId: ws }, otherOwner, second]) await assert.rejects(issueDownload(a, who, id));
  const token = await issueDownload(a, owner, id);
  for (const who of [adminUser, member, former, { id: otherOwner.id, workspaceId: ws }, otherOwner, second]) assert.equal(await takeDownload(a, who, id, token), null);
  assert.equal(await takeDownload(a, owner, id, "x".repeat(43)), null);

  // The real action and route, with the signed-in person stubbed; the database is drizzle's own client.
  const req = createRequire(`${process.cwd()}/src/server/x.ts`);
  const stub = (spec: string, exports: object) => {
    const f = spec.startsWith(".") ? `${process.cwd()}/src/server/${spec.slice(2)}.ts` : req.resolve(spec);
    req.cache[f] = { id: f, filename: f, loaded: true, exports } as never;
  };
  let me: object = { ...adminUser, role: "admin" };
  stub("server-only", {});
  stub("next/cache", { revalidatePath: quiet });
  stub("next/navigation", { redirect: () => assert.fail("redirect") });
  stub("./session", { getCurrentUser: async () => me, getSignedInUser: async () => me });
  const actions = req(`${process.cwd()}/src/server/export-actions.ts`) as typeof import("../export-actions");
  const { POST } = req(`${process.cwd()}/src/app/api/organisation/exports/[id]/route.ts`) as typeof import("../../app/api/organisation/exports/[id]/route");
  const post = (t: string, origin = "http://zz.example") => {
    const body = new FormData();
    body.set("token", t);
    return POST(new Request(`http://zz.example/api/organisation/exports/${id}`, { method: "POST", body, headers: { origin, host: "zz.example" } }), { params: Promise.resolve({ id }) });
  };
  assert.equal((await actions.createExportDownload(id)).ok, false, "an admin");
  assert.equal((await actions.requestWorkspaceExport(wsName)).ok, false);
  await assert.rejects(actions.listWorkspaceExports());
  assert.equal((await post(token)).status, 403);
  me = { ...owner, role: "owner" };
  assert.deepEqual((await actions.listWorkspaceExports()).map((r) => [r.status, r.mine]), [["ready", true]]);
  const issued = await actions.createExportDownload(id);
  assert.ok(issued.ok);
  assert.equal((await post(issued.token, "http://evil.example")).status, 403);
  assert.equal((await post(token)).status, 404, "a newer token replaces the older one");
  const res = await post(issued.token);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(sha(Buffer.from(await res.arrayBuffer())), sha(archive));
  assert.equal((await post(issued.token)).status, 404, "one download only");
  assert.equal(existsSync(file), false);

  /* Import: hostile and broken archives leave nothing behind. */
  process.env.UPLOAD_DIR = dir("uploads-b");
  const good = entriesOf(archive);
  const b64 = dir("case.tar.gz");
  const tryImport = (p: string) => importWorkspace({ url: urlOf(DBS[1]), archive: p, log: quiet });
  const nothing = async () => {
    assert.equal(Number((await b`select (select count(*) from workspaces) + (select count(*) from users) + (select count(*) from pages) as n`)[0].n), 0);
    assert.deepEqual(await tree(dir("uploads-b")), {});
    assert.deepEqual(await readdir(dir("uploads-b")).then((l) => l.filter((f) => f.startsWith(".import-"))), []);
  };
  const cases: [string, Entry[], RegExp][] = [
    ["newer format", edit(good, "meta.json", (m) => (m.format = EXPORT_FORMAT + 1)), /newer version/],
    ["newer migration", edit(good, "meta.json", (m) => (m.migrations = [...ORDER, "9.9-later.sql"])), /newer version/],
    ["unknown column", edit(good, "meta.json", (m) => m.columns.pages.push("later_column")), /newer version/],
    ["excluded table", edit(good, "meta.json", (m) => (m.columns.sessions = ["id"])), /never imported/],
    ["extra entry", [...good.slice(0, -1), { name: "rows/sessions/000001.jsonl", data: Buffer.from("{}") }, good.at(-1)!], /never imported/],
    ["cut short (a crash mid-import)", good.slice(0, -1), /cut short/],
    ["changed file", good.map((e) => (e.name.startsWith("files/forms/") ? { ...e, data: Buffer.from("ZZ form uplXad") } : e)), /checksums/],
    ["missing rows", good.filter((e) => !e.name.startsWith("rows/favorites/")), /missing or extra/],
    ["unsafe stored path", good.map((e) => (e.name === "rows/recording_chunks/000001.jsonl" ? { ...e, data: Buffer.from(e.data.toString().replace(audio, "../../etc/passwd")) } : e)), /unsafe/],
    ["not an export", [{ name: "hello.txt", data: Buffer.from("hi") }], /not a PBS export/],
  ];
  for (const [what, entries, why] of cases) {
    await assert.rejects(tryImport(await pack(b64, entries)), why, what);
    await nothing();
  }
  await writeFile(b64, archive.subarray(0, archive.length - 500));
  await assert.rejects(tryImport(b64), /cut short|damaged/);
  await nothing();

  // Exported while marked for deletion (and overdue): the copy must not be due for purging. The comparison below holds both null.
  const marked = good.map((e) => (e.name === "rows/workspaces/000001.jsonl" ? { ...e, data: Buffer.from(e.data.toString().replace('"deleted_at": null', '"deleted_at": "2020-01-01T00:00:00Z"').replace('"purge_after": null', '"purge_after": "2020-01-08T00:00:00Z"')) } : e));
  assert.equal(marked.filter((e) => e.data.includes("2020-01-08")).length, 1);
  const result = await tryImport(await pack(b64, marked));
  assert.equal(result.workspaceId, ws);
  assert.equal(result.missing.length, 1);
  const after_ = await dump(b, ws);
  // What an import changes on purpose: nothing is left to send, past reminders and openings are cleared, form links leave notifications.
  const same = (rows: Record<string, string[]>) =>
    Object.fromEntries(
      Object.entries(rows).map(([t, list]) => [
        t,
        list.map((j) => {
          const r = JSON.parse(j);
          if (t === "notifications") for (const k of ["delivery_state", "push_state", "email_state"]) delete r[k];
          if (t === "reminders") delete r.sent_at;
          if (t === "database_forms") (delete r.opens_at, delete r.opens_repeat);
          if (t === "workspace_exports") delete r.updated_at;
          // 7.9: a restored server starts quiet (asserted below).
          const quietened = { alert_rules: ["checked_at"], alert_rule_fires: ["delivered_at"], connections: ["status"], webhook_endpoints: ["status"], workflows: ["status", "next_run_at"], workflow_runs: ["status", "finished_at"], workflow_steps: ["status", "next_at", "resume_at"] }[t];
          for (const k of quietened ?? []) delete r[k];
          return JSON.stringify(r);
        }).sort(),
      ]),
    );
  const [x, y] = [same(before_), same(after_)];
  for (const t of Object.keys(x)) assert.deepEqual(y[t], x[t], t);
  for (const t of Object.keys(x)) assert.ok(y[t].length > 0, `${t} was compared with rows`);
  const sent = await tree(dir("uploads-a"));
  delete sent[otherKey];
  assert.deepEqual(await tree(dir("uploads-b")), sent, "every file, by checksum");
  assert.equal((await b`select 1 from notifications where push_state = 'pending' or email_state = 'pending' or delivery_state is null`).length, 0);
  assert.equal((await b`select 1 from reminders where sent_at is null`).length, 0);
  // 7.9: seeded with an active rule, connection, endpoint and workflow, a running run and a queued step.
  const [loud] = await b`select
    (select count(*) from alert_rules where checked_at < now() - interval '1 minute')
    + (select count(*) from alert_rule_fires where delivered_at is null)
    + (select count(*) from connections where status <> 'disconnected')
    + (select count(*) from webhook_endpoints where status <> 'paused')
    + (select count(*) from workflows where status = 'active' or next_run_at is not null)
    + (select count(*) from workflow_runs where status in ('running', 'waiting'))
    + (select count(*) from workflow_steps where status in ('queued', 'running', 'waiting'))
    + (select count(*) from outbox_events) as n`;
  assert.equal(Number(loud!.n), 0, "nothing of 7.9 sends or runs because of an import");
  assert.equal((await b`select 1 from sessions`).length, 0);
  assert.equal((await b`select status from setup_state`)[0].status, "complete");
  for (const [t, c] of [["share_links", "token"], ["database_forms", "token"], ["invitations", "token_hash"]]) {
    const [row] = await b.unsafe(`select ${c} as v from ${t}`);
    assert.match(row.v, /^[A-Za-z0-9_-]{43}$/);
    assert.notEqual(row.v, one.ids[t][c]);
  }
  assert.equal((await b`select settings #>> '{email,smtp,pass}' as p from workspaces`)[0].p, null);
  await assert.rejects(tryImport(b64), /already has a workspace/);

  /* Purge. */
  process.env.UPLOAD_DIR = dir("uploads-a");
  const on = { PBS_PURGE: "1" };
  await a`update workspaces set deleted_at = now() - interval '8 days', purge_after = now() - interval '1 day' where id = ${ws}`;
  assert.deepEqual(await purgeDue(a, {}), [], "off unless PBS_PURGE=1");
  assert.equal(await purgeWorkspace(a, ws, {}), false);
  await a`update workspaces set purge_after = now() + interval '1 day' where id = ${ws}`;
  assert.deepEqual(await purgeDue(a, on), [], "not yet due");
  await a`update workspaces set purge_after = null where id = ${ws}`;
  assert.deepEqual(await purgeDue(a, on), [], "deleted before 7.8");
  await a`update workspaces set deleted_at = null, purge_after = now() - interval '1 day' where id = ${ws}`;
  assert.equal(await purgeWorkspace(a, ws, on), false, "restored");

  await a`update workspaces set deleted_at = now() - interval '8 days', purge_after = now() - interval '1 day' where id = ${ws}`;
  await a`insert into meeting_jobs (kind, payload) values ('finalize', ${JSON.stringify({ recordingId: one.ids.recordings.id })}::text::jsonb), ('finalize', ${JSON.stringify({ recordingId: two.ids.recordings.id })}::text::jsonb)`;
  const hasEvents = (await a`select to_regclass('page_events') is not null as y`)[0].y;
  if (hasEvents) await a`insert into page_events (page_id, user_id, kind) values (${page}, ${owner.id}, 'view')`;
  for (const email of ["zz-owner@example.com", "zz-member@example.com"]) await a`insert into sessions (id, email, expires_at) values (${`zz-s-${email}`}, ${email}, now() + interval '1 day')`;

  // A crash in the middle: the last delete fails, so nothing is removed, in the database or on disk.
  await a.unsafe(`create function zz_boom() returns trigger language plpgsql as $$ begin raise exception 'boom'; end $$; create trigger zz_boom before delete on workspaces for each row execute function zz_boom()`);
  const filesBefore = await tree(dir("uploads-a"));
  await assert.rejects(purgeWorkspace(a, ws, on), /boom/);
  assert.deepEqual(await dump(a, ws2), otherBefore);
  assert.equal((await a`select count(*)::int as n from pages where workspace_id = ${ws}`)[0].n, 2);
  assert.deepEqual(await tree(dir("uploads-a")), filesBefore);
  await a.unsafe("drop trigger zz_boom on workspaces; drop function zz_boom()");

  assert.deepEqual(await purgeDue(a, on), [ws]);
  for (const { table, scope: s } of MANIFEST) {
    if (s === "global") continue;
    const { where, params } = scope(table, ws);
    assert.equal((await a.unsafe(`select count(*)::int as n from "${table}" where ${where}`, params))[0].n, 0, table);
  }
  assert.deepEqual(await dump(a, ws2), otherBefore, "the other organisation is unchanged");
  assert.deepEqual(Object.keys(await tree(dir("uploads-a"))), [otherKey]);
  assert.deepEqual(await tree(dir("meetings-a")), {});
  assert.deepEqual((await readdir(dir("exports"))).filter((f) => f.startsWith("purge-")), []);
  assert.equal((await a`select count(*)::int as n from meeting_jobs where payload->>'recordingId' = ${one.ids.recordings.id as string}`)[0].n, 0);
  assert.equal((await a`select count(*)::int as n from meeting_jobs where payload->>'recordingId' = ${two.ids.recordings.id as string}`)[0].n, 1);
  if (hasEvents) assert.equal((await a`select 1 from page_events where page_id = ${page}`).length, 0);
  assert.deepEqual((await a`select email from sessions where id like 'zz-s-%'`).map((r) => r.email), ["zz-owner@example.com"], "a person with another organisation stays signed in");
  assert.equal((await a`select 1 from users where email = 'zz-owner@example.com'`).length, 1, "and keeps that account");

  // Delete sets purge_after at the end of the grace period, once; cancel clears it.
  const { db } = await import("../db");
  const { setOrgDeleted } = await import("../org-lifecycle");
  const due = async () => (await a`select round(extract(epoch from purge_after - now()) / 86400)::int as d from workspaces where id = ${ws2}`)[0].d;
  await a`update workspaces set deleted_at = null, purge_after = null where id = ${ws2}`;
  await setOrgDeleted(otherOwner, true, db);
  assert.equal(await due(), 7);
  await a`update workspaces set purge_after = now() + interval '2 days' where id = ${ws2}`;
  await setOrgDeleted(otherOwner, true, db);
  assert.equal(await due(), 2, "asking again does not move it");
  await setOrgDeleted(otherOwner, false, db);
  assert.equal(await due(), null);
});
