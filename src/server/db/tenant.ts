/*
 * 7.8 GP-1: which organisation the database work in hand is for (docs/general/DATABASE-SEPARATION.md). No "server-only":
 * collab loads it. Nothing here limits a query unless PBS_RLS=1. The holder is kept on globalThis because Next bundles
 * instrumentation and the app separately and both must see the same one.
 */
import { AsyncLocalStorage } from "node:async_hooks";

/** `box` is shared by a holder and the asSystem() blocks inside it, so setWorkspace() there is not lost. */
type Holder = { box: { id: string | null }; system: boolean };
const g = globalThis as unknown as { __pbsTenant?: AsyncLocalStorage<Holder>; __pbsServesRequests?: boolean };
const store = (g.__pbsTenant ??= new AsyncLocalStorage<Holder>());

export const rlsOn = () => process.env.PBS_RLS === "1";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The id goes into a connection option, so only a uuid gets that far. */
function checked(id: string) {
  if (!UUID.test(id)) throw new Error("Not an organisation id.");
  return id.toLowerCase();
}

/** A holder for one web request: no organisation (every table reads empty) until setWorkspace(). */
export const inRequest = <T>(fn: () => T): T => store.run({ box: { id: null }, system: false }, fn);

/** The request in hand is for this organisation. Outside a holder (collab, scripts, tests) it does nothing. */
export function setWorkspace(id: string) {
  const holder = store.getStore();
  if (holder) holder.box.id = checked(id);
}

/** Runs `fn` for one organisation, whatever the surrounding request is for. A later setWorkspace() outside doesn't reach it. */
export const withWorkspace = <T>(id: string, fn: () => T): T => store.run({ box: { id: checked(id) }, system: false }, fn);

/**
 * Runs `fn` with no separation: for lookups that are across organisations by nature. Every file that calls it is listed,
 * with why, in src/server/db/rls-allow.test.ts. Never inside a transaction: it uses another connection.
 */
export const asSystem = <T>(fn: () => T): T => (rlsOn() ? store.run({ box: store.getStore()?.box ?? { id: null }, system: true }, fn) : fn());

/** null: the owner's connection (no limit). "": limited, no organisation yet. Otherwise the organisation's id. */
export function tenant(): string | null {
  if (!rlsOn()) return null;
  const holder = store.getStore();
  if (holder) return holder.system ? null : (holder.box.id ?? "");
  // In the web server work that lost its request gets nothing, never everything.
  return g.__pbsServesRequests ? "" : null;
}

/** Whose work this is, with or without separation: the transaction queue keeps one organisation from filling the pool. */
export const orgHint = (): string | null => store.getStore()?.box.id ?? null;

/** instrumentation.ts: every request the Node HTTP server receives gets its own holder. */
export async function holdRequests() {
  const { Server } = await import("node:http");
  if (g.__pbsServesRequests) return;
  g.__pbsServesRequests = true;
  const emit = Server.prototype.emit;
  Server.prototype.emit = function (this: InstanceType<typeof Server>, event: string | symbol, ...args: unknown[]) {
    const run = () => Reflect.apply(emit, this, [event, ...args]) as boolean;
    return event === "request" ? inRequest(run) : run();
  } as typeof emit;
}
