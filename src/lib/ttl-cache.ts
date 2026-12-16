/*
 * A small in-memory cache with a time-to-live and explicit invalidation, for reads that are expensive and rarely change
 * (templates: src/server/template-cache.ts). Concurrent readers share one load; a failed load is not kept.
 * ponytail: per process. One web server today; with several, move this behind a shared store (or 'use cache' + updateTag).
 */
export type TtlCache<T> = { get(key: string, load: () => Promise<T>): Promise<T>; drop(key: string): void };

export function ttlCache<T>(ttlMs: number, now: () => number = Date.now): TtlCache<T> {
  const entries = new Map<string, { at: number; value: Promise<T> }>();
  return {
    get(key, load) {
      const hit = entries.get(key);
      if (hit && now() - hit.at < ttlMs) return hit.value;
      const entry = { at: now(), value: load() };
      entries.set(key, entry);
      entry.value.catch(() => entries.get(key) === entry && entries.delete(key));
      return entry.value;
    },
    drop: (key) => void entries.delete(key),
  };
}
