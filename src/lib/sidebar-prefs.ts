/*
 * The person's own sidebar (Aman, 21 Dec 2026, like Notion): Recent (pages they opened, newest first) and which
 * sections show, in what order. Both live in users.settings, so they are per person and per organisation.
 * Pure: shared by the shell, the actions and the test.
 */

export const RECENT_KEY = "sidebar.recent";
export const SECTIONS_KEY = "sidebar.sections";
/** Kept in settings; the sidebar shows RECENT_SHOWN and the rest behind "More". */
export const RECENT_MAX = 20;
export const RECENT_SHOWN = 10;
/** The Account menu opens Customize sidebar (Shell) with this window event. */
export const CUSTOMIZE_SIDEBAR_EVENT = "pbs:customize-sidebar";

/** Notion's order: Recents, Favorites, Teamspaces, Shared, Private. */
export const SECTIONS = [
  ["recent", "Recent"],
  ["favorites", "Favorites"],
  ["teamspaces", "Teamspaces"],
  ["shared", "Shared with me"],
  ["private", "My pages"],
] as const;
export type SectionId = (typeof SECTIONS)[number][0];
export type SectionPrefs = { order: SectionId[]; hidden: SectionId[] };

const IDS = SECTIONS.map(([id]) => id) as SectionId[];
const isSection = (v: unknown): v is SectionId => IDS.includes(v as SectionId);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID.test(v);

/** Any stored or posted value as a full order (unknown ids dropped, missing ones appended in the default order). */
export function readSections(raw: unknown): SectionPrefs {
  const o = (raw && typeof raw === "object" ? raw : {}) as { order?: unknown; hidden?: unknown };
  const order = [...new Set(Array.isArray(o.order) ? o.order.filter(isSection) : [])];
  return {
    order: [...order, ...IDS.filter((id) => !order.includes(id))],
    hidden: [...new Set(Array.isArray(o.hidden) ? o.hidden.filter(isSection) : [])],
  };
}

export const readRecent = (raw: unknown): string[] => (Array.isArray(raw) ? [...new Set(raw.filter(isUuid))].slice(0, RECENT_MAX) : []);

/** `id` first, then the old list without it, capped. */
export const pushRecent = (list: string[], id: string) => [id, ...list.filter((x) => x !== id)].slice(0, RECENT_MAX);

/** The page or meeting a path opens, if any: /p/<id> and /meetings/<id>. */
export function openedId(pathname: string): string | null {
  const m = /^\/(?:p|meetings)\/([0-9a-f-]{36})(?:\/|$)/.exec(pathname);
  return m && isUuid(m[1]) ? m[1] : null;
}
