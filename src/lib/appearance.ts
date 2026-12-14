/*
 * Appearance settings: font family and size for the whole app, or section by section (VS Code style).
 * Stored per person in users.settings as flat keys, like settings.json; only changed keys are kept.
 * Applied as CSS custom properties on :root (see toCssVars and the "Appearance" block in globals.css).
 * Pure: no React, no server code, so the settings page, the (app) layout and the test share it.
 */
import { z } from "zod";
import { FONT_STYLES, PAGE_OPTION_DEFAULTS } from "./page-options";

/** Preset families. No web fonts are downloaded: Switzer is bundled, the rest are system stacks. */
export const FAMILIES = {
  switzer: { label: "Switzer", stack: "var(--font-reckon-sans), ui-sans-serif, system-ui, sans-serif" },
  system: { label: "System sans", stack: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif' },
  inter: { label: "Inter (if installed)", stack: 'Inter, "Inter Variable", system-ui, -apple-system, sans-serif' },
  serif: { label: "Serif", stack: 'Georgia, ui-serif, "Times New Roman", serif' },
  mono: { label: "Mono", stack: 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace' },
} as const;
export type FamilyId = keyof typeof FAMILIES;
export const isFamilyId = (v: string): v is FamilyId => Object.hasOwn(FAMILIES, v);

export const SIZE_MIN = 12;
export const SIZE_MAX = 20;
export const LH_MIN = 1;
export const LH_MAX = 2.4;
export const DEFAULTS = {
  "global.fontFamily": "switzer",
  "global.fontSize": 14,
  "editor.lineHeight": 1.625,
  // Page defaults (Settings ▸ Pages); each page can override them from its "⋯" menu (src/lib/page-options.ts).
  "pages.fontStyle": PAGE_OPTION_DEFAULTS.font,
  "pages.smallText": PAGE_OPTION_DEFAULTS.smallText,
  "pages.fullWidth": PAGE_OPTION_DEFAULTS.fullWidth,
  "pages.showBacklinks": PAGE_OPTION_DEFAULTS.showBacklinks,
  "pages.showComments": PAGE_OPTION_DEFAULTS.showComments,
} as const;

/** A custom family stack may hold letters, digits, spaces, hyphens, commas and quotes, nothing else. */
const CUSTOM_RE = /^[A-Za-z0-9 ,'"-]+$/;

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

const family = z
  .string()
  .trim()
  .min(1, "Font family can't be empty.")
  .max(200)
  .refine((v) => isFamilyId(v) || CUSTOM_RE.test(v), "Use switzer, system, inter, serif, mono, or a font-family list of letters, digits, spaces, hyphens, commas and quotes.");
const size = z.number().int("Font size must be a whole number.").min(SIZE_MIN, `Font size must be ${SIZE_MIN} to ${SIZE_MAX}.`).max(SIZE_MAX, `Font size must be ${SIZE_MIN} to ${SIZE_MAX}.`);
const lineHeight = z.number().min(LH_MIN, `Line height must be ${LH_MIN} to ${LH_MAX}.`).max(LH_MAX, `Line height must be ${LH_MIN} to ${LH_MAX}.`);

/** Strict: unknown keys and bad values are errors (the JSON editor and the server action). */
export const settingsSchema = z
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
    "pages.fontStyle": z.enum(FONT_STYLES, "Use default, serif or mono.").optional(),
    "pages.smallText": z.boolean("Use true or false.").optional(),
    "pages.fullWidth": z.boolean("Use true or false.").optional(),
    "pages.showBacklinks": z.boolean("Use true or false.").optional(),
    "pages.showComments": z.boolean("Use true or false.").optional(),
  })
  .strict();
export type Settings = z.infer<typeof settingsSchema>;
export type SettingKey = keyof Settings;

export const SECTIONS = ["sidebar", "editor", "tables", "headings", "code", "ui"] as const;
export type Section = (typeof SECTIONS)[number];

export type SettingDef = {
  key: SettingKey;
  title: string;
  description: string;
  kind: "family" | "size" | "lineHeight" | "choice" | "toggle";
  section: "global" | Section | "pages";
  /** For "choice": value and label of each option. */
  choices?: readonly (readonly [string, string])[];
};

const SECTION_LABEL: Record<Section, [string, string]> = {
  sidebar: ["Sidebar", "the sidebar: apps, page tree and people"],
  editor: ["Editor", "the page body"],
  tables: ["Tables", "database tables and tables inside pages"],
  headings: ["Headings", "page titles and H1 to H3"],
  code: ["Code", "code blocks and inline code"],
  ui: ["UI", "menus, dialogs and buttons"],
};

/** Every setting, in display order: global first, then each section. */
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
  { key: "pages.fontStyle", title: "Pages: Font style", description: "Typeface of new and existing pages that haven't picked their own in the page's ⋯ menu.", kind: "choice", section: "pages", choices: [["default", "Default"], ["serif", "Serif"], ["mono", "Mono"]] },
  { key: "pages.smallText", title: "Pages: Small text", description: "Smaller body text on pages, unless a page turns it off.", kind: "toggle", section: "pages" },
  { key: "pages.fullWidth", title: "Pages: Full width", description: "Pages use the full width of the window instead of a reading column.", kind: "toggle", section: "pages" },
  { key: "pages.showBacklinks", title: "Pages: Backlinks", description: "Show the pages that link to a page under its title.", kind: "toggle", section: "pages" },
  { key: "pages.showComments", title: "Pages: Page comments", description: "Show the comments at the top of a page.", kind: "toggle", section: "pages" },
];

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/**
 * Lenient read of whatever is stored: keeps known keys, clamps numbers, sanitises families, drops the rest.
 * Use for DB values; use settingsSchema for user input.
 */
