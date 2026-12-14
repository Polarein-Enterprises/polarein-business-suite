/*
 * Teamspace icon values. Two columns:
 *   icon_url   "/api/files/<uuid>" (an uploaded PNG, JPEG, WebP or GIF). Wins when set.
 *   icon_emoji an emoji ("🚀") or a default line icon as "icon:<name>" ("icon:rocket").
 * Pure: shared by the server action, the picker and TeamspaceIcon.
 */

export const DEFAULT_ICONS = [
  "briefcase", "rocket", "compass", "chart", "code", "design", "megaphone", "people", "folder", "book", "calendar",
  "cart", "shield", "globe", "home", "building", "bulb", "target", "flag", "star", "heart", "bolt", "gear", "wrench",
  "mail", "chat", "phone", "camera", "music", "box", "truck", "money", "leaf", "flask", "coffee", "trophy", "pin",
  "cloud", "database", "grid", "cap", "clipboard", "layers", "lock",
] as const;
export type DefaultIcon = (typeof DEFAULT_ICONS)[number];

export const ICON_PREFIX = "icon:";
/** Types the picker accepts. SVG is left out: /api/files serves it as a download, so it can't be an <img>. */
export const ICON_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
export const MAX_ICON_BYTES = 2 * 1024 * 1024;

const FILE_URL = /^\/api\/files\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isFileUrl = (s: string) => FILE_URL.test(s);
export const fileIdOf = (url: string) => url.slice("/api/files/".length);

export const isDefaultIcon = (name: string): name is DefaultIcon => (DEFAULT_ICONS as readonly string[]).includes(name);

/** An emoji or "icon:<known name>", at most 16 characters, no markup. */
export function isIconEmojiValue(s: string): boolean {
  if (!s || s.length > 16) return false;
  if (s.startsWith(ICON_PREFIX)) return isDefaultIcon(s.slice(ICON_PREFIX.length));
  return !/[<>"'\s]/.test(s);
}

export type TeamspaceIconValue = { kind: "image"; url: string } | { kind: "icon"; name: DefaultIcon } | { kind: "emoji"; emoji: string } | null;

export function parseTeamspaceIcon(emoji: string | null | undefined, url?: string | null): TeamspaceIconValue {
  if (url && isFileUrl(url)) return { kind: "image", url };
  if (!emoji) return null;
  if (emoji.startsWith(ICON_PREFIX)) {
    const name = emoji.slice(ICON_PREFIX.length);
    return isDefaultIcon(name) ? { kind: "icon", name } : null;
  }
  return { kind: "emoji", emoji };
}
