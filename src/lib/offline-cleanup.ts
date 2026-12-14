/**
 * 5A Offline copy cleanup: deletes IndexedDB copies (`pbs-page:<id>`) on page deletion/trash,
 * sign-out / "View as" switch, or confirmed access revocation — NEVER on transient offline errors.
 */

export const offlineDocName = (pageId: string) => `pbs-page:${pageId}`;

/** Deletes the locally cached Yjs IndexedDB store for one page. Safe when IndexedDB is unavailable. */
export async function clearOfflineDoc(pageId: string): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  await new Promise<void>((resolve) => {
    try {
      const req = indexedDB.deleteDatabase(offlineDocName(pageId));
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
      req.onblocked = () => resolve();
    } catch {
      resolve();
    }
  });
}

/** Clears every `pbs-page:*` IndexedDB store in this browser (e.g. sign-out or View as change). */
export async function clearAllOfflineDocs(): Promise<void> {
  if (typeof indexedDB === "undefined" || typeof indexedDB.databases !== "function") return;
  try {
    const list = await indexedDB.databases();
    await Promise.all(
      list
        .map((d) => d.name)
        .filter((n): n is string => Boolean(n && n.startsWith("pbs-page:")))
        .map((n) => clearOfflineDoc(n.slice("pbs-page:".length))),
    );
  } catch {
    // Some privacy modes disallow databases(); ignore cleanly.
  }
}

/**
 * Decides whether a token/auth failure should purge the local offline cache.
 * Only clears on confirmed revocation (`online` and server rejected/denied access), never when offline.
 */
export function shouldClearOfflineOnAuthError(opts: { online: boolean; tokenRejected: boolean }): boolean {
  return opts.online && opts.tokenRejected;
}