export function readSettings(raw: unknown): Settings {
  const out: Record<string, string | number | boolean> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const def of SETTINGS) {
    const v = (raw as Record<string, unknown>)[def.key];
    if (def.kind === "family" && typeof v === "string") {
      const s = isFamilyId(v.trim()) ? v.trim() : sanitizeFamily(v);
      if (s) out[def.key] = s;
    } else if (def.kind === "size" && typeof v === "number" && Number.isFinite(v)) out[def.key] = clamp(Math.round(v), SIZE_MIN, SIZE_MAX);
    else if (def.kind === "lineHeight" && typeof v === "number" && Number.isFinite(v)) out[def.key] = clamp(Math.round(v * 100) / 100, LH_MIN, LH_MAX);
    else if (def.kind === "toggle" && typeof v === "boolean") out[def.key] = v;
    else if (def.kind === "choice" && typeof v === "string" && def.choices?.some(([c]) => c === v)) out[def.key] = v;
  }
  return normalize(out as Settings);
}

/** Drop unset keys and keys equal to their default, so "Modified" means "differs from the default". */
export function normalize(s: Settings): Settings {
  const out: Settings = {};
  for (const [k, v] of Object.entries(s) as [SettingKey, string | number | boolean | undefined][]) {
    if (v === undefined || v === "" || (DEFAULTS as Record<string, unknown>)[k] === v) continue;
    (out as Record<string, unknown>)[k] = v;
  }
  return out;
}

/**
 * Settings → CSS custom properties. Global values are always set; a section's only when overridden,
 * so the CSS falls back to the global one (var(--font-sidebar, var(--font-global))).
 */
export function toCssVars(input: Settings): Record<string, string> {
  const s = readSettings(input);
  const vars: Record<string, string> = {
    "--font-global": familyStack(s["global.fontFamily"] ?? DEFAULTS["global.fontFamily"]) ?? FAMILIES.switzer.stack,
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
  return vars;
}

/** Every variable toCssVars can set, so a live preview can clear the ones a change unsets. */
export const ALL_VARS = ["--font-global", "--fs-global", ...SECTIONS.flatMap((s) => [`--font-${s}`, `--fs-${s}`]), "--lh-editor"];

/** A :root rule for a server-rendered <style>. Values are sanitised above, one declaration per line. */
export const toCssText = (vars: Record<string, string>) => `:root{\n${Object.entries(vars).map(([k, v]) => `${k}: ${v};`).join("\n")}\n}`;

/** Parse the JSON editor's text. Errors are plain lines, one per problem. */
export function parseSettingsJson(text: string): { ok: true; settings: Settings } | { ok: false; errors: string[] } {
  let raw: unknown;
  try {
    raw = text.trim() ? JSON.parse(text) : {};
  } catch (e) {
    return { ok: false, errors: [`Not valid JSON: ${(e as Error).message}`] };
  }
  const r = settingsSchema.safeParse(raw);
  if (!r.success) return { ok: false, errors: r.error.issues.map((i) => (i.path.length ? `"${i.path.join(".")}": ${i.message}` : i.message)) };
  return { ok: true, settings: normalize(r.data) };
}
