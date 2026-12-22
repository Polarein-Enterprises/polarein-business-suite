/*
 * Keyboard shortcuts (workspace-plan §4.7), Notion's set. One list feeds the global handler (CommandPalette),
 * the palette's hints and the ? sheet. Keys are written once, platform-neutral: "Mod" is ⌘ on a Mac, Ctrl elsewhere.
 * Editor entries are BlockNote's own keys, listed so the sheet is complete; nothing here handles them.
 */
export const SHORTCUTS_EVENT = "pbs:shortcuts";
/** Opens the command palette without a keyboard (the phone top bar's search button). Here, not in CommandPalette, so the Shell can fire it without loading the palette. */
export const PALETTE_EVENT = "pbs:palette";

export const GROUPS = ["General", "Page", "Calendar", "Editor"] as const;
export type Shortcut = { id: string; keys: string; alt?: string; label: string; group: (typeof GROUPS)[number] };

export const SHORTCUTS = [
  { id: "palette", keys: "Mod+K", alt: "Mod+P", label: "Search and commands", group: "General" },
  { id: "newPage", keys: "Mod+N", label: "New page", group: "General" },
  { id: "back", keys: "Mod+[", label: "Back", group: "General" },
  { id: "forward", keys: "Mod+]", label: "Forward", group: "General" },
  { id: "sidebar", keys: "Mod+\\", label: "Show or hide the sidebar", group: "General" }, // SidebarCollapse handles it
  { id: "settings", keys: "Mod+,", label: "Settings", group: "General" }, // SettingsShortcut handles it
  { id: "theme", keys: "Mod+Shift+L", label: "Next theme", group: "General" },
  { id: "shortcuts", keys: "Mod+/", alt: "?", label: "Keyboard shortcuts", group: "General" },
  { id: "parent", keys: "Mod+Shift+U", label: "Go to the parent page", group: "Page" },
  { id: "copyLink", keys: "Mod+L", label: "Copy link to the page", group: "Page" },
  { id: "comments", keys: "Mod+Shift+M", label: "Comment on the selected text; with nothing selected, show or hide comments", group: "Page" },
  { id: "present", keys: "Mod+Shift+P", alt: "Mod+Alt+P", label: "Present", group: "Page" },
  // Calendar page (7.4): bare keys, only while no text field has focus; handled by CalendarPage, not the global handler.
  { id: "calDay", keys: "D", label: "Calendar: Day view", group: "Calendar" },
  { id: "calWeek", keys: "W", label: "Calendar: Week view", group: "Calendar" },
  { id: "calMonth", keys: "M", label: "Calendar: Month view", group: "Calendar" },
  { id: "calAgenda", keys: "A", label: "Calendar: Agenda view", group: "Calendar" },
  { id: "calToday", keys: "T", label: "Calendar: Today", group: "Calendar" },
  { id: "calNew", keys: "N", alt: "C", label: "Calendar: New event", group: "Calendar" },
  { id: "calNext", keys: "ArrowRight", alt: "J", label: "Calendar: Next range", group: "Calendar" },
  { id: "calPrev", keys: "ArrowLeft", alt: "K", label: "Calendar: Previous range", group: "Calendar" },
  { id: "slash", keys: "/", label: "Insert a block", group: "Editor" },
  { id: "bold", keys: "Mod+B", label: "Bold", group: "Editor" },
  { id: "italic", keys: "Mod+I", label: "Italic", group: "Editor" },
  { id: "underline", keys: "Mod+U", label: "Underline", group: "Editor" },
  { id: "strike", keys: "Mod+Shift+S", label: "Strikethrough", group: "Editor" },
  { id: "code", keys: "Mod+E", label: "Inline code", group: "Editor" },
  { id: "text", keys: "Mod+Alt+0", label: "Turn into text", group: "Editor" },
  { id: "h1", keys: "Mod+Alt+1", label: "Turn into heading 1", group: "Editor" },
  { id: "h2", keys: "Mod+Alt+2", label: "Turn into heading 2", group: "Editor" },
  { id: "h3", keys: "Mod+Alt+3", label: "Turn into heading 3", group: "Editor" },
  { id: "toggle", keys: "Mod+Shift+6", label: "Turn into toggle list", group: "Editor" },
  { id: "numbered", keys: "Mod+Shift+7", label: "Turn into numbered list", group: "Editor" },
  { id: "bulleted", keys: "Mod+Shift+8", label: "Turn into bulleted list", group: "Editor" },
  { id: "todo", keys: "Mod+Shift+9", label: "Turn into to-do list", group: "Editor" },
  { id: "moveUp", keys: "Mod+Shift+ArrowUp", label: "Move block up", group: "Editor" },
  { id: "moveDown", keys: "Mod+Shift+ArrowDown", label: "Move block down", group: "Editor" },
  { id: "duplicate", keys: "Mod+D", label: "Duplicate block", group: "Editor" },
  { id: "blockMenu", keys: "Mod+Alt+/", label: "Open block menu", group: "Editor" },
  { id: "lastColor", keys: "Mod+Shift+H", label: "Apply last colour or highlight", group: "Editor" },
  { id: "expandToggles", keys: "Mod+Alt+T", label: "Expand or collapse all toggles", group: "Editor" },
  { id: "indent", keys: "Tab", label: "Indent", group: "Editor" },
  { id: "outdent", keys: "Shift+Tab", label: "Outdent", group: "Editor" },
  { id: "undo", keys: "Mod+Z", label: "Undo", group: "Editor" },
  { id: "redo", keys: "Mod+Shift+Z", label: "Redo", group: "Editor" },
] as const satisfies readonly Shortcut[];
export type ShortcutId = (typeof SHORTCUTS)[number]["id"];

