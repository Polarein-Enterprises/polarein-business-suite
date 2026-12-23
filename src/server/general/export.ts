/*
 * 7.8 GP-4: the full workspace export. The job (server/export-jobs.ts, in the collab process) writes one .tar.gz outside anything
 * served; only the owner who asked can fetch it, once. Takes a postgres.js client, so both processes and the tests use it.
 * No "server-only": the collab process, the import script and node:tests load it.
 *
 * Archive: meta.json, then rows/<table>/<n>.jsonl in manifest order, then files/<storage_key>, then end.json (counts and checksums).
 * ponytail: meeting audio is not carried (HANDOFF rule 15: recordings are never kept), only its rows.
 */
import { refusalDigest } from "../../lib/refusal";
import { createHash, randomBytes } from "node:crypto";
import { constants, createWriteStream } from "node:fs";
import { mkdir, open, readdir, realpath, rename, rm, stat, statfs, unlink } from "node:fs/promises";
import path from "node:path";
import { PgDialect } from "drizzle-orm/pg-core";
import type postgres from "postgres";
import { ORDER } from "../../../scripts/migrate-lib";
import { uploadDir } from "../upload-paths";
import { type ArchiveInput, writeArchive } from "./archive";
import { exportedTables, ruleFor, scopeWhere } from "./manifest";
import { translator } from "../../i18n/translator";
import { resolveUserLocale } from "../../lib/format";
import { perLanguage } from "../recipient-words";

export type Sql = ReturnType<typeof postgres>;
export type Who = { id: string; workspaceId: string };
/** A refusal to show the person as it is. */
export class ExportError extends Error {
  readonly digest = refusalDigest(this.message); // see lib/refusal.ts
  name = "ExportError";
}

export const EXPORT_FORMAT = 1;
export const EXPORT_HOURS = 24;
export const EXPORTS_PER_DAY = 3;
const CHUNK_BYTES = 4 * 1024 ** 2;
const SPARE_BYTES = 100 * 1024 ** 2;
const OURS = /^[0-9a-f]{48}\.tar\.gz(\.part)?$/;

export const exportDir = () => path.resolve(process.env.EXPORT_DIR || path.join(process.cwd(), "data", "exports"));
/** As server/meetings/core.ts dataRoot(), which cannot be loaded from here. */
export const meetingsDir = () => path.resolve(process.env.MEETINGS_DATA_DIR ?? path.join(process.cwd(), "data", "meetings"));

