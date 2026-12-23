import { AsyncLocalStorage } from "node:async_hooks";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";
import { asSystem, orgHint, rlsOn, tenant } from "./tenant";

const url = process.env.DATABASE_URL ?? "postgres://localhost:5432/pbs";
const globalForDb = globalThis as unknown as { sql?: ReturnType<typeof postgres>; __pbsPools?: Map<string, Pool> };
// Every query here is short and frequent: compiling one (JIT) costs more than it saves, 0.3 to 1.5 s on the big ones.
// work_mem: sorting a large table's rows or search hits in memory, not through a temporary file.
const session = { jit: "off", work_mem: "16MB" };
// One pool per process, reused across dev hot reloads.
const client = (globalForDb.sql ??= reserve(postgres(url, { max: 10, connection: session }), 7));
const owner = drizzle(client, { schema });

/*
 * 7.8 GP-1, only with PBS_RLS=1: one small pool per organisation. Its connections start as role pbs_app with the
 * organisation fixed for their life, so it can't carry over through reuse. Idle connections close after 20 s; the least
 * recently used pool is closed above POOLS. The owner pool above stays for system work.
 * ponytail: a pool in a transaction or used in the last 2 s is never closed, so more than POOLS organisations active at
 * once exceed the cap (5 connections each). PgBouncer or a higher max_connections if that ever happens.
 */
const POOLS = 8;
type Pool = { client: ReturnType<typeof postgres>; db: typeof owner; used: number; busy: number };

/*
 * At most `limit` transactions run at once, so plain queries always find a connection, and at most PER_ORG of them for one
 * organisation: its writers wait for each other's lock, and must not fill the pool while they do. Further ones wait.
 */
const PER_ORG = 4;
function reserve(c: ReturnType<typeof postgres>, limit: number, count: (n: 1 | -1) => void = () => {}) {
  const begin = c.begin.bind(c) as (...args: unknown[]) => Promise<unknown>;
  let running = 0;
  const perOrg = new Map<string, number>();
  let waiting: { org: string | null; go: () => void }[] = [];
  const free = (org: string | null) => running < limit && (!org || (perOrg.get(org) ?? 0) < PER_ORG);
  const take = (org: string | null, n: 1 | -1) => {
    running += n;
    if (org) perOrg.set(org, (perOrg.get(org) ?? 0) + n);
  };
  c.begin = (async (...args: unknown[]) => {
    const org = orgHint();
    count(1);
    if (free(org)) take(org, 1);
    else await new Promise<void>((go) => waiting.push({ org, go })); // whoever ends takes the place for it
    try {
      return await begin(...args);
    } finally {
      count(-1);
      take(org, -1);
      waiting = waiting.filter((w) => {
        if (!free(w.org)) return true;
        take(w.org, 1);
        w.go();
        return false;
      });
    }
  }) as typeof c.begin;
  return c;
}

function pool(workspaceId: string): Pool {
  const pools = (globalForDb.__pbsPools ??= new Map<string, Pool>());
  let p = pools.get(workspaceId);
  if (p) pools.delete(workspaceId); // re-inserted below: a Map keeps insertion order, so the first is the least recently used
  else {
    const c = postgres(url, { max: 5, idle_timeout: 20, connection: { ...session, role: "pbs_app", ...(workspaceId ? { "app.workspace_id": workspaceId } : {}) } });
    const made: Pool = { client: c, db: drizzle(c, { schema }), used: 0, busy: 0 };
    reserve(c, 3, (n) => (made.busy += n)); // of 5; `busy` keeps a pool with a transaction from being closed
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

const base = rlsOn() ? separated() : owner;

/*
 * Inside `db.transaction` everything that asks `db` for something, however deep (access checks, hidden columns), gets the
 * transaction: one that holds its connection never asks the pool for a second one, where it could wait for writers that are
 * waiting for it. `afterCommit` runs work once the transaction has committed and its locks are gone.
 */
type Scope = { tx: unknown; tenant: string | null; done: boolean; after: (() => Promise<unknown>)[]; nested?: Promise<unknown> };
const scope = new AsyncLocalStorage<Scope>();
/** The transaction in hand, unless it ended or the work has moved to another connection (asSystem, crossOrg). */
const current = () => {
  const s = scope.getStore();
  return s && !s.done && s.tenant === tenant() ? s : undefined;
};

export function afterCommit(fn: () => Promise<unknown>): Promise<unknown> | void {
  const s = current();
  if (s) return void s.after.push(fn);
  return fn();
}

/** Runs `fn` with `tx` as the transaction every `db` call inside it gets. */
async function inScope(tx: unknown, after: Scope["after"], fn: (tx: never) => Promise<unknown>) {
  const s: Scope = { tx, tenant: tenant(), done: false, after };
  try {
    return await scope.run(s, () => fn(tx as never));
  } finally {
    s.done = true;
  }
}

/*
 * A transaction inside a transaction is a savepoint with a scope of its own: what `db` does in it rolls back with it
 * alone, and its afterCommit work is kept only if it succeeds. Savepoints share one connection, so sibling blocks
 * (Promise.all) take turns.
 */
function nested(outer: Scope, fn: (tx: never) => Promise<unknown>) {
  const run = async () => {
    const after: Scope["after"] = [];
    const out = await (outer.tx as typeof base).transaction((tx) => inScope(tx, after, fn));
    outer.after.push(...after);
    return out;
  };
  const turn = (outer.nested ?? Promise.resolve()).then(run);
  outer.nested = turn.catch(() => {});
  return turn;
}

const transaction = async (fn: (tx: never) => Promise<unknown>, config?: unknown) => {
  const outer = current();
  if (outer) {
    if (config) throw new Error("A nested transaction can't choose its own isolation level.");
    return nested(outer, fn);
  }
  const after: Scope["after"] = [];
  const out = await base.transaction((tx) => inScope(tx, after, fn), config as never);
  for (const run of after) await run();
  return out;
};

export const db = new Proxy(base, {
  get(target, key) {
    if (key === "transaction") return transaction;
    const s = current();
    // `db.$client` too: inside a transaction, raw SQL runs on the transaction's own connection.
    if (key === "$client") return s ? (s.tx as { session: { client: unknown } }).session.client : target.$client;
    const from = (s ? s.tx : target) as object;
    const v = Reflect.get(from, key, from) as unknown;
    return typeof v === "function" ? v.bind(from) : v;
  },
}) as typeof base;
export { schema };

/**
 * A lookup across organisations on `q`, the handle the caller would use anyway. With separation in force it runs on the
 * owner's connection instead (so it never sees what `q`'s transaction has not committed). Allow-listed like asSystem().
 */
export const crossOrg = <Q, T>(q: Q, fn: (q: Q) => T): T => (tenant() === null ? fn(q) : asSystem(() => fn(db as unknown as Q)));
