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
 * Covers (WS-15): pages.cover_url (and teamspaces.cover_url) is an uploaded image ("/api/files/<uuid>",
 * links are fetched into uploads too) or a built-in ("gallery:<id>"): a colour, gradient, pattern or texture
 * drawn in CSS. cover_position is the image's vertical focus, 0 (top) to 100 (bottom). Covers are content,
 * so colour is allowed here (DESIGN.md, PBS-only exceptions). Ids are stored: never rename or remove one.
 */
export type CoverGroup = "colour" | "pattern" | "texture";
export type GalleryCover = { id: string; label: string; css: string; group: CoverGroup };

const solid = (id: string, label: string, hex: string): GalleryCover => ({ id, label, css: hex, group: "colour" });
const grad = (id: string, label: string, css: string): GalleryCover => ({ id, label, css, group: "colour" });
/** An SVG drawn in code as a data URL; no external images. */
const svg = (body: string, size: number) => `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' width='${size}' height='${size}'>${body}</svg>`)}")`;
const NOISE = "<filter id='n'><feTurbulence type='fractalNoise' baseFrequency='.85' numOctaves='3' stitchTiles='stitch'/><feColorMatrix values='0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 0 0 0 .18 0'/></filter><rect width='100%' height='100%' filter='url(#n)'/>";

const PATTERNS: Omit<GalleryCover, "group">[] = [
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

export const COVER_GALLERY: GalleryCover[] = [
  solid("c-red", "Red", "#c4554d"),
  solid("c-orange", "Orange", "#d9824a"),
  solid("c-amber", "Amber", "#d8a93b"),
  solid("c-olive", "Olive", "#7d8a4a"),
  solid("c-green", "Green", "#4f8a64"),
  solid("c-teal", "Teal", "#3f8584"),
  solid("c-blue", "Blue", "#4a74b0"),
  solid("c-indigo", "Indigo", "#5b5ea6"),
  solid("c-purple", "Purple", "#8460a8"),
  solid("c-pink", "Pink", "#c06a92"),
  solid("c-brown", "Brown", "#8a6a50"),
  solid("c-slate", "Slate", "#5d6670"),
  grad("g-sunrise", "Sunrise", "linear-gradient(120deg, #f6d365, #fda085)"),
  grad("g-peach", "Peach", "linear-gradient(135deg, #ffecd2, #fcb69f)"),
  grad("g-rose", "Rose", "linear-gradient(135deg, #f093fb, #f5576c)"),
  grad("g-dusk", "Dusk", "linear-gradient(135deg, #2c3e50, #fd746c)"),
  grad("g-ocean", "Ocean", "linear-gradient(135deg, #2e3192, #1bffff)"),
  grad("g-sky", "Sky", "linear-gradient(180deg, #a1c4fd, #c2e9fb)"),
  grad("g-mint", "Mint", "linear-gradient(135deg, #d4fc79, #96e6a1)"),
  grad("g-forest", "Forest", "linear-gradient(135deg, #134e5e, #71b280)"),
  grad("g-lavender", "Lavender", "linear-gradient(135deg, #a18cd1, #fbc2eb)"),
  grad("g-night", "Night", "linear-gradient(135deg, #0f2027, #203a43, #2c5364)"),
  grad("g-ember", "Ember", "linear-gradient(135deg, #3a1c71, #d76d77, #ffaf7b)"),
  grad("g-aurora", "Aurora", "radial-gradient(circle at 20% 30%, #43cea2, transparent 55%), radial-gradient(circle at 80% 70%, #185a9d, transparent 55%), #0c1f2b"),
  ...PATTERNS.map((p) => ({ ...p, group: "pattern" as const })),
  { id: "t-grain", label: "Grain", group: "texture", css: `${svg(NOISE, 160)} 0 0 / 160px 160px, linear-gradient(135deg, #3b3b3b, #121212)` },
  { id: "t-sand", label: "Sand", group: "texture", css: `${svg(NOISE, 160)} 0 0 / 160px 160px, #b59b7a` },
  { id: "t-waves", label: "Waves", group: "texture", css: `${svg("<path d='M0 20q10-10 20 0t20 0M0 40q10-10 20 0t20 0' fill='none' stroke='#ffffff' stroke-opacity='.14' stroke-width='1.5'/>", 40)} 0 0 / 40px 40px, #2d4a63` },
  { id: "t-topo", label: "Contours", group: "texture", css: `${svg("<g fill='none' stroke='#ffffff' stroke-opacity='.12'><circle cx='60' cy='60' r='12'/><circle cx='60' cy='60' r='26'/><circle cx='60' cy='60' r='40'/><circle cx='60' cy='60' r='54'/><circle cx='0' cy='0' r='20'/><circle cx='120' cy='120' r='20'/></g>", 120)} 0 0 / 120px 120px, #3e5641` },
  { id: "t-triangles", label: "Triangles", group: "texture", css: `${svg("<path d='M0 48L24 0l24 48z' fill='#ffffff' fill-opacity='.06'/><path d='M24 0h24L36 24z' fill='#000000' fill-opacity='.12'/>", 48)} 0 0 / 48px 48px, #6a4a6e` },
  { id: "t-paper", label: "Paper", group: "texture", css: `${svg(NOISE, 200)} 0 0 / 200px 200px, linear-gradient(180deg, #ece6da, #d8cfbf)` },
];
export const COVER_GROUPS: { group: CoverGroup; label: string }[] = [
  { group: "colour", label: "Colour and gradient" },
  { group: "pattern", label: "Patterns" },
  { group: "texture", label: "Textures" },
];
export const galleryCover = (v: string | null | undefined) => (v?.startsWith("gallery:") ? COVER_GALLERY.find((c) => c.id === v.slice(8)) : undefined);
export const isCoverValue = (v: string) => isFileUrl(v) || Boolean(galleryCover(v));