/** A storage key: relative segments of letters, digits, "_", "-" and inner dots. Nothing that starts with a dot. */
export const STORAGE_KEY = /^([A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*)(\/[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*)*$/;

/** The absolute path of a key under `root`, or null if the key or a symlinked folder on the way would leave it. */
export async function inside(root: string, key: string): Promise<string | null> {
  if (!STORAGE_KEY.test(key)) return null;
  const full = path.join(root, key);
  const [base, parent] = await Promise.all([realpath(root), realpath(path.dirname(full))].map((p) => p.catch(() => null)));
  if (base && parent && parent !== base && !parent.startsWith(base + path.sep)) return null;
  return full;
}

const dialect = new PgDialect();
export function scope(table: string, workspaceId: string) {
  const q = dialect.sqlToQuery(scopeWhere(table, workspaceId));
  return { where: q.sql, params: q.params as string[] };
}

/** One row as JSON, with secrets removed inside the database, so they never reach this process. Names come from the manifest. */
export function rowJson(table: string): string {
  const rule = ruleFor(table);
  const omit = Object.keys({ ...rule.secret, ...rule.drop });
  let json = "to_jsonb(t)" + omit.map((c) => ` - '${c}'`).join("");
  for (const [column, paths] of Object.entries(rule.redact ?? {}))
    for (const p of Object.keys(paths)) json = `((${json}) #- '{${[column, ...p.split(".")].join(",")}}')`;
  const link = rule.linkTokens;
  if (link) json = `case when t."${link.column}"->>'${link.key}' like '${link.prefix}%' then (${json}) #- '{${link.column},${link.key}}' else ${json} end`;
  return `(${json})::text`;
}

export async function isOwner(sql: Sql, who: Who) {
  const [u] = await sql`select 1 from users where id = ${who.id} and workspace_id = ${who.workspaceId} and role = 'owner' and active and removed_at is null`;
  return Boolean(u);
}
async function requireOwnerRow(sql: Sql, who: Who) {
  if (!(await isOwner(sql, who))) throw new ExportError("Only organisation owners can export everything.");
}

const audit = (sql: Sql, workspaceId: string, actorId: string | null, action: string, exportId: string) =>
  sql`insert into audit_log (workspace_id, actor_id, action, target_type, target_id) values (${workspaceId}, ${actorId}, ${action}, 'workspace_export', ${exportId})`;

/** Queues an export: owner only, the organisation's name typed, one at a time, three a day. Every owner is told in the Inbox. */
export async function requestExport(sql: Sql, who: Who, confirmName: string): Promise<string> {
  await requireOwnerRow(sql, who);
  const [ws] = await sql<{ name: string }[]>`select name from workspaces where id = ${who.workspaceId}`;
  if (confirmName.trim() !== ws.name.trim()) throw new ExportError("Type the organisation's name exactly to confirm.");
  const [{ n }] = await sql`select count(*)::int as n from workspace_exports where workspace_id = ${who.workspaceId} and created_at > now() - interval '24 hours'`;
  if (n >= EXPORTS_PER_DAY) throw new ExportError(`An organisation can be exported ${EXPORTS_PER_DAY} times a day. Try again tomorrow.`);
  const [row] = await sql<{ id: string }[]>`
    insert into workspace_exports (workspace_id, requested_by) values (${who.workspaceId}, ${who.id}) on conflict do nothing returning id`;
  if (!row) throw new ExportError("An export is already being made.");
  await audit(sql, who.workspaceId, who.id, "workspace.export_requested", row.id);
  // ponytail: kind "client_invited" is the only existing one that shows its own sentence and may link to any page of the app,
  // so no earlier file changes. Give it its own kind when src/lib/inbox.ts is next edited.
  const owners = await sql<{ id: string; asker: string; settings: unknown; ws_settings: unknown }[]>`
    select u.id, a.name as asker, u.settings, w.settings as ws_settings from users u join users a on a.id = ${who.id} join workspaces w on w.id = u.workspace_id
    where u.workspace_id = ${who.workspaceId} and u.role = 'owner' and u.active and u.removed_at is null`;
  const words = perLanguage((language) => {
    const t = translator(language, "server.export");
    return t;
  });
  // drizzle's client (export-actions passes db.$client) hands jsonb back as text.
  const parsed = (v: unknown) => (typeof v === "string" ? JSON.parse(v) : v);
  const notes = owners.map((o) => ({ uid: o.id, detail: { subject: words(resolveUserLocale(parsed(o.settings), parsed(o.ws_settings)).language)("asked", { name: o.asker, organisation: ws.name }), href: "/settings/organisation/data" } }));
  await sql`
    insert into notifications (workspace_id, user_id, actor_id, kind, source_id, detail)
    select ${who.workspaceId}::uuid, n.uid, ${who.id}, 'client_invited', ${`workspace_export:${row.id}`}::text, n.detail
    from jsonb_to_recordset(${JSON.stringify(notes)}::text::jsonb) as n(uid uuid, detail jsonb)
    on conflict (user_id, source_id) do nothing`;
  return row.id;
}

const freeAt = async (dir: string) => {
  const s = await statfs(dir);
  return s.bavail * s.bsize;
};

/** Writes the whole organisation to `dest` from one snapshot. `lockKey` is held while it runs, which tells the reaper it is alive. */
export async function writeExport(sql: Sql, workspaceId: string, dest: string, opts: { freeBytes?: number; lockKey?: string } = {}): Promise<number> {
  await sql.begin("isolation level repeatable read read only", async (tx) => {
    if (opts.lockKey) await tx`select pg_advisory_xact_lock(hashtext(${opts.lockKey}))`;
    const tables = exportedTables().map((r) => r.table);
    const [ws] = await tx<{ name: string }[]>`select name from workspaces where id = ${workspaceId}`;
    if (!ws) throw new ExportError("This organisation no longer exists.");
    const keys = (await tx<{ k: string; size: string }[]>`select storage_key as k, max(size) as size from files where workspace_id = ${workspaceId} and storage_key is not null group by 1 order by 1`);

    // ponytail: the estimate is the uncompressed size (twice the rows, for JSON overhead), so it errs on the side of refusing.
    let need = SPARE_BYTES + keys.reduce((n, f) => n + Number(f.size), 0);
    for (const table of tables) {
      const { where, params } = scope(table, workspaceId);
      const [r] = await tx.unsafe(`select coalesce(sum(pg_column_size(t.*)), 0) as n from "${table}" t where ${where}`, params);
      need += 2 * Number(r.n);
    }
    if (need > (opts.freeBytes ?? (await freeAt(path.dirname(dest))))) throw new ExportError("There isn't enough free disk space on the server for this export.");

    const columns: Record<string, string[]> = {};
    for (const c of await tx<{ table_name: string; column_name: string }[]>`select table_name, column_name from information_schema.columns where table_schema = current_schema() order by ordinal_position`) {
      const rule = tables.includes(c.table_name) ? ruleFor(c.table_name) : null;
      if (rule && !rule.secret?.[c.column_name] && !rule.drop?.[c.column_name]) (columns[c.table_name] ??= []).push(c.column_name);
    }

    const rows: Record<string, number> = {};
    const files: { key: string; size: number; sha256: string }[] = [];
    const missing: string[] = [];
    const json = (name: string, value: unknown): ArchiveInput => {
      const data = Buffer.from(JSON.stringify(value));
      return { name, size: data.length, data };
    };

    async function* entries(): AsyncGenerator<ArchiveInput> {
      yield json("meta.json", { format: EXPORT_FORMAT, createdAt: new Date().toISOString(), workspaceId, workspaceName: ws.name, migrations: ORDER, columns });
      for (const table of tables) {
        const { where, params } = scope(table, workspaceId);
        let lines: string[] = [];
        let bytes = 0;
        let part = 0;
        const flush = () => {
          const data = Buffer.from(lines.join("\n"));
          lines = [];
          bytes = 0;
          return { name: `rows/${table}/${String(++part).padStart(6, "0")}.jsonl`, size: data.length, data };
        };
        rows[table] = 0;
        for await (const batch of tx.unsafe(`select ${rowJson(table)} as j from "${table}" t where ${where}`, params).cursor(100)) {
          for (const r of batch) {
            lines.push(r.j as string);
            bytes += (r.j as string).length;
            rows[table]++;
            if (bytes >= CHUNK_BYTES) yield flush();
          }
        }
        if (lines.length) yield flush();
      }
      for (const { k } of keys) {
        const full = await inside(uploadDir(), k);
        const handle = full ? await open(full, constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => null) : null;
        const info = await handle?.stat();
        if (!handle || !info?.isFile()) {
          await handle?.close();
          missing.push(k);
          continue;
        }
        const hash = createHash("sha256");
        try {
          yield {
            name: `files/${k}`,
            size: info.size,
            data: async function* () {
              for await (const chunk of handle.createReadStream({ autoClose: false, start: 0 })) {
                hash.update(chunk as Buffer);
                yield chunk as Buffer;
              }
            },
          };
        } finally {
          await handle.close();
        }
        files.push({ key: k, size: info.size, sha256: hash.digest("hex") });
      }
      yield json("end.json", { rows, files, missing });
    }
    await writeArchive(createWriteStream(dest, { flags: "wx", mode: 0o600 }), entries());
  });
  return (await stat(dest)).size;
}

/** Takes the oldest queued export and writes it. False when there was nothing to do. */
export async function runExportJob(sql: Sql, opts: { freeBytes?: number } = {}): Promise<boolean> {
  const name = `${randomBytes(24).toString("hex")}.tar.gz`;
  const [job] = await sql<{ id: string; workspace_id: string; requested_by: string | null }[]>`
    update workspace_exports set status = 'running', file_name = ${name}, updated_at = now()
    where id = (select id from workspace_exports where status = 'queued' order by created_at limit 1 for update skip locked)
    returning id, workspace_id, requested_by`;
  if (!job) return false;
  const file = path.join(exportDir(), name);
  try {
    if (!job.requested_by || !(await isOwner(sql, { id: job.requested_by, workspaceId: job.workspace_id }))) throw new ExportError("The person who asked is no longer an owner.");
    await mkdir(exportDir(), { recursive: true, mode: 0o700 });
    const bytes = await writeExport(sql, job.workspace_id, `${file}.part`, { ...opts, lockKey: `pbs:export:${job.id}` });
    await rename(`${file}.part`, file);
    const done = await sql`
      update workspace_exports set status = 'ready', bytes = ${bytes}, expires_at = now() + make_interval(hours => ${EXPORT_HOURS}), updated_at = now()
      where id = ${job.id} and status = 'running' returning id`;
    if (!done.length) await rm(file, { force: true }); // purged or given up on while it ran
  } catch (e) {
    // The row's message is short and never holds content; the log has the rest.
    console.error("[export]", (e as Error).message);
    await Promise.all([rm(file, { force: true }), rm(`${file}.part`, { force: true })]);
    const why = e instanceof ExportError ? e.message : "The export failed. Ask for it again.";
    await sql`update workspace_exports set status = 'failed', error = ${why}, updated_at = now() where id = ${job.id} and status = 'running'`;
  }
  return true;
}

/** Fails exports cut off by a restart, expires old ones, and removes every archive no live row points at. */
export async function reapExports(sql: Sql): Promise<void> {
  for (const r of await sql<{ id: string }[]>`select id from workspace_exports where status = 'running' and updated_at < now() - interval '1 minute'`) {
    await sql.begin(async (tx) => {
      const [{ free }] = await tx`select pg_try_advisory_xact_lock(hashtext(${`pbs:export:${r.id}`})) as free`;
      if (free) await tx`update workspace_exports set status = 'failed', error = 'The export was interrupted. Ask for it again.', updated_at = now() where id = ${r.id} and status = 'running'`;
    });
  }
  const expired = await sql<{ id: string; workspace_id: string }[]>`
    update workspace_exports set status = 'expired', token_hash = null, updated_at = now() where status = 'ready' and expires_at <= now() returning id, workspace_id`;
  for (const r of expired) await audit(sql, r.workspace_id, null, "workspace.export_expired", r.id);
  const onDisk = (await readdir(exportDir()).catch(() => [] as string[])).filter((f) => OURS.test(f));
  if (!onDisk.length) return;
  // Read after the listing: a job sets file_name before it creates the file.
  const live = new Set((await sql`select file_name from workspace_exports where status in ('running', 'ready')`).map((r) => r.file_name as string));
  for (const f of onDisk) if (!live.has(f.replace(/\.part$/, ""))) await rm(path.join(exportDir(), f), { force: true });
}

/** A fresh one-time token for the requesting owner's ready export; only its hash is stored. */
export async function issueDownload(sql: Sql, who: Who, exportId: string): Promise<string> {
  await requireOwnerRow(sql, who);
  const token = randomBytes(32).toString("base64url");
  const [row] = await sql`
    update workspace_exports set token_hash = ${sha(token)}, updated_at = now()
    where id = ${exportId} and workspace_id = ${who.workspaceId} and requested_by = ${who.id} and status = 'ready' and expires_at > now() returning id`;
  if (!row) throw new ExportError("This export can't be downloaded. Ask for a new one.");
  return token;
}
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

/**
 * Uses the token: the export is marked downloaded and its file is unlinked as soon as it is open, so there is no second download.
 * Null for anyone but the requesting owner, a wrong or used token, or an expired file.
 */
export async function takeDownload(sql: Sql, who: Who, exportId: string, token: string) {
  if (!(await isOwner(sql, who))) return null;
  const [row] = await sql<{ file_name: string }[]>`
    update workspace_exports set status = 'downloaded', downloaded_at = now(), token_hash = null, updated_at = now()
    where id = ${exportId} and workspace_id = ${who.workspaceId} and requested_by = ${who.id} and status = 'ready' and expires_at > now() and token_hash = ${sha(token)}
    returning file_name`;
  if (!row || !OURS.test(row.file_name)) return null;
  const file = path.join(exportDir(), row.file_name);
  const handle = await open(file, "r").catch(() => null);
  if (!handle) return null;
  const { size } = await handle.stat();
  await unlink(file);
  await audit(sql, who.workspaceId, who.id, "workspace.export_downloaded", exportId);
  return { size, stream: handle.createReadStream() };
}
