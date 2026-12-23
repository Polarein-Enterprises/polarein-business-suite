/*
 * 7.7 SN-8, SN-14, SN-5: three loops for the collab process. This file only exports start functions (and the ticks, for tests);
 * server/collab.ts registers them (phase 11a). Every tick is safe with two processes: the assignment loop holds an advisory lock,
 * the delivery evaluator claims rows with FOR UPDATE SKIP LOCKED, the purge is an idempotent delete.
 *  - assignment loop (5 s): compares each row's person cells with `row_person_state`; a person added raises row.person_added. It looks
 *    only at tables that have pinged since its last pass (every write ends in tableNotify) or gained a person column, and at all of them
 *    when it starts, when the listening connection comes back, and every ten minutes. The first
 *    sight of a row is baselined silently, unless the row was created in the last minute (a row made already assigned still alerts).
 *    Nothing in 7.2 emits an event, so this reads the data (plan section 2).
 *  - delivery evaluator (5 s): plans push and email for every notification row not yet evaluated, old writers' rows included.
 *  - purge (daily): read items over 90 days and archived ones over 30. Unread items and open reviews stay.
 * ponytail: a table that pings is compared whole; keep changed row ids if one huge table is edited all day.
 */
import * as Sentry from "@sentry/node";
import type postgres from "postgres";
import { groupKeys } from "../src/lib/notify/folding";
import { autoFollow, evaluateDelivery, notify } from "../src/server/notify";

type Sql = ReturnType<typeof postgres>;
const ASSIGN_MS = 5_000;
const FULL_MS = 10 * 60_000;
const EVAL_MS = 5_000;
const PURGE_MS = 24 * 3_600_000;
/** A row first seen this soon after it was created counts as new: its people are alerted. */
const NEW_ROW_MS = 60_000;
const BATCH = 1000;
const LOCK_KEY = 770_501; // advisory lock of the assignment loop

const guard = (name: string, fn: () => Promise<unknown>) => {
  let busy = false;
  return async () => {
    if (busy) return;
    busy = true;
    try {
      await fn();
    } catch (e) {
      console.error(`[${name}]`, (e as Error).message);
      Sentry.captureException(e);
    } finally {
      busy = false;
    }
  };
};

type Change = { page_id: string; table_id: string; workspace_id: string; title: string; created_at: Date | string; last_edited_by: string | null; prop_id: string; ids: string[]; old_ids: string[] | null };

/** One pass of the assignment loop, over every table. Returns how many alerts were made. */
export async function assignmentTick(sql: Sql, now = new Date()): Promise<number> {
  return (await assignmentPass(sql, now)).made;
}

/** `tables`: only these (undefined: all). `more`: not everything was looked at (the batch filled, or another process holds the loop). */
async function assignmentPass(sql: Sql, now: Date, tables?: string[]): Promise<{ made: number; more: boolean }> {
  let more = false;
  const added: { change: Change; user: string }[] = [];
  const got = await sql.begin(async (tx) => {
    const [{ ok }] = await tx<{ ok: boolean }[]>`select pg_try_advisory_xact_lock(${LOCK_KEY}) as ok`;
    if (!ok) return false;
    const changes = await tx<Change[]>`
      with cur as (
        select p.id as page_id, p.parent_id as table_id, p.workspace_id, p.title, p.created_at, p.last_edited_by, dp.id as prop_id,
          coalesce((select array_agg(distinct e::uuid order by e::uuid)
            from jsonb_array_elements_text(case jsonb_typeof(p.props -> dp.id::text) when 'array' then p.props -> dp.id::text when 'string' then jsonb_build_array(p.props -> dp.id::text) else '[]'::jsonb end) e
            where e ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'), '{}'::uuid[]) as ids
        from database_props dp join pages p on p.parent_id = dp.database_page_id and p.deleted_at is null
        where dp.type = 'person' ${tables ? tx`and dp.database_page_id in (select jsonb_array_elements_text(${JSON.stringify(tables)}::text::jsonb)::uuid)` : tx``})
      select c.page_id, c.table_id, c.workspace_id, c.title, c.created_at, c.last_edited_by, c.prop_id, c.ids, s.user_ids as old_ids
      from cur c left join row_person_state s on s.page_id = c.page_id and s.prop_id = c.prop_id
      where s.page_id is null or s.user_ids is distinct from c.ids
      order by c.page_id limit ${BATCH}`;
    more = changes.length === BATCH;
    if (!changes.length) return true;
    await tx`
      insert into row_person_state (page_id, prop_id, user_ids, updated_at)
      select r.page_id::uuid, r.prop_id::uuid, array(select jsonb_array_elements_text(r.ids)::uuid), now()
      from jsonb_to_recordset(${JSON.stringify(changes.map((c) => ({ page_id: c.page_id, prop_id: c.prop_id, ids: c.ids })))}::text::jsonb) as r(page_id text, prop_id text, ids jsonb)
      on conflict (page_id, prop_id) do update set user_ids = excluded.user_ids, updated_at = excluded.updated_at`;
    for (const c of changes) {
      const baseline = c.old_ids === null && now.getTime() - new Date(c.created_at).getTime() > NEW_ROW_MS;
      if (baseline) continue;
      const before = new Set(c.old_ids ?? []);
      for (const u of c.ids) if (!before.has(u)) added.push({ change: c, user: u });
    }
    return true;
  });
  if (!got) return { made: 0, more: true };
  let made = 0;
  for (const { change: c, user } of added) {
    const actor = c.last_edited_by;
    const r = await notify(sql, {
      workspaceId: c.workspace_id, userId: user, event: "row.person_added", actorId: actor, pageId: c.page_id, title: c.title || null,
      sourceId: `assign:${c.page_id}:${c.prop_id}:${user}:${now.getTime()}`, targetId: c.page_id, groupKey: groupKeys.assign(actor ?? "none", c.table_id),
      aimed: true, now,
    }).catch((e) => (console.error("[assignments]", (e as Error).message), null));
    if (r?.ok) {
      made++;
      await autoFollow(sql, { workspaceId: c.workspace_id, userId: user, pageId: c.page_id, reason: "assigned" }).catch(() => {});
    }
  }
  return { made, more };
}

