/*
 * 7.7 SN-10 (Q21): the one place an API or MCP request says "run the existing actions as this person". session.ts reads currentActor()
 * first; outside withActor it returns null and the cookie path is untouched. AsyncLocalStorage is per async chain, so two requests
 * with different actors never see each other's value. No import from session.ts at runtime (it imports this file).
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { CurrentUser } from "../session";
import { setWorkspace } from "../db/tenant";

const store = new AsyncLocalStorage<CurrentUser>();

export const currentActor = (): CurrentUser | null => store.getStore() ?? null;

export const withActor = <T>(actor: CurrentUser, fn: () => Promise<T> | T): Promise<T> | T => {
  setWorkspace(actor.workspaceId);
  return store.run(actor, fn);
};
