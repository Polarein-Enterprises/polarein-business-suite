/** Pure helpers for 4B Synced blocks (shared by UI and tests). */

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/** Extracts a synced block page UUID from a pasted "#pbs-synced:<id>" string or bare UUID. */
export function parseSyncedRef(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  const tag = s.match(/#pbs-synced:([0-9a-f-]{36})/i);
  if (tag && UUID_RE.test(tag[1])) return tag[1].toLowerCase();
  const bare = s.match(/^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i);
  return bare ? bare[1].toLowerCase() : null;
}

export type GenericBlock = { id?: string; children?: GenericBlock[]; [k: string]: unknown };

/** Clones blocks recursively without their Yjs block IDs so "Unsync" inserts fresh independent blocks. */
export function stripBlockIds<T extends GenericBlock>(blocks: T[]): Omit<T, "id">[] {
  return blocks.map(({ id: _id, children, ...rest }) => ({
    ...rest,
    ...(Array.isArray(children) && children.length ? { children: stripBlockIds(children) } : {}),
  })) as Omit<T, "id">[];
}