/** The loop's pass: the tables that pinged or gained a person column, or all of them when that is due. Exported for the tests. */
export function assignmentLoop(sql: Sql, full = FULL_MS) {
  const dirty = new Set<string>();
  const columns = new Set<string>();
  let lastFull = 0;
  const ping = (tableId: string) => void dirty.add(tableId);
  const relisten = () => void (lastFull = 0); // pings may have been missed while away
  const tick = async (now = new Date()) => {
    const seen = await sql<{ id: string; table_id: string }[]>`select id, database_page_id as table_id from database_props where type = 'person'`;
    for (const c of seen) if (!columns.has(c.id)) (columns.add(c.id), dirty.add(c.table_id));
    const all = now.getTime() - lastFull >= full;
    if (!all && !dirty.size) return 0;
    const tables = all ? undefined : [...dirty];
    // Taken before the pass: a ping that lands while it runs waits for the next one.
    dirty.clear();
    try {
      const r = await assignmentPass(sql, now, tables);
      if (r.more) {
        if (tables) for (const t of tables) dirty.add(t);
        else lastFull = 0;
      } else if (all) lastFull = now.getTime();
      return r.made;
    } catch (e) {
      lastFull = 0;
      throw e;
    }
  };
  return { tick, ping, relisten };
}

/** The daily purge. Returns how many rows it deleted. */
export async function purgeNotifications(sql: Sql, now = new Date()): Promise<number> {
  const read = new Date(now.getTime() - 90 * 86_400_000);
  const archived = new Date(now.getTime() - 30 * 86_400_000);
  const r = await sql`
    delete from notifications where (read_at < ${read.toISOString()} or archived_at < ${archived.toISOString()}) and review_state is distinct from 'open'`;
  return r.count;
}

export function startAssignments(sql: Sql, every = ASSIGN_MS) {
  const loop = assignmentLoop(sql);
  void sql.listen("pbs_table", loop.ping, loop.relisten).catch((e) => console.error("[assignments] listen", (e as Error).message));
  const tick = guard("assignments", () => loop.tick());
  void tick();
  return setInterval(tick, every);
}

export function startDeliveryEvaluator(sql: Sql, every = EVAL_MS) {
  const tick = guard("notify-evaluate", () => evaluateDelivery(sql));
  void tick();
  return setInterval(tick, every);
}

export function startNotifyPurge(sql: Sql, every = PURGE_MS) {
  const tick = guard("notify-purge", () => purgeNotifications(sql));
  setTimeout(tick, 60_000).unref();
  return setInterval(tick, every);
}

/** All three. Returns the timers (clearInterval each to stop). */
export const startNotifyEvents = (sql: Sql) => [startAssignments(sql), startDeliveryEvaluator(sql), startNotifyPurge(sql)];
