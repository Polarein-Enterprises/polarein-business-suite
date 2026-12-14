/*
 * Per-page options, Notion's page "⋯" menu: font style, small text, full width, lock, and what the page
 * shows (backlinks, page comments, inline comments, the property bar). Stored sparse in pages.page_options;
 * a key that isn't set falls back to the person's default in Settings ("pages.*" in users.settings), then
 * to the built-in default. Pure: shared by the server, PageView, the settings page and the test.
 */
import { z } from "zod";
import { isFileUrl } from "./teamspace-icon";

export const FONT_STYLES = ["default", "serif", "mono"] as const;
export type FontStyle = (typeof FONT_STYLES)[number];

export const pageOptionsSchema = z
  .object({
    font: z.enum(FONT_STYLES).optional(),
    smallText: z.boolean().optional(),
    fullWidth: z.boolean().optional(),
    locked: z.boolean().optional(),
    showBacklinks: z.boolean().optional(),
    showComments: z.boolean().optional(),
    showInlineComments: z.boolean().optional(),
    showProperties: z.boolean().optional(),
  })
  .strict();
export type PageOptions = z.infer<typeof pageOptionsSchema>;
export type ResolvedPageOptions = Required<PageOptions>;
export type PageOptionKey = keyof PageOptions;

/** Built-in defaults, as in Notion: default font, normal text, normal width, unlocked, everything shown. */
export const PAGE_OPTION_DEFAULTS: ResolvedPageOptions = {
  font: "default",
  smallText: false,
  fullWidth: false,
  locked: false,
  showBacklinks: true,
  showComments: true,
  showInlineComments: true,
  showProperties: true,
};

/** The page options a person can default in Settings ▸ Pages, and the settings key for each. Lock and the rest are per page only. */
export const PAGE_SETTING_KEYS = {
  "pages.fontStyle": "font",
  "pages.smallText": "smallText",
  "pages.fullWidth": "fullWidth",
  "pages.showBacklinks": "showBacklinks",
  "pages.showComments": "showComments",
} as const satisfies Record<string, PageOptionKey>;
export type PageSettingKey = keyof typeof PAGE_SETTING_KEYS;

/** Lenient read of a stored page_options value: known keys with valid values only. */
export function readPageOptions(raw: unknown): PageOptions {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    const field = pageOptionsSchema.shape[k as PageOptionKey];
    if (field?.safeParse(v).success && v !== undefined) out[k] = v;
  }
  return out as PageOptions;
}

/** The person's page defaults from users.settings ("pages.fontStyle" and so on), as page options. */
export function pageDefaultsFromSettings(settings: unknown): PageOptions {
  if (!settings || typeof settings !== "object") return {};
  const s = settings as Record<string, unknown>;
  return readPageOptions(Object.fromEntries(Object.entries(PAGE_SETTING_KEYS).flatMap(([key, opt]) => (key in s ? [[opt, s[key]]] : []))));
}

/**
 * What the page uses: its own option when set, otherwise the person's default (pageDefaultsFromSettings),
 * otherwise the built-in one.
 */
export function resolvePageOptions(page: unknown, defaults: PageOptions): ResolvedPageOptions {
  return { ...PAGE_OPTION_DEFAULTS, ...readPageOptions(defaults), ...readPageOptions(page) };
}

/**
 * Applies a patch to stored options: a value sets the key, null clears it (back to the default).
 * Returns the sparse object to store.
 */
export function patchPageOptions(stored: unknown, patch: { [K in PageOptionKey]?: PageOptions[K] | null }): PageOptions {
  const next: Record<string, unknown> = { ...readPageOptions(stored) };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    if (v === null) delete next[k];
    else next[k] = v;
  }
  return readPageOptions(next);
}

/*
 * Covers (WS-15): pages.cover_url is an uploaded image ("/api/files/<uuid>") or a built-in monochrome
 * gradient or pattern ("gallery:<id>"). cover_position is the image's vertical focus, 0 (top) to 100 (bottom).
 */
export const COVER_GALLERY: { id: string; label: string; css: string }[] = [
  { id: "ink", label: "Ink", css: "linear-gradient(135deg, #050505, #3a3a3a)" },
  { id: "dusk", label: "Dusk", css: "linear-gradient(180deg, #262626, #000)" },
  { id: "glow", label: "Glow", css: "radial-gradient(circle at 30% 20%, #555, #0a0a0a 70%)" },
  { id: "band", label: "Band", css: "linear-gradient(90deg, #0d0d0d, #4d4d4d, #0d0d0d)" },
  { id: "cone", label: "Cone", css: "conic-gradient(from 210deg at 70% 40%, #000, #444, #000)" },
  { id: "paper", label: "Paper", css: "linear-gradient(160deg, #e8e8e8, #6b6b6b)" },
  { id: "dots", label: "Dots", css: "radial-gradient(#4a4a4a 1px, transparent 1.4px) 0 0 / 14px 14px, #0b0b0b" },
  { id: "grid", label: "Grid", css: "linear-gradient(#262626 1px, transparent 1px) 0 0 / 24px 24px, linear-gradient(90deg, #262626 1px, transparent 1px) 0 0 / 24px 24px, #050505" },
  { id: "stripes", label: "Stripes", css: "repeating-linear-gradient(45deg, #1f1f1f 0 2px, #070707 2px 12px)" },
  { id: "lines", label: "Lines", css: "repeating-linear-gradient(0deg, #242424 0 1px, #090909 1px 10px)" },
  { id: "checks", label: "Checks", css: "conic-gradient(#1c1c1c 25%, #0b0b0b 0 50%, #1c1c1c 0 75%, #0b0b0b 0) 0 0 / 32px 32px" },
  { id: "hatch", label: "Hatch", css: "repeating-linear-gradient(45deg, #222 0 1px, transparent 1px 10px), repeating-linear-gradient(-45deg, #222 0 1px, transparent 1px 10px), #080808" },
];
export const galleryCover = (v: string | null | undefined) => (v?.startsWith("gallery:") ? COVER_GALLERY.find((c) => c.id === v.slice(8)) : undefined);
export const isCoverValue = (v: string) => isFileUrl(v) || Boolean(galleryCover(v));
