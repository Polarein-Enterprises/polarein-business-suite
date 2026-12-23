/*
 * 7.8 GP-4: the purge of deleted organisations. Off unless PBS_PURGE=1. Only an organisation still marked deleted whose purge_after
 * has passed, rechecked under a row lock in the transaction that deletes its rows; files go after the commit, from a list saved
 * before it, so a crash between the two is finished by the next run. No "server-only": the collab process and node:tests load it.
 */
import { mkdir, readdir, readFile, rm, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { uploadDir } from "../upload-paths";
import { exportDir, inside, meetingsDir, scope, type Sql } from "./export";
import { purgeOrder } from "./manifest";

export const purgeEnabled = (env: Record<string, string | undefined> = process.env) => env.PBS_PURGE === "1";

type Plan = { workspaceId: string; uploads: string[]; meetings: string[]; exports: string[] };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const planFile = (id: string) => path.join(exportDir(), `purge-${id}.json`);

/** Purges every organisation that is due. Returns their ids; nothing at all happens when the purge is off. */
export async function purgeDue(sql: Sql, env: Record<string, string | undefined> = process.env): Promise<string[]> {
  if (!purgeEnabled(env)) return [];
  await finishPurges(sql);
  const due = await sql<{ id: string }[]>`select id from workspaces where deleted_at is not null and purge_after is not null and purge_after <= now()`;
  const done: string[] = [];
  for (const { id } of due) {
    try {
      if (await purgeWorkspace(sql, id, env)) done.push(id);
    } catch (e) {
      console.error(`[purge] ${id}:`, (e as Error).message);
    }
  }
  return done;
}

/** One organisation. False when it is not (or no longer) due. */
export async function purgeWorkspace(sql: Sql, workspaceId: string, env: Record<string, string | undefined> = process.env): Promise<boolean> {
  if (!purgeEnabled(env) || !UUID.test(workspaceId)) return false;
  const purged = await sql.begin(async (tx) => {
    const [due] = await tx`select 1 from workspaces where id = ${workspaceId} and deleted_at is not null and purge_after <= now() for update`;
    if (!due) return false;
    const w = workspaceId;
    const list = async (query: ReturnType<typeof tx>) => ((await query) as unknown as { k: string | null }[]).flatMap((r) => (r.k ? [r.k] : []));
    const plan: Plan = {
      workspaceId: w,
      uploads: [
        ...(await list(tx`select storage_key as k from files where workspace_id = ${w}`)),
        ...(await list(tx`select source_storage_key as k from file_moves where workspace_id = ${w}`)),
        ...(await list(tx`select storage_key as k from removed_files where workspace_id = ${w}`)),
      ],
      meetings: [
        ...(await list(tx`select c.storage_key as k from recording_chunks c join recordings r on r.id = c.recording_id join meetings m on m.id = r.meeting_id where m.workspace_id = ${w}`)),
        ...(await list(tx`select f.value->>'storage_key' as k from recordings r join meetings m on m.id = r.meeting_id cross join lateral jsonb_each(r.final_files) f where m.workspace_id = ${w}`)),
        ...(await list(tx`select sample_key as k from voice_profiles where workspace_id = ${w}`)),
      ],
      exports: await list(tx`select file_name as k from workspace_exports where workspace_id = ${w}`),
    };
    await mkdir(exportDir(), { recursive: true, mode: 0o700 });
    await writeFile(planFile(w), JSON.stringify(plan), { mode: 0o600 });

    await tx`select set_config('pbs.purge', 'on', true)`; // audit_log is append-only otherwise

    // meeting_jobs has no organisation column: a job is this one's when its payload names one of its ids.
    await tx`
      delete from meeting_jobs j where exists (select 1 from jsonb_each_text(j.payload) p where p.value in (
        select ${w}::text
        union all select id::text from users where workspace_id = ${w}
        union all select id::text from meetings where workspace_id = ${w}
        union all select r.id::text from recordings r join meetings m on m.id = r.meeting_id where m.workspace_id = ${w}
        union all select s.id::text from meeting_summaries s join meetings m on m.id = s.meeting_id where m.workspace_id = ${w}
        union all select id::text from voice_profiles where workspace_id = ${w}))`;
    // page_events (7.4, no longer written) is in older databases but not in schema.ts.
    const [{ old }] = await tx`select to_regclass('page_events') is not null as old`;
    if (old) await tx`delete from page_events where page_id in (select id from pages where workspace_id = ${w}) or user_id in (select id from users where workspace_id = ${w})`;
    // Sign-ins are by email: end them only for people with no account in another organisation.
    for (const table of ["sessions", "login_tokens"])
      await tx.unsafe(
        `delete from ${table} where lower(email) in (select lower(email) from users where workspace_id = $1) and lower(email) not in (select lower(email) from users where workspace_id <> $1)`,
        [w],
      );
    await tx`update setup_state set draft = '{}'::jsonb where workspace_id = ${w}`;

    const order = purgeOrder();
    for (const r of order) {
      if (!r.defer) continue;
      const { where, params } = scope(r.table, w);
      await tx.unsafe(`update "${r.table}" set ${r.defer.map((c) => `"${c}" = null`).join(", ")} where ${where}`, params);
    }
    for (const r of order) {
      const { where, params } = scope(r.table, w);
      await tx.unsafe(`delete from "${r.table}" where ${where}`, params);
    }
    return true;
  });
  if (purged) {
    await finishPurges(sql);
    console.log(`[purge] organisation ${workspaceId} removed`);
  }
  return purged;
}

/** Removes the files listed by a committed purge. A list whose organisation still exists (the delete never committed) is dropped. */
export async function finishPurges(sql: Sql): Promise<void> {
  for (const name of await readdir(exportDir()).catch(() => [] as string[])) {
    const id = /^purge-(.+)\.json$/.exec(name)?.[1];
    if (!id || !UUID.test(id)) continue;
    if ((await sql`select 1 from workspaces where id = ${id}`).length) {
      // Another process may be mid-purge with this list: wait for its row lock before judging.
      const stays = await sql.begin(async (tx) => (await tx`select 1 from workspaces where id = ${id} for update`).length > 0);
      if (stays) {
        await rm(planFile(id), { force: true });
        continue;
      }
    }
    const plan = JSON.parse(await readFile(planFile(id), "utf8")) as Plan;
    // A key another organisation's row still uses is left alone.
    const shared = new Set((await sql`select storage_key from files where storage_key = any(${plan.uploads}::text[]) union select storage_key from removed_files where storage_key = any(${plan.uploads}::text[])`).map((r) => r.storage_key as string));
    const remove = async (root: string, keys: string[]) => {
      for (const key of keys) {
        const full = await inside(root, key);
        if (!full) console.error("[purge] refused a path outside its folder");
        else for (const f of [full, `${full}.part`, `${full}.16k.wav`]) await unlink(f).catch(ignoreMissing);
      }
    };
    await remove(uploadDir(), plan.uploads.filter((k) => !shared.has(k)));
    await remove(meetingsDir(), plan.meetings);
    await remove(exportDir(), plan.exports.flatMap((f) => [f, `${f}.part`]));
    // Everything of this organisation's recordings and voice samples lives under ws/<id>; rm does not follow links.
    const folder = await inside(meetingsDir(), `ws/${id}`);
    if (folder) await rm(folder, { recursive: true, force: true });
    await rm(planFile(id), { force: true });
  }
}
function ignoreMissing(e: NodeJS.ErrnoException) {
  if (e.code !== "ENOENT") throw e;
}
