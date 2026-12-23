/*
 * Settings: fonts for the whole app or section by section (VS Code style), the appearance tokens
 * (theme, density, dividers, accent, icons, motion: DESIGN.md "Configurable appearance"), page defaults,
 * table formats, notifications and the workspace-only keys. Flat keys, like settings.json; only changed
 * keys are kept.
 *
 * Layers (docs/workspace-plan.md §4.6), last wins: built-in (DEFAULTS) < workspace (workspaces.settings,
 * src/lib/workspace-settings.ts) < person (users.settings) < page (page_options) < view (database_views.spec).
 * resolveSettings merges the first three; pages and views resolve their own on top.
 *
 * Applied as CSS custom properties on :root (toCssVars) and data attributes on <html> (toDataAttrs).
 * Pure: no React, no server code, so the settings page, the layouts and the tests share it.
 */
import { z } from "zod";
import { fontLabel, HANDWRITTEN, MORE_FONTS } from "./page-fonts";
import { FONT_STYLES, PAGE_OPTION_DEFAULTS } from "./page-options";
import { SIDEBAR_DEFAULT, SIDEBAR_MAX, SIDEBAR_MIN } from "./sidebar";

type Family = { label: string; stack: string };

/** Preset families. The app chrome uses the system stack (San Francisco on Apple devices). Inter and Switzer stay bundled (src/app/fonts.ts) as choices. */
const PRESETS = {
  system: { label: "System (San Francisco)", stack: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, system-ui, "Noto Sans Devanagari", "Kohinoor Devanagari", "Nirmala UI", sans-serif' },
  inter: { label: "Inter", stack: 'var(--font-inter), "Inter Variable", Inter, system-ui, -apple-system, "Noto Sans Devanagari", "Kohinoor Devanagari", "Nirmala UI", sans-serif' },
  switzer: { label: "Switzer", stack: 'var(--font-reckon-sans), ui-sans-serif, system-ui, "Noto Sans Devanagari", "Kohinoor Devanagari", "Nirmala UI", sans-serif' },
  serif: { label: "Serif", stack: 'Georgia, ui-serif, "Times New Roman", serif' },
  mono: { label: "Mono", stack: 'ui-monospace, "SF Mono", Menlo, monospace' },
} as const;
/** Every family id: the presets first, then each page font (./page-fonts) the presets don't already have. */
export const FAMILIES: typeof PRESETS & Record<string, Family> = {
  ...PRESETS,
  ...(Object.fromEntries(MORE_FONTS.filter((f) => !(f.id in PRESETS)).map((f) => [f.id, { label: f.label, stack: f.stack }])) as Record<string, Family>),
};
export const isFamilyId = (v: string) => Object.hasOwn(FAMILIES, v);

export const SIZE_MIN = 12;
export const SIZE_MAX = 20;
export const LH_MIN = 1;
export const LH_MAX = 2.4;
export const HISTORY_MAX = 3650;

const STYLES = FONT_STYLES.map((f) => [f, fontLabel(f)] as const);

/**
 * Every setting with a fixed list of values, as [value, label]. The first value is the built-in default
 * (DESIGN.md, 15 Dec 2026). ui.* tokens are applied by globals.css (see toDataAttrs and toCssVars).
 */
export const CHOICES = {
  "ui.theme": [["system", "System"], ["light", "Light"], ["dark", "Dark"], ["black", "Black (OLED)"]],
  "ui.density": [["default", "Default"], ["compact", "Compact"], ["comfortable", "Comfortable"]],
  "ui.dividers": [["hairline", "Hairline"], ["faint", "Faint"], ["strong", "Strong"], ["none", "None"]],
  "ui.hairline": [["default", "1 px"], ["fine", "Fine (0.5 px on sharp screens)"]],
  "ui.contrast": [["normal", "Normal"], ["high", "High"]],
  "ui.accent": [["blue", "Blue"], ["indigo", "Indigo"], ["purple", "Violet"], ["pink", "Rose"], ["teal", "Teal"], ["green", "Green"], ["amber", "Amber"], ["mono", "Graphite"]],
  "ui.iconStroke": [["1.6", "Regular (1.6)"], ["1.4", "Light (1.4)"], ["2", "Bold (2)"]],
  "ui.iconSize": [["default", "Default"], ["small", "Small"], ["large", "Large"]],
  "ui.motion": [["full", "Full"], ["reduced", "Reduced (fades only)"], ["off", "Off"]],
  "pages.fontStyle": STYLES,
  "meetings.notesFont": [[HANDWRITTEN.id, "Handwritten"], ...STYLES],
  "meetings.exportTranscript": [["ask", "Ask the first time"], ["off", "Never"], ["on", "Always"]],
  "pages.width": [["default", "Default (720 px)"], ["wide", "Wide (960 px)"], ["full", "Full width"]],
  "tables.dateFormat": [["dmy", "14/12/2026"], ["mdy", "12/14/2026"], ["ymd", "2026-12-14"], ["long", "14 Dec 2026"]],
  "tables.timeFormat": [["24h", "24-hour"], ["12h", "12-hour"]],
  "tables.weekStart": [["monday", "Monday"], ["sunday", "Sunday"]],
  "tables.peek": [["side", "Side peek"], ["center", "Centre peek"], ["full", "Full page"]],
  "tables.currency": [["INR", "₹ Indian rupee"], ["USD", "$ US dollar"], ["EUR", "€ Euro"], ["GBP", "£ Pound"], ["AED", "AED Dirham"], ["SGD", "S$ Singapore dollar"]],
  "tables.numberLocale": [["en-IN", "1,00,000.00 (Indian)"], ["en-US", "100,000.00"], ["de-DE", "100.000,00"]],
  "notifications.defaultAccess": [["view", "Can view"], ["comment", "Can comment"], ["edit", "Can edit"], ["link", "Just a link"]],
} as const satisfies Record<string, readonly (readonly [string, string])[]>;
type ChoiceKey = keyof typeof CHOICES;
type ChoiceValue<K extends ChoiceKey> = (typeof CHOICES)[K][number][0];
const firstOf = <K extends ChoiceKey>(k: K) => CHOICES[k][0][0] as ChoiceValue<K>;

export const DEFAULTS = {
  "global.fontFamily": "system",
  "global.fontSize": 14,
  "editor.lineHeight": 1.625,
  "ui.theme": firstOf("ui.theme"),
  "ui.density": firstOf("ui.density"),
  "ui.dividers": firstOf("ui.dividers"),
  "ui.hairline": firstOf("ui.hairline"),
  "ui.contrast": firstOf("ui.contrast"),
  "ui.accent": firstOf("ui.accent"),
  "ui.iconStroke": firstOf("ui.iconStroke"),
  "ui.iconSize": firstOf("ui.iconSize"),
  "ui.motion": firstOf("ui.motion"),
  "ui.sidebarWidth": SIDEBAR_DEFAULT,
  // Page defaults (Settings ▸ Pages); each page can override them from its "⋯" menu (src/lib/page-options.ts).
  "pages.fontStyle": PAGE_OPTION_DEFAULTS.font,
  "pages.smallText": PAGE_OPTION_DEFAULTS.smallText,
  "pages.width": PAGE_OPTION_DEFAULTS.width,
  "pages.showBacklinks": PAGE_OPTION_DEFAULTS.showBacklinks,
  "pages.showComments": PAGE_OPTION_DEFAULTS.showComments,
  "tables.dateFormat": firstOf("tables.dateFormat"),
  "tables.timeFormat": firstOf("tables.timeFormat"),
  "tables.weekStart": firstOf("tables.weekStart"),
  "tables.peek": firstOf("tables.peek"),
  "tables.currency": firstOf("tables.currency"),
  "tables.numberLocale": firstOf("tables.numberLocale"),
  // Send / Show to someone (src/lib/send.ts).
  "notifications.emailSentToYou": true,
  "notifications.toasts": true,
  "meetings.askToRecord": false,
  /** The face of the person's meeting notes ("default" = the app's font; page-fonts.ts notesFaces). */
  "meetings.notesFont": firstOf("meetings.notesFont"),
  /** Whether exported notes end with the transcript. "ask" until the first export asks. */
  "meetings.exportTranscript": firstOf("meetings.exportTranscript"),
  /** The person's own video platform for new meetings ("" = follow the organisation's default; "none" = no link). */
  "meetings.platform": "",
  "notifications.defaultAccess": firstOf("notifications.defaultAccess"),
  // Workspace only (Settings ▸ Workspace).
  "workspace.timezone": "Asia/Kolkata",
  "workspace.historyDays": 0,
  "workspace.embedHosts": "",
} as const;

/** A custom family stack may hold letters, digits, spaces, hyphens, commas and quotes, nothing else. */
const CUSTOM_RE = /^[A-Za-z0-9 ,'"-]+$/;
/** Host names separated by commas or spaces, e.g. "figma.com, loom.com". */
const HOSTS_RE = /^[a-z0-9.-]+(?:[\s,]+[a-z0-9.-]+)*$/i;

/** Strip anything outside the allowed set; drop quotes if they don't pair up. Empty means "not usable". */
export function sanitizeFamily(v: string): string {
  let s = v.replace(/[^A-Za-z0-9 ,'"-]/g, "").replace(/\s+/g, " ").trim().slice(0, 200);
  if ((s.match(/"/g)?.length ?? 0) % 2 || (s.match(/'/g)?.length ?? 0) % 2) s = s.replace(/["']/g, "");
  return s.replace(/^[\s,]+|[\s,]+$/g, "");
}

/** The CSS stack for a stored family value: a preset id, or a sanitised custom stack. */
export function familyStack(v: string): string | null {
  if (isFamilyId(v)) return FAMILIES[v].stack;
  return sanitizeFamily(v) || null;
}

/** True for a usable IANA zone name ("Asia/Kolkata"); the one check for the workspace zone, the person's zone and the Calendar. */
export const isTimeZone = (v: unknown): v is string => {
  if (typeof v !== "string" || !v.trim()) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: v.trim() });
    return true;
  } catch {
    return false;
  }
};

const family = z
  .string()
  .trim()
  .min(1, "Font family can't be empty.")
  .max(200)
  .refine((v) => isFamilyId(v) || CUSTOM_RE.test(v), "Use system, inter, switzer, serif, mono, a font id such as lora, or a font-family list of letters, digits, spaces, hyphens, commas and quotes.");
const size = z.number().int("Font size must be a whole number.").min(SIZE_MIN, `Font size must be ${SIZE_MIN} to ${SIZE_MAX}.`).max(SIZE_MAX, `Font size must be ${SIZE_MIN} to ${SIZE_MAX}.`);
const lineHeight = z.number().min(LH_MIN, `Line height must be ${LH_MIN} to ${LH_MAX}.`).max(LH_MAX, `Line height must be ${LH_MIN} to ${LH_MAX}.`);
const bool = z.boolean("Use true or false.").optional();
const choice = <K extends ChoiceKey>(k: K) => {
  const values = CHOICES[k].map(([v]) => v);
  return z.enum(values as [ChoiceValue<K>, ...ChoiceValue<K>[]], `Use ${values.slice(0, -1).join(", ")} or ${values.at(-1)}.`).optional();
};
const intRange = (lo: number, hi: number, what: string) => z.number().int(`${what} must be a whole number.`).min(lo, `${what} must be ${lo} to ${hi}.`).max(hi, `${what} must be ${lo} to ${hi}.`).optional();

/** Every key, strict: unknown keys and bad values are errors. Person and workspace schemas are cut from it. */
export const allSettingsSchema = z
  .object({
    "global.fontFamily": family.optional(),
    "global.fontSize": size.optional(),
    "sidebar.fontFamily": family.optional(),
    "sidebar.fontSize": size.optional(),
    "editor.fontFamily": family.optional(),
    "editor.fontSize": size.optional(),
    "editor.lineHeight": lineHeight.optional(),
    "tables.fontFamily": family.optional(),
    "tables.fontSize": size.optional(),
    "headings.fontFamily": family.optional(),
    "headings.fontSize": size.optional(),
    "code.fontFamily": family.optional(),
    "code.fontSize": size.optional(),
    "ui.fontFamily": family.optional(),
    "ui.fontSize": size.optional(),
    "ui.theme": choice("ui.theme"),
    "ui.density": choice("ui.density"),
    "ui.dividers": choice("ui.dividers"),
    "ui.hairline": choice("ui.hairline"),
    "ui.contrast": choice("ui.contrast"),
    "ui.accent": choice("ui.accent"),
    "ui.iconStroke": choice("ui.iconStroke"),
    "ui.iconSize": choice("ui.iconSize"),
    "ui.motion": choice("ui.motion"),
    "ui.sidebarWidth": intRange(SIDEBAR_MIN, SIDEBAR_MAX, "Sidebar width"),
    "pages.fontStyle": choice("pages.fontStyle"),
    "pages.smallText": bool,
    "pages.width": choice("pages.width"),
    "pages.showBacklinks": bool,
    "pages.showComments": bool,
    "tables.dateFormat": choice("tables.dateFormat"),
    "tables.timeFormat": choice("tables.timeFormat"),
    "tables.weekStart": choice("tables.weekStart"),
    "tables.peek": choice("tables.peek"),
    "tables.currency": choice("tables.currency"),
    "tables.numberLocale": choice("tables.numberLocale"),
    "notifications.emailSentToYou": bool,
    "notifications.toasts": bool,
    "meetings.askToRecord": bool,
    "meetings.notesFont": choice("meetings.notesFont"),
    "meetings.exportTranscript": choice("meetings.exportTranscript"),
    "meetings.platform": z.string().max(20).optional(),
    "notifications.defaultAccess": choice("notifications.defaultAccess"),
    "general.timezone": z.string().trim().min(1).max(64).refine(isTimeZone, "Use a time zone like Asia/Kolkata.").optional(),
    "workspace.timezone": z.string().trim().min(1).max(64).refine(isTimeZone, "Use a time zone like Asia/Kolkata.").optional(),
    "workspace.historyDays": intRange(0, HISTORY_MAX, "History days"),
    "workspace.embedHosts": z.string().trim().max(2000).regex(HOSTS_RE, "Use host names separated by commas, like figma.com, loom.com.").or(z.literal("")).optional(),
  })
  .strict();
export type Settings = z.infer<typeof allSettingsSchema>;
export type SettingKey = keyof Settings;

/** A person's settings (users.settings): everything but the workspace-only keys. */
export const settingsSchema = allSettingsSchema.omit({ "workspace.timezone": true, "workspace.historyDays": true, "workspace.embedHosts": true }).strict();

export const SECTIONS = ["sidebar", "editor", "tables", "headings", "code", "ui"] as const;
export type Section = (typeof SECTIONS)[number];

export type SettingDef = {
  key: SettingKey;
  title: string;
  description: string;
  kind: "family" | "size" | "lineHeight" | "choice" | "toggle" | "number" | "text";
  section: "global" | Section | "theme" | "pages" | "formats" | "notifications" | "meetings" | "workspace";
  /** For "choice": value and label of each option. */
  choices?: readonly (readonly [string, string])[];
  /** For "number": the range and its unit. */
  min?: number;
  max?: number;
  unit?: string;
};

const SECTION_LABEL: Record<Section, [string, string]> = {
  sidebar: ["Sidebar", "the sidebar: apps, page tree and people"],
  editor: ["Editor", "the page body"],
  tables: ["Tables", "database tables and tables inside pages"],
  headings: ["Headings", "page titles and H1 to H3"],
  code: ["Code", "code blocks and inline code"],
  ui: ["UI", "menus, dialogs and buttons"],
};

const pick = <K extends ChoiceKey>(key: K, title: string, description: string, section: SettingDef["section"]): SettingDef => ({ key, title, description, kind: "choice", section, choices: CHOICES[key] });

/** Every setting, in display order. */
export const SETTINGS: SettingDef[] = [
  { key: "global.fontFamily", title: "Font family", description: "The typeface for the whole app.", kind: "family", section: "global" },
  { key: "global.fontSize", title: "Font size", description: `Base text size in px (${SIZE_MIN} to ${SIZE_MAX}); everything scales from it.`, kind: "size", section: "global" },
  ...SECTIONS.flatMap((s): SettingDef[] => {
    const [label, what] = SECTION_LABEL[s];
    const defs: SettingDef[] = [
      { key: `${s}.fontFamily` as SettingKey, title: `${label}: Font family`, description: `Typeface for ${what}.`, kind: "family", section: s },
      { key: `${s}.fontSize` as SettingKey, title: `${label}: Font size`, description: `Base size in px for ${what}.`, kind: "size", section: s },
    ];
    if (s === "editor") defs.push({ key: "editor.lineHeight", title: "Editor: Line height", description: "Line spacing of the page body, as a multiple of the font size.", kind: "lineHeight", section: s });
    return defs;
  }),
  pick("ui.theme", "Theme", "System follows your device's light or dark setting. Black is the dark theme on a true-black canvas.", "theme"),
  pick("ui.density", "Density", "Row heights and spacing in the sidebar, menus, tables and pages. A table view's row height wins for that view.", "theme"),
  pick("ui.dividers", "Dividers", "How strong the lines between rows are. None separates rows with space.", "theme"),
  pick("ui.hairline", "Line width", "Fine draws half-pixel lines on high-resolution screens.", "theme"),
  pick("ui.contrast", "Contrast", "High raises secondary text and lines one step.", "theme"),
  pick("ui.accent", "Accent", "Colour of primary buttons, the focus ring, selection, checkboxes, links and progress.", "theme"),
  pick("ui.iconStroke", "Icon stroke", "Line weight of the icons.", "theme"),
  pick("ui.iconSize", "Icon size", "Size of the icons in rows and menus.", "theme"),
  pick("ui.motion", "Motion", "Animations. Reduced keeps fades only; Off removes them. Your device's reduce-motion setting is always respected.", "theme"),
  { key: "ui.sidebarWidth", title: "Sidebar width", description: "Starting width of the sidebar. Dragging its edge keeps your own width on this device.", kind: "number", section: "theme", min: SIDEBAR_MIN, max: SIDEBAR_MAX, unit: "px" },
  pick("pages.fontStyle", "Pages: Font style", "Typeface of new and existing pages that haven't picked their own in the page's ⋯ menu.", "pages"),
  { key: "pages.smallText", title: "Pages: Small text", description: "Smaller body text on pages, unless a page turns it off.", kind: "toggle", section: "pages" },
  pick("pages.width", "Pages: Width", "The reading column of pages that haven't picked their own width in the page's ⋯ menu.", "pages"),
  { key: "pages.showBacklinks", title: "Pages: Backlinks", description: "Show the pages that link to a page under its title.", kind: "toggle", section: "pages" },
  { key: "pages.showComments", title: "Pages: Page comments", description: "Show the comments at the top of a page.", kind: "toggle", section: "pages" },
  pick("tables.dateFormat", "Tables: Date format", "How dates show in table cells and the calendar.", "formats"),
  pick("tables.timeFormat", "Tables: Time format", "How times show in table cells.", "formats"),
  pick("tables.weekStart", "Tables: Week starts on", "First day of the week in calendars and date pickers.", "formats"),
  pick("tables.peek", "Tables: Open rows in", "Where a row opens when you click it, unless the view picks its own.", "formats"),
  pick("tables.currency", "Tables: Currency", "Currency of new number properties.", "formats"),
  pick("tables.numberLocale", "Tables: Number format", "Digit grouping and decimal sign of new number properties.", "formats"),
  { key: "notifications.emailSentToYou", title: "Notifications: Email me when something is sent to me", description: "When someone sends you a page, block, row or comment, also email it to you (if email is set up). It always lands in your Inbox.", kind: "toggle", section: "notifications" },
  { key: "notifications.toasts", title: "Notifications: Pop-up alerts", description: "Show a pop-up in the app when someone sends you something or wants to show you a page right now.", kind: "toggle", section: "notifications" },
  { key: "meetings.askToRecord", title: "Meetings: Ask me to record planned meetings", description: "When a meeting you planned is about to start, show a pop-up with Start recording. It never records by itself: you still confirm the notice first.", kind: "toggle", section: "notifications" },
  pick("meetings.notesFont", "Meetings: Notes font", "Typeface of the notes of your meetings and of the notes you email. Handwritten uses a different hand for headings, subheadings and text; Default is the app's font.", "meetings"),
  pick("meetings.exportTranscript", "Meetings: Export the transcript with the notes", "Adds the transcript to the PDF, Markdown and Word files you export.", "meetings"),
  pick("notifications.defaultAccess", "Notifications: Default access when I send", "What people can do with what you send, preselected in the Send dialog.", "notifications"),
  { key: "general.timezone", title: "Time zone", description: "The zone your Calendar and meeting times show in. Leave it empty to follow the workspace's. An IANA name, like Europe/London.", kind: "text", section: "formats" },
  { key: "workspace.timezone", title: "Time zone", description: "The workspace's time zone for dates without a time and for scheduled work. An IANA name, like Asia/Kolkata.", kind: "text", section: "workspace" },
  { key: "workspace.historyDays", title: "Page history", description: `Days of page history to keep, 0 to ${HISTORY_MAX}. 0 keeps all of it.`, kind: "number", section: "workspace", min: 0, max: HISTORY_MAX, unit: "days" },
  { key: "workspace.embedHosts", title: "Allowed embed sites", description: "Extra sites that embed blocks may show, as host names separated by commas.", kind: "text", section: "workspace" },
];

/** What a person can set (users.settings): everything but the workspace-only keys. */
export const PERSON_DEFS = SETTINGS.filter((d) => d.section !== "workspace");
/**
 * What a workspace can default (workspaces.settings): the ui.*, pages.* and tables.* defaults, not fonts or
 * notifications, plus the workspace-only keys. The "meetings" ones are drawn on Settings ▸ Meetings.
 */
export const WORKSPACE_DEFS = SETTINGS.filter((d) => d.section !== "notifications" && d.section !== "meetings" && d.key !== "general.timezone" && d.kind !== "family" && d.kind !== "size" && d.kind !== "lineHeight");

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const OLD_THEMES = { graphite: "dark", paper: "light" } as const;

/** Lenient read of stored keys for the given defs: clamps numbers, sanitises families, drops the rest. No normalising. */
function readKeys(raw: unknown, defs: SettingDef[]): Settings {
  const out: Record<string, string | number | boolean> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  const r = raw as Record<string, unknown>;
  for (const def of defs) {
    // Old key: "pages.fullWidth" (true/false) is now "pages.width".
    let v = def.key === "pages.width" && r[def.key] === undefined && typeof r["pages.fullWidth"] === "boolean" ? (r["pages.fullWidth"] ? "full" : "default") : r[def.key];
    // Themes before 15 Dec 2026: graphite is now dark, paper is now light.
    if (def.key === "ui.theme" && typeof v === "string" && v in OLD_THEMES) v = OLD_THEMES[v as keyof typeof OLD_THEMES];
    if (def.kind === "family" && typeof v === "string") {
      const s = isFamilyId(v.trim()) ? v.trim() : sanitizeFamily(v);
      if (s) out[def.key] = s;
    } else if (def.kind === "size" && typeof v === "number" && Number.isFinite(v)) out[def.key] = clamp(Math.round(v), SIZE_MIN, SIZE_MAX);
    else if (def.kind === "lineHeight" && typeof v === "number" && Number.isFinite(v)) out[def.key] = clamp(Math.round(v * 100) / 100, LH_MIN, LH_MAX);
    else if (def.kind === "number" && typeof v === "number" && Number.isFinite(v)) out[def.key] = clamp(Math.round(v), def.min ?? 0, def.max ?? Number.MAX_SAFE_INTEGER);
    else if (def.kind === "toggle" && typeof v === "boolean") out[def.key] = v;
    else if (def.kind === "choice" && typeof v === "string" && def.choices?.some(([c]) => c === v)) out[def.key] = v;
    else if (def.kind === "text" && typeof v === "string") {
      const p = allSettingsSchema.shape[def.key].safeParse(v);
      if (p.success && p.data !== undefined) out[def.key] = p.data as string;
    }
  }
  return out as Settings;
}

/**
 * Lenient read of a person's stored settings: keeps known keys, clamps numbers, sanitises families,
 * drops the rest and the values equal to `base` (what they'd inherit; built-in by default).
 * Use for DB values; use settingsSchema for user input.
 */
export function readSettings(raw: unknown, base: Settings = DEFAULTS): Settings {
  return normalize(readKeys(raw, PERSON_DEFS), base);
}

/** The same for a workspace's defaults (workspaces.settings, whose other keys such as "email" are ignored). */
export function readWorkspaceSettings(raw: unknown): Settings {
  return normalize(readKeys(raw, WORKSPACE_DEFS));
}

/**
 * Drop unset keys and keys equal to `base`, so "Modified" means "differs from what you'd get anyway".
 * A person normalises against built-in + workspace (resolveSettings(DEFAULTS, workspace, null)), so they
 * can still pick the built-in value over a workspace default.
 */
export function normalize(s: Settings, base: Settings = DEFAULTS): Settings {
  const out: Settings = {};
  for (const [k, v] of Object.entries(s) as [SettingKey, string | number | boolean | undefined][]) {
    if (v === undefined || (v === "" && k !== "workspace.embedHosts") || (base as Record<string, unknown>)[k] === v) continue;
    (out as Record<string, unknown>)[k] = v;
  }
  return out;
}

/** The settings in effect: built-in, then the workspace's defaults, then the person's own. Every key is set. */
export function resolveSettings(builtin: Settings, workspace: unknown, user: unknown): Settings {
  return { ...builtin, ...readKeys(workspace, WORKSPACE_DEFS), ...readKeys(user, PERSON_DEFS) };
}

/**
 * Settings → CSS custom properties. Global values are always set; a section's only when overridden,
 * so the CSS falls back to the global one (var(--font-sidebar, var(--font-global))). Pass resolved
 * settings (resolveSettings) so workspace defaults apply.
 */
export function toCssVars(input: Settings): Record<string, string> {
  const s = readSettings(input);
  const vars: Record<string, string> = {
    "--font-global": familyStack(s["global.fontFamily"] ?? DEFAULTS["global.fontFamily"]) ?? FAMILIES.system.stack,
    "--fs-global": `${s["global.fontSize"] ?? DEFAULTS["global.fontSize"]}px`,
  };
  for (const sec of SECTIONS) {
    const fam = s[`${sec}.fontFamily`];
    const fs = s[`${sec}.fontSize`];
    const stack = fam ? familyStack(fam) : null;
    if (stack) vars[`--font-${sec}`] = stack;
    if (fs) vars[`--fs-${sec}`] = `${fs}px`;
  }
  if (s["editor.lineHeight"]) vars["--lh-editor"] = String(s["editor.lineHeight"]);
  if (s["ui.iconStroke"]) vars["--icon-stroke"] = s["ui.iconStroke"];
  // A width dragged in the sidebar (localStorage, inline on <html>) still wins over this.
  if (s["ui.sidebarWidth"]) vars["--sidebar-w"] = `${s["ui.sidebarWidth"]}px`;
  return vars;
}

/** Every variable toCssVars can set that a live preview may set and clear. --sidebar-w is left out: an inline value would beat a dragged width. */
export const ALL_VARS = ["--font-global", "--fs-global", ...SECTIONS.flatMap((s) => [`--font-${s}`, `--fs-${s}`]), "--lh-editor", "--icon-stroke"];

/** The ui.* tokens applied as data attributes on <html>; globals.css styles [data-theme="dark"] and so on. */
export const DATA_ATTRS = {
  "ui.theme": "data-theme",
  "ui.density": "data-density",
  "ui.dividers": "data-dividers",
  "ui.hairline": "data-hairline",
  "ui.contrast": "data-contrast",
  "ui.accent": "data-accent",
  "ui.iconSize": "data-icon-size",
  "ui.motion": "data-motion",
} as const satisfies Partial<Record<SettingKey, string>>;

/** Settings → data attributes for <html>, every one set (defaults included). Values are enum-checked, so safe to print. */
export function toDataAttrs(input: unknown): Record<(typeof DATA_ATTRS)[keyof typeof DATA_ATTRS], string> {
  const s: Settings = { ...DEFAULTS, ...readKeys(input, PERSON_DEFS) };
  return Object.fromEntries(Object.entries(DATA_ATTRS).map(([k, attr]) => [attr, String(s[k as SettingKey])])) as Record<(typeof DATA_ATTRS)[keyof typeof DATA_ATTRS], string>;
}

/** A :root rule for a server-rendered <style>. Values are sanitised above, one declaration per line. */
export const toCssText = (vars: Record<string, string>) => `:root{\n${Object.entries(vars).map(([k, v]) => `${k}: ${v};`).join("\n")}\n}`;

/** Parse the JSON editor's text. Errors are plain lines, one per problem. `base` as in normalize. */
export function parseSettingsJson(text: string, schema: z.ZodType<Settings> = settingsSchema, base: Settings = DEFAULTS): { ok: true; settings: Settings } | { ok: false; errors: string[] } {
  let raw: unknown;
  try {
    raw = text.trim() ? JSON.parse(text) : {};
  } catch (e) {
    return { ok: false, errors: [`Not valid JSON: ${(e as Error).message}`] };
  }
  const r = schema.safeParse(raw);
  if (!r.success) return { ok: false, errors: r.error.issues.map((i) => (i.path.length ? `"${i.path.join(".")}": ${i.message}` : i.message)) };
  return { ok: true, settings: normalize(r.data, base) };
}