export const isMac = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

const MAC: Record<string, string> = { Mod: "⌘", Shift: "⇧", Alt: "⌥", ArrowUp: "↑", ArrowDown: "↓" };
const OTHER: Record<string, string> = { Mod: "Ctrl", ArrowUp: "↑", ArrowDown: "↓" };

/** "Mod+Shift+L" → "⌘⇧L" on a Mac, "Ctrl+Shift+L" elsewhere. */
export function formatKeys(keys: string, mac: boolean): string {
  const parts = keys.split("+").map((k) => (mac ? MAC : OTHER)[k] ?? k);
  return mac ? parts.join("") : parts.join("+");
}

/** Physical key codes for punctuation, so Shift or ⌥ changing e.key doesn't matter. */
const CODE: Record<string, string> = { "[": "BracketLeft", "]": "BracketRight", "\\": "Backslash", ",": "Comma", "/": "Slash", ".": "Period", ";": "Semicolon", "'": "Quote", "=": "Equal", "-": "Minus" };

export function matches(e: Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">, keys: string, mac: boolean): boolean {
  const parts = keys.split("+");
  const k = parts.pop()!;
  if ((mac ? e.metaKey : e.ctrlKey) !== parts.includes("Mod") || (mac ? e.ctrlKey : e.metaKey)) return false;
  if (e.altKey !== parts.includes("Alt")) return false;
  if (k !== "?" && e.shiftKey !== parts.includes("Shift")) return false; // "?" needs Shift on most layouts
  // Letters and digits: e.key for the layout, e.code because ⌥ turns ⌥P into "π" on a Mac.
  if (/^[A-Z]$/.test(k)) return e.key.toUpperCase() === k || e.code === `Key${k}`;
  if (/^[0-9]$/.test(k)) return e.key === k || e.code === `Digit${k}`;
  return CODE[k] ? e.code === CODE[k] || e.key === k : e.key === k;
}

