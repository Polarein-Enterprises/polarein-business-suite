/*
 * 7.2.15 (TB-15): one Postgres LISTEN per process fanning table pings out to open SSE streams
 * (src/app/api/databases/[id]/stream/route.ts). Writers ping through tableNotify (table-engine.ts).
 */
import postgres from "postgres";
import { TABLE_CHANNEL } from "./table-engine";

type Fn = () => void;
type Hub = { subs: Map<string, Set<Fn>>; ready: Promise<unknown>; pg: postgres.Sql };
const g = globalThis as unknown as { tableHub?: Hub };

function hub(): Hub {
  if (g.tableHub) return g.tableHub;
  const subs = new Map<string, Set<Fn>>();
  // postgres-js keeps the LISTEN connection open and re-listens after a drop.
  const pg = postgres(process.env.DATABASE_URL ?? "postgres://localhost:5432/pbs", { max: 1, connection: { application_name: "pbs-table-stream" } });
  const ready = pg.listen(TABLE_CHANNEL, (id) => subs.get(id)?.forEach((f) => f())).catch((e) => {
    g.tableHub = undefined; // the next subscriber retries
    void pg.end();
    throw e;
  });
  return (g.tableHub = { subs, ready, pg });
}

/** Calls `fn` whenever the table changes in any process. Resolves once listening; returns the unsubscribe. */
export async function onTableChange(tableId: string, fn: Fn): Promise<() => void> {
  const h = hub();
  const set = h.subs.get(tableId) ?? new Set();
  h.subs.set(tableId, set.add(fn));
  const off = () => {
    set.delete(fn);
    if (!set.size && h.subs.get(tableId) === set) h.subs.delete(tableId);
  };
  try {
    await h.ready;
  } catch (e) {
    off();
    throw e;
  }
  return off;
}
