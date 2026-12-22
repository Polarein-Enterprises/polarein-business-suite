/*
 * 7.8 GP-5: loads a full export (src/server/general/export.ts) into an empty install. Server operator only; there is no web route.
 *   DATABASE_URL=… [UPLOAD_DIR=…] tsx scripts/import-workspace.ts <export.tar.gz>
 * Run scripts/migrate.ts first. The database must hold no workspace and no user. Ids and roles are kept.
 *
 * The archive is treated as hostile: only known tables and columns are inserted (values as parameters), one transaction, files in a
 * staging folder until everything has been checked. Public link, form and invitation tokens are new; nobody is signed in; nothing
 * queued is left to send.
 */
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { access, mkdir, mkdtemp, open, readdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { uploadDir } from "../src/server/upload-paths";
import { type ArchiveEntry, readArchive } from "../src/server/general/archive";
import { EXPORT_FORMAT, inside, rowJson, STORAGE_KEY } from "../src/server/general/export";
import { exportedTables, ruleFor } from "../src/server/general/manifest";
import { ORDER } from "./migrate-lib";

export class ImportError extends Error {
  name = "ImportError";
}
const refuse = (why: string): never => {
  throw new ImportError(why);
};
const NEWER = "This export comes from a newer version of PBS. Update this server, then import it again.";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_JSON = 256 * 1024 ** 2;

type Meta = { format: number; workspaceId: string; migrations: string[]; columns: Record<string, string[]> };
type End = { rows: Record<string, number>; files: { key: string; size: number; sha256: string }[]; missing: string[] };

async function bytes(entry: ArchiveEntry): Promise<string> {
  if (entry.size > MAX_JSON) refuse(`An entry is too large: ${entry.name.slice(0, 100)}`);
  const parts: Buffer[] = [];
  for await (const chunk of entry.body) parts.push(chunk);
  return Buffer.concat(parts).toString("utf8");
}
const sha256 = async (file: string) => {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest("hex");
};
const exists = (p: string) => access(p).then(() => true, () => false);

export async function importWorkspace({ url, archive, log = console.log }: { url: string; archive: string; log?: (line: string) => void }) {
  const root = uploadDir();
  await mkdir(root, { recursive: true });
  // Leftovers of an import that was killed.
  for (const name of await readdir(root)) if (name.startsWith(".import-")) await rm(path.join(root, name), { recursive: true, force: true });
  const stage = await mkdtemp(path.join(root, ".import-"));
  const moved: string[] = [];
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  try {
    return await sql.begin(async (tx) => {
      await tx`lock table workspaces, users in exclusive mode`;
      const [{ n }] = await tx`select (select count(*) from workspaces) + (select count(*) from users) as n`;
      if (Number(n)) refuse("This database already has a workspace. Import only into an empty install.");

      const known = new Map<string, Set<string>>();
      for (const c of await tx`select table_name, column_name from information_schema.columns where table_schema = current_schema()`)
        (known.get(c.table_name) ?? known.set(c.table_name, new Set()).get(c.table_name)!).add(c.column_name);
      const tables = exportedTables().map((r) => r.table);

      let meta: Meta | null = null;
      let end: End | null = null;
      let at = 0;
      const rows: Record<string, number> = {};
      const staged = new Map<string, { size: number; sha256: string }>();
      const later: { table: string; id: string; values: string; columns: string[] }[] = [];
      const columnsFor = new Map<string, string[]>();

      await readArchive(createReadStream(archive), async (entry) => {
        if (end) refuse("The archive has entries after its end.");
        if (!meta) {
          if (entry.name !== "meta.json") refuse("This is not a PBS export.");
          const m = JSON.parse(await bytes(entry)) as Meta;
          if (typeof m?.format !== "number") refuse("This is not a PBS export.");
          if (m.format > EXPORT_FORMAT || !Array.isArray(m.migrations) || m.migrations.some((f) => !ORDER.includes(f))) refuse(NEWER);
          if (!UUID.test(m.workspaceId) || !m.columns) refuse("This is not a PBS export.");
          for (const [table, columns] of Object.entries(m.columns)) {
            if (!tables.includes(table)) refuse(`The archive holds a table that is never imported: ${table.slice(0, 60)}`);
            const rule = ruleFor(table);
            if (!Array.isArray(columns) || columns.some((c) => !known.get(table)?.has(c))) refuse(NEWER);
            columnsFor.set(table, columns.filter((c) => !rule.secret?.[c] && !rule.drop?.[c]));
          }
          meta = m;
          return;
        }
        if (entry.name === "end.json") {
          end = JSON.parse(await bytes(entry)) as End;
          return;
        }
        if (entry.name.startsWith("files/")) {
          const key = entry.name.slice("files/".length);
          if (!STORAGE_KEY.test(key)) refuse("The archive holds a file with an unsafe name.");
          const full = path.join(stage, key);
          await mkdir(path.dirname(full), { recursive: true });
          const out = await open(full, "wx", 0o600);
          const hash = createHash("sha256");
          try {
            for await (const chunk of entry.body) {
              hash.update(chunk);
              await out.writeFile(chunk);
            }
          } finally {
            await out.close();
          }
          staged.set(key, { size: entry.size, sha256: hash.digest("hex") });
          return;
        }
        const table = /^rows\/([a-z_]+)\/\d{6}\.jsonl$/.exec(entry.name)?.[1] ?? refuse(`Unknown entry in the archive: ${entry.name.slice(0, 100)}`);
        const columns = columnsFor.get(table) ?? refuse(`The archive holds a table that is never imported: ${table.slice(0, 60)}`);
        const index = tables.indexOf(table);
        if (index < at) refuse("The tables in the archive are out of order.");
        at = index;
        const rule = ruleFor(table);
        const lines = (await bytes(entry)).split("\n");
        // The text goes to Postgres as it was exported (no number or date is re-read here).
        const data = `[${lines.join(",")}]`;
        const deferred = (rule.defer ?? []).filter((c) => columns.includes(c));
        const now = columns.filter((c) => !deferred.includes(c));
        const names = [...now, ...(rule.regenerate ?? [])];
        // A new token for every link: 43 characters of [0-9a-f], the length public links require.
        const values = [...now.map((c) => `r."${c}"`), ...(rule.regenerate ?? []).map(() => `left(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 43)`)];
        const done = await tx.unsafe(
          `insert into "${table}" (${names.map((c) => `"${c}"`).join(", ")}) select ${values.join(", ")} from jsonb_populate_recordset(null::"${table}", $1::text::jsonb) r`,
          [data],
        );
        rows[table] = (rows[table] ?? 0) + done.count;
        if (deferred.length) {
          // ponytail: held in memory until every row is in (ids and a few uuids per row).
          const set = deferred.map((c) => `'${c}', r."${c}"`).join(", ");
          for (const r of await tx.unsafe(
            `select r.id, jsonb_build_object(${set})::text as v from jsonb_populate_recordset(null::"${table}", $1::text::jsonb) r where ${deferred.map((c) => `r."${c}" is not null`).join(" or ")}`,
            [data],
          ))
            later.push({ table, id: r.id as string, values: r.v as string, columns: deferred });
        }
      });

      const m = (meta ?? refuse("This is not a PBS export.")) as Meta;
      const e = (end ?? refuse("The archive is cut short: its end is missing.")) as End;
      for (const table of tables) if ((rows[table] ?? 0) !== (e.rows?.[table] ?? 0)) refuse(`Rows are missing or extra in ${table}.`);
      if (e.files?.length !== staged.size || !e.files.every((f) => staged.get(f.key)?.sha256 === f.sha256 && staged.get(f.key)?.size === f.size)) refuse("The files do not match the archive's checksums.");
      const ws = await tx`select id from workspaces`;
      if (ws.length !== 1 || ws[0].id !== m.workspaceId) refuse("The archive must hold exactly its own workspace.");

      for (const u of later)
        await tx.unsafe(
          `update "${u.table}" t set ${u.columns.map((c) => `"${c}" = r."${c}"`).join(", ")} from jsonb_populate_record(null::"${u.table}", $1::text::jsonb) r where t.id = $2`,
          [u.values, u.id],
        );

      // Every stored path must stay inside its folder: the app opens them as they are.
      const keys = await tx<{ k: string; upload: boolean }[]>`
        select storage_key as k, true as upload from files where storage_key is not null
        union all select storage_key, false from recording_chunks
        union all select f.value->>'storage_key', false from recordings r cross join lateral jsonb_each(r.final_files) f`;
      const held = new Set([...staged.keys(), ...(e.missing ?? [])]);
      for (const { k, upload } of keys) if (!k || !STORAGE_KEY.test(k) || (upload && !held.has(k))) refuse("A file path in the archive is unsafe or has no file.");

      // Strip anything secret a hand-made archive put back into a settings column.
      await tx.unsafe(`update workspaces t set settings = (${rowJson("workspaces")})::jsonb -> 'settings' where settings is not null`);
      // An organisation exported while marked for deletion must not be purged from its new server.
      await tx`update workspaces set deleted_at = null, purge_after = null`;
      // Nothing is sent because of an import.
      await tx`update notifications set delivery_state = coalesce(delivery_state, 'skipped'),
        push_state = case when push_state = 'pending' then 'skipped' else push_state end,
        email_state = case when email_state = 'pending' then 'skipped' else email_state end
        where delivery_state is null or push_state = 'pending' or email_state = 'pending'`;
      await tx`update reminders set sent_at = now() where sent_at is null and remind_at <= now()`;
      await tx`update database_forms set opens_at = null, opens_repeat = null where opens_at <= now()`;
      // 7.9: a restored server starts quiet. Date rules don't look back, unfinished firings and runs don't carry on (the old
      // server may still be doing them), and nothing is connected, sending or scheduled until someone turns it on again.
      await tx`update alert_rules set checked_at = now()`;
      await tx`update alert_rule_fires set delivered_at = now() where delivered_at is null`;
      await tx`update workflow_runs set status = 'cancelled', finished_at = coalesce(finished_at, now()) where status in ('running', 'waiting')`;
      await tx`update workflow_steps set status = 'skipped', next_at = null, resume_at = null where status in ('queued', 'running', 'waiting')`;
      await tx`update connections set status = 'disconnected' where status <> 'disconnected'`;
      await tx`update webhook_endpoints set status = 'paused' where status <> 'paused'`;
      await tx`update workflows set status = 'paused' where status = 'active'`;
      await tx`update workflows set next_run_at = null where next_run_at is not null`;
      await tx`delete from outbox_events`; // setting each page's parent above is a "new row" to the trigger
      await tx`delete from sessions`;
      await tx`delete from login_tokens`;
      await tx`insert into setup_state (status, current_step, workspace_id, completed_at) values ('complete', 'finish', ${m.workspaceId}, now())
        on conflict (singleton) do update set status = 'complete', current_step = 'finish', draft = '{}'::jsonb, setup_token_hash = null, workspace_id = excluded.workspace_id, completed_at = now()`;

      for (const [key, file] of staged) {
        const to = (await inside(root, key)) ?? refuse("A file path in the archive is unsafe.");
        await mkdir(path.dirname(to), { recursive: true });
        if (await exists(to)) {
          // Left by an import killed between moving its files and committing.
          if ((await sha256(to)) !== file.sha256) refuse("The upload folder already holds a different file with the same name.");
          continue;
        }
        await rename(path.join(stage, key), to);
        moved.push(to);
      }
      const total = Object.values(rows).reduce((a, b) => a + b, 0);
      log(`imported ${total} rows and ${staged.size} files${e.missing?.length ? ` (${e.missing.length} files were already missing on the old server)` : ""}`);
      return { workspaceId: m.workspaceId, rows: total, files: staged.size, missing: e.missing ?? [] };
    });
  } catch (e) {
    await Promise.all(moved.map((f) => rm(f, { force: true })));
    throw e;
  } finally {
    await sql.end();
    await rm(stage, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const url = process.env.DATABASE_URL;
    const archive = process.argv[2];
    if (!url || !archive) throw new ImportError("usage: DATABASE_URL=… tsx scripts/import-workspace.ts <export.tar.gz>");
    await importWorkspace({ url, archive });
  } catch (e) {
    console.error(`[import] ${(e as Error).message}`);
    process.exit(1);
  }
}