/* Per-person overrides (users.settings["keys.shortcuts"], src/server/shortcut-actions.ts). Only the ones PBS handles itself can change; the editor's are BlockNote's. */
export const SHORTCUTS_KEY = "keys.shortcuts";
export const SHORTCUTS_CHANGED = "pbs:shortcuts-changed";
export const EDITABLE: readonly ShortcutId[] = ["calDay", "calWeek", "calMonth", "calAgenda", "calToday", "calNew", "calNext", "calPrev", "palette", "newPage", "back", "forward", "sidebar", "settings", "theme", "shortcuts", "parent", "copyLink", "present"];
const BINDING = /^(?:(?:Mod|Alt|Shift)\+){0,3}(?:[A-Z0-9\[\]\\,\/.;'=-]|Arrow(?:Up|Down|Left|Right)|F(?:[1-9]|1[0-2]))$/;
let overrides: Record<string, string> = {};
export const setShortcutOverrides = (o: Record<string, string>) => void (overrides = o);
export const getShortcutOverrides = () => overrides;

/** The keys a shortcut has now: the person's own, else the default. */
export const keysOf = (id: ShortcutId, o: Record<string, string> = overrides) => o[id] ?? SHORTCUTS.find((s) => s.id === id)!.keys;
/** Every binding in use, with the shortcut it belongs to; an overridden shortcut loses its default alt. */
function bindings(o: Record<string, string>, mac: boolean) {
  return SHORTCUTS.flatMap((s) => [[formatKeys(keysOf(s.id, o), mac), s] as const, ...("alt" in s && !o[s.id] ? [[formatKeys(s.alt, mac), s] as const] : [])]);
}
/** The other shortcut already using these keys, if any. */
export function conflictWith(id: ShortcutId, keys: string, mac: boolean, o: Record<string, string> = overrides) {
  const f = formatKeys(keys, mac);
  return bindings(o, mac).find(([k, s]) => k === f && s.id !== id)?.[1];
}
/** Keeps only valid, editable, conflict-free overrides that differ from the default (what's stored and what's read back). */
export function cleanOverrides(raw: unknown, mac = false): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const id of EDITABLE) {
    const v = (raw as Record<string, unknown>)[id];
    if (typeof v !== "string" || !BINDING.test(v) || v === SHORTCUTS.find((s) => s.id === id)!.keys) continue;
    if (!conflictWith(id, v, mac, out) && !conflictWith(id, v, !mac, out)) out[id] = v;
  }
  return out;
}

/** "Mod+Shift+K" from a key press, for recording a new binding; null while only modifiers are down or the combination isn't allowed (it needs ⌘/Ctrl or ⌥, so typing is never taken). */
export function bindingFrom(e: Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">, mac: boolean): string | null {
  const mod = mac ? e.metaKey : e.ctrlKey;
  if (!mod && !e.altKey) return null;
  if (mac ? e.ctrlKey : e.metaKey) return null;
  let k = /^Key[A-Z]$/.test(e.code) ? e.code.slice(3) : /^Digit[0-9]$/.test(e.code) ? e.code.slice(5) : (Object.entries(CODE).find(([, c]) => c === e.code)?.[0] ?? (e.key.length === 1 ? e.key.toUpperCase() : e.key));
  if (["Meta", "Control", "Alt", "Shift", "Dead"].includes(k)) return null;
  if (e.code === "Period") k = ".";
  const keys = [...(mod ? ["Mod"] : []), ...(e.altKey ? ["Alt"] : []), ...(e.shiftKey ? ["Shift"] : []), k].join("+");
  return BINDING.test(keys) ? keys : null;
}

/** The shortcut a key press means, if any. */
export function shortcutFor(e: Parameters<typeof matches>[0], mac: boolean): ShortcutId | undefined {
  return SHORTCUTS.find((s) => matches(e, keysOf(s.id), mac) || ("alt" in s && !overrides[s.id] && matches(e, s.alt, mac)))?.id;
}

/** True when the key goes to a text field or the editor, where a bare key like ? must type itself. */
export const isTyping = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
