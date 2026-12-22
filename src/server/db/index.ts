import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";
import { asSystem, rlsOn, tenant } from "./tenant";

const url = process.env.DATABASE_URL ?? "postgres://localhost:5432/pbs";
const globalForDb = globalThis as unknown as { sql?: ReturnType<typeof postgres>; __pbsPools?: Map<string, Pool> };
// One pool per process, reused across dev hot reloads.
const client = (globalForDb.sql ??= postgres(url, { max: 10 }));
const owner = drizzle(client, { schema });

/*
 * 7.8 GP-1, only with PBS_RLS=1: one small pool per organisation. Its connections start as role pbs_app with the
 * organisation fixed for their life, so it can't carry over through reuse. Idle connections close after 20 s; the least
 * recently used pool is closed above POOLS. The owner pool above stays for system work.
 * ponytail: a pool in a transaction or used in the last 2 s is never closed, so more than POOLS organisations active at
 * once exceed the cap (5 connections each). PgBouncer or a higher max_connections if that ever happens.
 */
const POOLS = 8;
// Some transactions also ask `db` for a query while they hold their connection. Two of the five stay free for those, so
// transactions can't all wait for each other.
const TRANSACTIONS = 3;
type Pool = { client: ReturnType<typeof postgres>; db: typeof owner; used: number; busy: number };

function pool(workspaceId: string): Pool {
  const pools = (globalForDb.__pbsPools ??= new Map<string, Pool>());
  let p = pools.get(workspaceId);
  if (p) pools.delete(workspaceId); // re-inserted below: a Map keeps insertion order, so the first is the least recently used
  else {
    const c = postgres(url, { max: 5, idle_timeout: 20, connection: { role: "pbs_app", ...(workspaceId ? { "app.workspace_id": workspaceId } : {}) } });
    const made: Pool = { client: c, db: drizzle(c, { schema }), used: 0, busy: 0 };
    const begin = c.begin.bind(c) as (...args: unknown[]) => Promise<unknown>;
    let running = 0;
    const waiting: (() => void)[] = [];
    c.begin = (async (...args: unknown[]) => {
      made.busy++;
      if (running < TRANSACTIONS) running++;
      else await new Promise<void>((go) => waiting.push(go)); // the one that ends hands its place over
      try {
        return await begin(...args);
      } finally {
        made.busy--;
        const next = waiting.shift();
        if (next) next();
        else running--;
      }
    }) as typeof c.begin;
    p = made;
  }
  p.used = Date.now();
  pools.set(workspaceId, p);
  for (const [id, old] of pools) {
    if (pools.size <= POOLS) break;
    if (old.busy || p.used - old.used < 2000) continue;
    pools.delete(id);
    void old.client.end();
  }
  return p;
}

/** `db` and `db.$client` that pick the pool of the current organisation at each use. */
function separated(): typeof owner {
  const current = () => {
    const id = tenant();
    return id === null ? { client, db: owner } : pool(id);
  };
  const pick = (target: object, key: string | symbol) => {
    const v = Reflect.get(target, key, target) as unknown;
    return typeof v === "function" ? v.bind(target) : v;
  };
  const sql = new Proxy(client, {
    apply: (_, __, args) => Reflect.apply(current().client, undefined, args),
    get: (_, key) => pick(current().client, key),
  });
  return new Proxy(owner, { get: (_, key) => (key === "$client" ? sql : pick(current().db, key)) });
}

export const db = rlsOn() ? separated() : owner;
export { schema };

/**
 * A lookup across organisations on `q`, the handle the caller would use anyway. With separation in force it runs on the
 * owner's connection instead (so it never sees what `q`'s transaction has not committed). Allow-listed like asSystem().
 */
export const crossOrg = <Q, T>(q: Q, fn: (q: Q) => T): T => (tenant() === null ? fn(q) : asSystem(() => fn(db as unknown as Q)));
