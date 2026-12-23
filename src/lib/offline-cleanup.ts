/**
 * 5A Offline copies: each person's IndexedDB copy of a page body is `pbs-page:<userId>:<pageId>`, so "View as"
 * (or anyone else on this browser) never opens another person's copy and switching deletes nothing.
 * A copy is deleted only on Delete forever (the whole subtree) or on an explicit access denial with nothing
 * unsynced: never on network errors, 500s, timeouts or a server action that vanished after a deploy.
 */

const PREFIX = "pbs-page:";
export const offlineDocName = (userId: string, pageId: string) => `${PREFIX}${userId}:${pageId}`;
/** Before per-person copies: one store per page, shared by everyone on the browser. Migrated on first open. */
export const legacyOfflineDocName = (pageId: string) => `${PREFIX}${pageId}`;

/** Deletes one IndexedDB store. Safe when IndexedDB is unavailable; a blocked delete finishes once the open copy closes. */
export async function deleteOfflineStore(name: string): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  await new Promise<void>((resolve) => {
    try {
      const req = indexedDB.deleteDatabase(name);
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
      req.onblocked = () => resolve();
    } catch {
      resolve();
    }
  });
}

/** The stores, among `names`, that hold a copy of one of `pageIds` (anyone's, or the legacy shared one). */
export function storesFor(names: string[], pageIds: string[]): string[] {
  const ids = new Set(pageIds);
  return names.filter((n) => n.startsWith(PREFIX) && ids.has(n.slice(n.lastIndexOf(":") + 1)));
}

/** Delete forever: every copy of these pages on this browser. */
export async function clearOfflineDocs(pageIds: string[]): Promise<void> {
  if (typeof indexedDB === "undefined" || !pageIds.length) return;
  // ponytail: without indexedDB.databases() (Firefox < 126) only the legacy names go; per-person copies stay until the browser evicts them.
  let names = pageIds.map(legacyOfflineDocName);
  try {
    if (typeof indexedDB.databases === "function") names = storesFor((await indexedDB.databases()).map((d) => d.name ?? ""), pageIds);
  } catch {}
  await Promise.all(names.map(deleteOfflineStore));
}

/* Token failures (H1) --------------------------------------------------------------------------------- */

/** What collabToken (src/server/share-actions.ts) answers. */
/** `signed_out` is not a denial: the offline copy stays and the editor tries again. */
export type TokenReply = { ok: true; token: string } | { ok: false; reason: "denied" | "signed_out" };
export type TokenOutcome = { kind: "token"; token: string } | { kind: "denied" } | { kind: "error"; error: unknown };

/**
 * Asks for a collab token and sorts the answer: only an explicit `{ ok: false, reason: "denied" }` is a denial.
 * Anything else that goes wrong (offline, a 500, a timeout, "Failed to find Server Action" after a deploy or HMR,
 * a malformed reply) is an error worth retrying, and must never cost the offline copy.
 */
export async function fetchCollabToken(call: () => Promise<TokenReply>, timeoutMs = 10_000): Promise<TokenOutcome> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const r = await Promise.race([call(), new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error("Token request timed out")), timeoutMs)))]);
    if (r && r.ok === true && typeof r.token === "string" && r.token) return { kind: "token", token: r.token };
    if (r && r.ok === false && r.reason === "denied") return { kind: "denied" };
    return { kind: "error", error: new Error("Unexpected token reply") };
  } catch (error) {
    return { kind: "error", error };
  } finally {
    clearTimeout(timer);
  }
}

/** The offline copy goes only on an explicit denial, and never while edits are still waiting to sync. */
export const shouldClearOfflineCopy = (o: { denied: boolean; unsynced: boolean }) => o.denied && !o.unsynced;

/* Legacy copies (H2) ---------------------------------------------------------------------------------- */

type LegacyDeps = {
  /** Store names on this browser (indexedDB.databases()). */
  list: () => Promise<string[]>;
  /** Loads a store into the doc and resolves once it has loaded (an IndexeddbPersistence on the same doc). */
  load: (name: string) => Promise<{ close: () => void }>;
  remove: (name: string) => Promise<void>;
};

/**
 * Moves a pre-per-person copy (`pbs-page:<pageId>`) into the doc of whoever opens the page first; the per-person
 * store then saves it as part of the doc. The legacy store is deleted afterwards so nobody else inherits it.
 * Returns whether there was one. Errors leave the legacy store where it is.
 */
export async function migrateLegacyOfflineDoc(pageId: string, deps: LegacyDeps): Promise<boolean> {
  const name = legacyOfflineDocName(pageId);
  try {
    if (!(await deps.list()).includes(name)) return false;
    const store = await deps.load(name);
    store.close();
    await deps.remove(name);
    return true;
  } catch {
    return false;
  }
}
