/*
 * 7.2: "a partial expression index per sorted or filtered field on tables over about 10,000 rows, made in the background and
 * dropped after 30 days unused". The web process notes which fields large views use (view_indexes); this tick, in the collab
 * process, makes and drops the indexes. Always `concurrently`, so no write waits. At most MAX_PER_ORG per organisation, the
 * most recently used first. The expression is the one the query uses (src/server/views-sql.ts), or the database would not use it.
 */
import { createHash } from "node:crypto";
import type { Sql } from "postgres";
import { fieldExpr, type FieldKind } from "../src/server/views-sql";

export const MAX_PER_ORG = 20;
export const UNUSED_DAYS = 30;
const EVERY_MS = 10 * 60_000;
const PREFIX = "pbs_vx_";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type Want = { database_id: string; field: string; time_zone: string };
/** `field` is "kind:propId". */
function definition(w: Want): { name: string; sql: string } | null {
  const [kind, propId] = w.field.split(":") as [FieldKind, string];
  if (!UUID.test(w.database_id) || !["number", "select", "checkbox", "date", "created", "edited"].includes(kind)) return null;
  // The column's time zone is part of a date's expression.
  const zoned = kind === "date" || kind === "created" || kind === "edited";
  let expr: string;
  try {
    expr = fieldExpr(kind, propId, w.time_zone);
  } catch {
    return null;
  }
  const name = PREFIX + createHash("sha256").update(`${w.database_id}|${w.field}|${zoned ? w.time_zone : ""}`).digest("hex").slice(0, 24);
  return { name, sql: `create index concurrently if not exists ${name} on pages ((${expr}), (position collate "C")) where parent_id = '${w.database_id}' and deleted_at is null` };
}

/** One pass: what should be indexed now is, and nothing else. Returns the statements it ran (tests). */
export async function viewIndexTick(sql: Sql): Promise<string[]> {
  const done: string[] = [];
  const conn = await sql.reserve();
  try {
    const [{ got }] = await conn<{ got: boolean }[]>`select pg_try_advisory_lock(hashtext('pbs_view_indexes')) as got`;
    if (!got) return done;
    try {
      await conn`delete from view_indexes where used_at < now() - make_interval(days => ${UNUSED_DAYS})`;
      const wanted = await conn<Want[]>`
        select database_id, field, time_zone from (
          select v.*, row_number() over (partition by v.workspace_id order by v.used_at desc, v.database_id, v.field) as n
          from view_indexes v join pages p on p.id = v.database_id and p.deleted_at is null
        ) x where n <= ${MAX_PER_ORG}`;
      const want = new Map(wanted.flatMap((w) => { const d = definition(w); return d ? [[d.name, d.sql] as const] : []; }));
      // An index left invalid by an interrupted build is dropped and made again.
      const have = await conn<{ name: string; valid: boolean }[]>`
        select c.relname as name, i.indisvalid as valid from pg_index i join pg_class c on c.oid = i.indexrelid
        where i.indrelid = 'pages'::regclass and left(c.relname, ${PREFIX.length}) = ${PREFIX}`;
      const kept = new Set<string>();
      for (const h of have) {
        if (want.has(h.name) && h.valid) kept.add(h.name);
        else {
          const drop = `drop index concurrently if exists ${h.name}`;
          await conn.unsafe(drop);
          done.push(drop);
        }
      }
      let made = false;
      for (const [name, create] of want) {
        if (kept.has(name)) continue;
        try {
          await conn.unsafe(create);
          done.push(create);
          made = true;
        } catch (e) {
          console.warn("[view-indexes] not made:", name, e instanceof Error ? e.message : e);
        }
      }
      if (made) await conn`analyze pages`;
    } finally {
      await conn`select pg_advisory_unlock(hashtext('pbs_view_indexes'))`;
    }
  } finally {
    conn.release();
  }
  return done;
}

export function startViewIndexes(sql: Sql) {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await viewIndexTick(sql);
    } catch (e) {
      console.warn("[view-indexes]", e instanceof Error ? e.message : e);
    } finally {
      running = false;
    }
  };
  setInterval(() => void tick(), EVERY_MS).unref();
  setTimeout(() => void tick(), 30_000).unref();
}
