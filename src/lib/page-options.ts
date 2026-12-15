/*
 * Per-page options, Notion's page "⋯" menu: font style, small text, full width, lock, and what the page
 * shows (backlinks, page comments, inline comments, the property bar). Stored sparse in pages.page_options;
 * a key that isn't set falls back to the person's default in Settings ("pages.*" in users.settings), then
 * to the built-in default. Pure: shared by the server, PageView, the settings page and the test.
 */
import { z } from "zod";
import { snapMove, type Lines, type Rect, type Size } from "./board-snap";
import { isFileUrl } from "./teamspace-icon";

/*
 * Hero: the page icon and title (on a teamspace, its logo, name and meta line) dragged up onto the cover.
 * Stored as % of the cover so it scales with width: x is the block's left edge, centre or right edge (by
 * align), y its top. Null or missing: below the cover, as usual. Pages keep it in page_options.heroPos,
 * teamspaces in teamspaces.cover_title_pos.
 */
export const HERO_ALIGNS = ["left", "center", "right"] as const;
export const heroPosSchema = z
  .object({ x: z.number().min(0).max(100), y: z.number().min(0).max(100), align: z.enum(HERO_ALIGNS), shadow: z.boolean().optional() })
  .strict();
export type HeroPos = z.infer<typeof heroPosSchema>;
export type HeroAlign = HeroPos["align"];

export const FONT_STYLES = ["default", "serif", "mono"] as const;
export type FontStyle = (typeof FONT_STYLES)[number];
/** Page width: the 720 px reading column, wide (960 px) or the whole window. Replaces the old fullWidth flag, which is still read. */
export const PAGE_WIDTHS = ["default", "wide", "full"] as const;
export type PageWidth = (typeof PAGE_WIDTHS)[number];

export const pageOptionsSchema = z
  .object({
    font: z.enum(FONT_STYLES).optional(),
    smallText: z.boolean().optional(),
    width: z.enum(PAGE_WIDTHS).optional(),
    locked: z.boolean().optional(),
    showBacklinks: z.boolean().optional(),
    showComments: z.boolean().optional(),
    showInlineComments: z.boolean().optional(),
    showProperties: z.boolean().optional(),
    heroPos: heroPosSchema.nullable().optional(),
    /** 3D: a table page's database lock (columns and views can't change; rows still can). */
    dbLocked: z.boolean().optional(),
    /** A table's description under its title (the body of a full page, one line on an inline table); the gear toggles it. */
    showDescription: z.boolean().optional(),
  })
  .strict();
export type PageOptions = z.infer<typeof pageOptionsSchema>;
export type ResolvedPageOptions = Required<PageOptions>;
export type PageOptionKey = keyof PageOptions;

/** Built-in defaults, as in Notion: default font, normal text, normal width, unlocked, everything shown. */
export const PAGE_OPTION_DEFAULTS: ResolvedPageOptions = {
  font: "default",
  smallText: false,
  width: "default",
  locked: false,
  showBacklinks: true,
  showComments: true,
  showInlineComments: true,
  showProperties: true,
  heroPos: null,
  dbLocked: false,
  showDescription: true,
};

/** The page options a person can default in Settings ▸ Pages, and the settings key for each. Lock and the rest are per page only. */
export const PAGE_SETTING_KEYS = {
  "pages.fontStyle": "font",
  "pages.smallText": "smallText",
  "pages.width": "width",
  "pages.showBacklinks": "showBacklinks",
  "pages.showComments": "showComments",
} as const satisfies Record<string, PageOptionKey>;
export type PageSettingKey = keyof typeof PAGE_SETTING_KEYS;

/** Lenient read of a stored page_options value: known keys with valid values only. An old fullWidth flag reads as width. */
export function readPageOptions(raw: unknown): PageOptions {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    const field = pageOptionsSchema.shape[k as PageOptionKey];
    if (field?.safeParse(v).success && v !== undefined) out[k] = v;
  }
  const legacy = (raw as { fullWidth?: unknown }).fullWidth;
  if (out.width === undefined && typeof legacy === "boolean") out.width = legacy ? "full" : "default";
  return out as PageOptions;
}

/** Page defaults from settings ("pages.fontStyle" and so on, plus the old "pages.fullWidth"), as page options. */
const fromSettings = (settings: unknown): PageOptions => {
  if (!settings || typeof settings !== "object") return {};
  const s = settings as Record<string, unknown>;
  const keys: [string, string][] = [...Object.entries(PAGE_SETTING_KEYS), ["pages.fullWidth", "fullWidth"]];
  return readPageOptions(Object.fromEntries(keys.flatMap(([key, opt]) => (key in s ? [[opt, s[key]]] : []))));
};

/** The page defaults a page falls back to: the person's (users.settings) over the workspace's (workspaces.settings). */
export function pageDefaultsFromSettings(settings: unknown, workspace?: unknown): PageOptions {
  return { ...fromSettings(workspace), ...fromSettings(settings) };
}

/**
 * What the page uses: its own option when set, otherwise the defaults (pageDefaultsFromSettings: the
 * person's, then the workspace's), otherwise the built-in one.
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
 * links are fetched into uploads too) or a built-in ("gallery:<id>") drawn in CSS and inline SVG, with no
 * external images. cover_position is an image's vertical focus, 0 (top) to 100 (bottom). Covers are content,
 * so colour is allowed here (DESIGN.md, PBS-only exceptions).
 *
 * The gallery is one collection: every cover draws from the same muted pigments (P) and carries the same
 * fine grain. Art is drawn on a 1200 × 300 canvas, sliced to fill the band, so it holds from a 6:1 desktop
 * banner down to a 2:1 phone; anything that matters sits between x 300 and 900, which survives a phone crop.
 * Ids are stored: never rename or remove one. Retired ids live on in COVER_ALIASES.
 */
export type CoverGroup = "mesh" | "abstract" | "material" | "mono" | "solid" | "motif";
/** `light`: a pale cover, so text laid over it is dark and the band gets a soft scrim where it meets the page. */
export type GalleryCover = { id: string; label: string; css: string; group: CoverGroup; light?: boolean };

const P = {
  ink: "#17181b", graphite: "#2c2e33", bone: "#e4ddcf", sand: "#c9b591", ochre: "#b38a43", clay: "#9e5c45",
  oxblood: "#5b2026", plum: "#4b3651", dusk: "#30324a", navy: "#1e2a44", ocean: "#2e5a66", slate: "#4a5662",
  mist: "#a8b2b5", sage: "#879681", moss: "#46543a", ember: "#c06a3d",
};

/** Only the characters a data URL in CSS can't carry raw; keeps the strings short and readable. */
const enc = (s: string) => s.replace(/[<>#%]/g, encodeURIComponent);
const url = (svg: string) => `url("data:image/svg+xml,${enc(svg)}")`;
/** Art on the 1200 × 300 canvas, sliced to cover the band. */
const art = (body: string) => `${url(`<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1200 300' preserveAspectRatio='xMidYMid slice'>${body}</svg>`)} center / cover no-repeat`;
/** A repeating tile, `w` × `h` px. */
const tile = (body: string, w: number, h = w) => `${url(`<svg xmlns='http://www.w3.org/2000/svg' width='${w}' height='${h}'>${body}</svg>`)} 0 0 / ${w}px ${h}px`;
/**
 * SVG noise as a tile: `rgb` "1 1 1" (white) or "0 0 0" (black), alpha = noise × a − o. `f` is feTurbulence's
 * baseFrequency ("x y" stretches it into fibres or strata).
 */
const noise = (f: string, a: number, { rgb = "1 1 1", o = 0, oct = 2, size = 220, type = "fractalNoise" } = {}) => {
  const [r, g, b] = rgb.split(" ");
  return tile(`<filter id='n' x='0' y='0' width='100%' height='100%'><feTurbulence type='${type}' baseFrequency='${f}' numOctaves='${oct}' stitchTiles='stitch'/><feColorMatrix values='0 0 0 0 ${r} 0 0 0 0 ${g} 0 0 0 0 ${b} 0 0 0 ${a} ${-o}'/></filter><rect width='100%' height='100%' filter='url(#n)'/>`, size);
};
/** The house grain every cover wears: white on dark covers, black on light ones. */
const grain = (light = false) => noise(".8", light ? 0.1 : 0.08, { rgb: light ? "0 0 0" : "1 1 1", size: 180 });

const cover = (group: CoverGroup, id: string, label: string, layers: string[], light?: boolean): GalleryCover => ({ id, label, group, css: layers.join(", "), ...(light ? { light } : {}) });

/* Mesh: three or four soft colour fields over a base, like light through a lens. */
type Spot = [x: number, y: number, colour: string, size?: number];
const mesh = (id: string, label: string, base: string, spots: Spot[], light?: boolean) =>
  cover("mesh", id, label, [grain(light), ...spots.map(([x, y, c, s = 60]) => `radial-gradient(${s}% ${s * 2.4}% at ${x}% ${y}%, ${c}, transparent 72%)`), base], light);

/* Abstract helpers. */
const wave = (y: number, a: number, shift: number, fill: string) => `<path fill='${fill}' d='M${-shift} ${y}q150 ${-a} 300 0t300 0t300 0t300 0t300 0V300H${-shift}z'/>`;
/** Topographic rings: closed wobbly loops around (cx, cy), smoothed through their midpoints. */
const contours = (cx: number, cy: number, rings: number, stroke: string) => {
  let d = "";
  for (let k = 1; k <= rings; k++) {
    const pts = Array.from({ length: 8 }, (_, i) => {
      const t = (i * Math.PI) / 4, r = 30 * k * (1 + 0.2 * Math.sin(2 * t + 0.6 + k * 0.12) + 0.08 * Math.cos(3 * t - k * 0.2));
      return [cx + r * Math.cos(t) * 1.7, cy + r * Math.sin(t)];
    });
    const mid = (i: number) => pts[i % 8].map((v, j) => Math.round((v + pts[(i + 1) % 8][j]) / 2)).join(" ");
    d += `M${mid(0)}` + pts.map((_, i) => `Q${pts[(i + 1) % 8].map(Math.round).join(" ")} ${mid(i + 1)}`).join("") + "z";
  }
  return `<path d='${d}' fill='none' stroke='${stroke}'/>`;
};
/** Seeded so terrazzo is the same on every render. */
const rand = (seed: number) => () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
const chips = (colours: string[], n: number, size: number, seed: number) => {
  const r = rand(seed);
  return colours.map((c) => `<g fill='${c}'>${Array.from({ length: n }, () => {
    const x = r() * size, y = r() * size, s = 5 + r() * 8, d = () => ((r() - 0.5) * 2 * s) | 0;
    return `<path d='M${x | 0} ${y | 0}l${s | 0} ${d()}l${d()} ${s | 0}z'/>`;
  }).join("")}</g>`).join("");
};

export const COVER_GALLERY: GalleryCover[] = [
  mesh("mesh-dusk", "Dusk", "#1c1e31", [[14, 18, "#6a5b8c"], [82, 92, "#c08772", 55], [62, 6, "#2e4a6a", 50]]),
  mesh("mesh-sage", "Sage", "#273024", [[18, 82, P.sage], [76, 14, "#c4c2a3", 50], [94, 92, P.moss, 45]]),
  mesh("mesh-clay", "Clay", "#36241e", [[24, 28, P.clay], [80, 74, "#cfa384", 50], [96, 8, P.oxblood, 45]]),
  mesh("mesh-ocean", "Ocean", "#0e2028", [[20, 72, P.ocean], [70, 18, "#7ba0a5", 50], [92, 92, P.navy, 45]]),
  mesh("mesh-plum", "Plum", "#21182a", [[18, 30, "#6c4a72"], [82, 80, "#ad7889", 50], [68, 6, P.dusk, 45]]),
  mesh("mesh-sand", "Sand", "#a8916b", [[24, 22, "#ebdcbf"], [80, 82, "#c39660", 55], [62, 8, "#b9b29a", 45]], true),
  mesh("mesh-graphite", "Graphite", "#131417", [[24, 22, "#4c4f57"], [82, 92, "#7d8088", 45], [60, 70, P.graphite, 50]]),
  mesh("mesh-ember", "Ember", "#1c110f", [[22, 96, P.ember, 55], [38, 100, "#e2a76a", 30], [82, 16, P.oxblood, 50]]),

  cover("abstract", "abs-arcs", "Arcs", [grain(true), art(`<rect width='1200' height='300' fill='${P.bone}'/><g fill='none' stroke-width='46'>${[P.oxblood, P.clay, P.ochre, P.sage].map((c, i) => `<circle cx='600' cy='330' r='${300 - i * 62}' stroke='${c}'/>`).join("")}</g>`)], true),
  cover("abstract", "abs-forms", "Forms", [grain(), art(`<rect width='1200' height='300' fill='#1f2a2d'/><circle cx='470' cy='300' r='190' fill='${P.ochre}'/><path d='M640 0h260v260a130 130 0 0 1-260 0z' fill='${P.clay}'/><circle cx='640' cy='130' r='66' fill='${P.bone}'/><rect x='300' y='40' width='120' height='120' fill='${P.navy}'/>`)]),
  cover("abstract", "abs-waves", "Waves", [grain(), art(`<rect width='1200' height='300' fill='#142033'/>${["#1e3149", "#2b4a5e", "#4d6f7a", "#7f9c9f", "#b9c6c1"].map((c, i) => wave(96 + i * 42, 30 - i * 3, i * 90, c)).join("")}`)]),
  cover("abstract", "abs-contours", "Contours", [grain(), art(`<rect width='1200' height='300' fill='#252d22'/>${contours(640, 140, 10, "#a9b59a")}`)]),
  cover("abstract", "abs-rings", "Rings", [grain(), art(`<rect width='1200' height='300' fill='#151c27'/><g fill='none' stroke='#8fa7b0'>${Array.from({ length: 16 }, (_, i) => `<circle cx='720' cy='150' r='${18 + i * 22}' stroke-opacity='${(0.75 - i * 0.04).toFixed(2)}'/>`).join("")}</g><circle cx='720' cy='150' r='8' fill='${P.ochre}'/>`)]),
  cover("abstract", "abs-bands", "Bands", [grain(), art(`<rect width='1200' height='300' fill='${P.ink}'/>${[P.oxblood, P.clay, P.ochre, P.sand].map((c, i) => `<path d='M${300 + i * 110} 300l300-300h90l-300 300z' fill='${c}'/>`).join("")}`)]),
  cover("abstract", "abs-horizon", "Horizon", [grain(), art(`<linearGradient id='s' x2='0' y2='1'><stop offset='0' stop-color='#262842'/><stop offset='.75' stop-color='#a86e5c'/><stop offset='1' stop-color='#d8a07a'/></linearGradient><rect width='1200' height='300' fill='url(#s)'/><circle cx='600' cy='222' r='70' fill='#efd2a4'/><rect y='222' width='1200' height='78' fill='#1a1a26'/><path d='M0 238h1200M0 256h1200M0 278h1200' stroke='#efd2a4' stroke-opacity='.18'/>`)]),
  cover("abstract", "abs-dunes", "Dunes", [grain(), art(`<rect width='1200' height='300' fill='#d9c2a0'/><path d='M0 150C250 90 420 190 700 130S1050 110 1200 150V300H0z' fill='#c4996c'/><path d='M0 210C280 150 520 250 820 190S1100 180 1200 205V300H0z' fill='#9c6847'/><path d='M0 262C300 225 640 290 900 250S1130 245 1200 258V300H0z' fill='#5e3a2a'/>`)], true),

  cover("material", "mat-linen", "Linen", [grain(true), noise(".9 .025", 0.12, { rgb: "0 0 0", size: 240 }), "repeating-linear-gradient(0deg, rgb(0 0 0 / .04) 0 1px, transparent 1px 3px)", "repeating-linear-gradient(90deg, rgb(0 0 0 / .035) 0 1px, transparent 1px 3px)", "#d6cebf"], true),
  cover("material", "mat-kraft", "Kraft", [noise(".6", 1.6, { rgb: "0.25 0.15 0.07", o: 0.72, size: 200 }), noise(".0125", 1.2, { rgb: "0.32 0.2 0.1", o: 0.48, oct: 3, size: 400 }), "#a27e56"], true),
  cover("material", "mat-washi", "Washi", [grain(true), noise(".0125 .07", 1.1, { rgb: "1 1 1", o: 0.45, oct: 4, type: "turbulence", size: 400 }), "linear-gradient(180deg, #ebe4d6, #ddd4c3)"], true),
  cover("material", "mat-concrete", "Concrete", [noise(".9", 0.5, { rgb: "0 0 0", o: 0.38, size: 160 }), noise(".9", 0.14, { size: 180 }), noise(".01", 0.6, { rgb: "0 0 0", o: 0.22, oct: 4, size: 400 }), "#85857f"]),
  cover("material", "mat-slate", "Slate", [grain(), noise(".002 .05", 0.5, { rgb: "0.6 0.66 0.7", o: 0.18, oct: 4, size: 500 }), "linear-gradient(170deg, #343d47, #232a31)"]),
  cover("material", "mat-terrazzo", "Terrazzo", [grain(), tile(chips([P.bone, P.ochre, P.clay, "#7d8b78"], 7, 130, 11), 130), "#3a3836"]),

  cover("mono", "mono-grid", "Hairline grid", ["linear-gradient(rgb(255 255 255 / .1) 1px, transparent 1px) 0 0 / 120px 120px", "linear-gradient(90deg, rgb(255 255 255 / .1) 1px, transparent 1px) 0 0 / 120px 120px", "linear-gradient(rgb(255 255 255 / .045) 1px, transparent 1px) 0 0 / 24px 24px", "linear-gradient(90deg, rgb(255 255 255 / .045) 1px, transparent 1px) 0 0 / 24px 24px", "#101011"]),
  cover("mono", "mono-dots", "Dot field", [grain(), "radial-gradient(ellipse 70% 120% at 50% 0%, rgb(255 255 255 / .07), transparent 70%)", "radial-gradient(rgb(255 255 255 / .22) 1px, transparent 1.3px) 0 0 / 12px 12px", "#111112"]),
  cover("mono", "mono-stripes", "Fine stripes", [grain(), "repeating-linear-gradient(-45deg, rgb(255 255 255 / .09) 0 1px, transparent 1px 7px)", "#121213"]),
  cover("mono", "mono-iso", "Isometric", [tile("<path d='M0 0L34.64 20M0 20L34.64 0M0 0V20' stroke='#fff' stroke-opacity='.1' fill='none'/>", 34.64, 20), "linear-gradient(180deg, #161617, #0d0d0e)"]),
  cover("mono", "mono-blueprint", "Blueprint", ["linear-gradient(rgb(160 190 230 / .2) 1px, transparent 1px) -1px -1px / 96px 96px", "linear-gradient(90deg, rgb(160 190 230 / .2) 1px, transparent 1px) -1px -1px / 96px 96px", "linear-gradient(rgb(160 190 230 / .07) 1px, transparent 1px) -1px -1px / 16px 16px", "linear-gradient(90deg, rgb(160 190 230 / .07) 1px, transparent 1px) -1px -1px / 16px 16px", "#0f1826"]),
  cover("mono", "mono-halftone", "Halftone", [art(`<pattern id='d' width='10' height='10' patternUnits='userSpaceOnUse'><circle cx='5' cy='5' r='2.4' fill='#fff'/></pattern><linearGradient id='g' x2='1' y2='.4'><stop offset='0' stop-color='#fff' stop-opacity='.5'/><stop offset='.7' stop-color='#fff' stop-opacity='0'/></linearGradient><mask id='m'><rect width='1200' height='300' fill='url(#g)'/></mask><rect width='1200' height='300' fill='url(#d)' mask='url(#m)'/>`), "#121213"]),

  ...(
    [
      ["ink", "Ink", P.ink], ["graphite", "Graphite", P.graphite], ["navy", "Navy", P.navy], ["slate", "Slate", P.slate],
      ["moss", "Moss", P.moss], ["sage", "Sage", P.sage], ["mist", "Mist", P.mist], ["bone", "Bone", P.bone],
      ["sand", "Sand", P.sand], ["ochre", "Ochre", P.ochre], ["clay", "Clay", P.clay], ["oxblood", "Oxblood", P.oxblood],
    ] as const
  ).map(([id, label, hex]) => {
    const light = ["sage", "mist", "bone", "sand"].includes(id);
    return cover("solid", `solid-${id}`, label, [grain(light), "radial-gradient(120% 160% at 0% 0%, rgb(255 255 255 / .07), transparent 60%)", hex], light);
  }),

  cover("motif", "motif-jaali", "Jaali", [tile(`<g fill='none' stroke='${P.sand}' stroke-opacity='.4'><circle r='20'/><circle cx='40' r='20'/><circle cy='40' r='20'/><circle cx='40' cy='40' r='20'/><circle cx='20' cy='20' r='20'/></g><circle cx='20' cy='20' r='2' fill='${P.sand}' fill-opacity='.5'/>`, 40), grain(), "linear-gradient(180deg, #3a2d26, #2a201b)"]),
  cover("motif", "motif-rangoli", "Rangoli", [grain(), art(`<rect width='1200' height='300' fill='${P.oxblood}'/><g transform='translate(600 150)' fill='none' stroke='#e3b36a' stroke-opacity='.75'><path id='p' d='M0-24C14-50 14-80 0-118C-14-80-14-50 0-24z'/>${[45, 90, 135, 180, 225, 270, 315].map((a) => `<use href='#p' transform='rotate(${a})'/>`).join("")}<circle r='24'/><circle r='136' stroke-dasharray='2 9' stroke-width='3' stroke-linecap='round'/><circle r='9' fill='#e3b36a'/></g>`)]),
  cover("motif", "motif-paisley", "Paisley", [tile(`<g fill='none' stroke='${P.bone}' stroke-opacity='.3'><path id='b' d='M20 52c-11 0-15-14-6-23 7-7 18-9 15-20 9 8 10 22 3 33-3 5-7 10-12 10z'/><use href='#b' transform='translate(40 40)'/><circle cx='18' cy='42' r='4'/><circle cx='58' cy='82' r='4'/></g>`, 80), grain(), P.navy]),
  cover("motif", "motif-kolam", "Kolam", [tile(`<rect x='5.86' y='5.86' width='28.28' height='28.28' rx='9' transform='rotate(45 20 20)' fill='none' stroke='#f0e8d8' stroke-opacity='.5' stroke-width='1.5'/><g fill='#f0e8d8' fill-opacity='.7'><circle cx='20' cy='20' r='1.8'/><circle r='1.8'/><circle cx='40' r='1.8'/><circle cy='40' r='1.8'/><circle cx='40' cy='40' r='1.8'/></g>`, 40), grain(), "#5e3426"]),
  cover("motif", "motif-block", "Block print", [grain(true), tile(`<g id='f'><g fill='${P.clay}' fill-opacity='.75'>${[0, 72, 144, 216, 288].map((a) => `<circle cx='${(12 + 4 * Math.cos((a * Math.PI) / 180)).toFixed(1)}' cy='${(12 + 4 * Math.sin((a * Math.PI) / 180)).toFixed(1)}' r='2.6'/>`).join("")}</g><circle cx='12' cy='12' r='1.6' fill='${P.navy}'/></g><use href='#f' x='24' y='24'/>`, 48), "#e6dccb"], true),
  cover("motif", "motif-ajrakh", "Ajrakh", [tile(`<g fill='#8a2f2c'><rect x='11' y='11' width='18' height='18'/><rect x='11' y='11' width='18' height='18' transform='rotate(45 20 20)'/></g><circle cx='20' cy='20' r='3.5' fill='#ead9b8'/><circle r='2' fill='#ead9b8' fill-opacity='.6'/><circle cx='40' r='2' fill='#ead9b8' fill-opacity='.6'/><circle cy='40' r='2' fill='#ead9b8' fill-opacity='.6'/><circle cx='40' cy='40' r='2' fill='#ead9b8' fill-opacity='.6'/>`, 40), grain(), "#1c2232"]),
];

export const COVER_GROUPS: { group: CoverGroup; label: string }[] = [
  { group: "mesh", label: "Mesh" },
  { group: "abstract", label: "Abstract" },
  { group: "material", label: "Paper and material" },
  { group: "mono", label: "Monochrome" },
  { group: "solid", label: "Solid" },
  { group: "motif", label: "Indian motifs" },
];

/** Retired ids (the first gallery) and the cover each now shows, so stored covers keep working. */
export const COVER_ALIASES: Record<string, string> = {
  "c-red": "solid-oxblood", "c-orange": "solid-clay", "c-amber": "solid-ochre", "c-olive": "solid-moss", "c-green": "solid-sage", "c-teal": "mesh-ocean",
  "c-blue": "solid-navy", "c-indigo": "mesh-dusk", "c-purple": "mesh-plum", "c-pink": "mesh-plum", "c-brown": "solid-clay", "c-slate": "solid-slate",
  "g-sunrise": "abs-horizon", "g-peach": "mesh-sand", "g-rose": "mesh-plum", "g-dusk": "mesh-dusk", "g-ocean": "mesh-ocean", "g-sky": "solid-mist",
  "g-mint": "mesh-sage", "g-forest": "mesh-sage", "g-lavender": "mesh-plum", "g-night": "mesh-ocean", "g-ember": "mesh-ember", "g-aurora": "mesh-ocean",
  ink: "solid-ink", dusk: "mesh-graphite", glow: "mesh-graphite", band: "mesh-graphite", cone: "mesh-graphite", paper: "solid-bone",
  dots: "mono-dots", grid: "mono-grid", stripes: "mono-stripes", lines: "mono-stripes", checks: "mono-iso", hatch: "mono-stripes",
  "t-grain": "solid-graphite", "t-sand": "mat-kraft", "t-waves": "abs-waves", "t-topo": "abs-contours", "t-triangles": "mono-iso", "t-paper": "mat-washi",
};

const BY_ID = new Map(COVER_GALLERY.map((c) => [c.id, c]));
export const galleryCover = (v: string | null | undefined) => {
  if (!v?.startsWith("gallery:")) return undefined;
  const id = v.slice(8);
  return BY_ID.get(id) ?? BY_ID.get(COVER_ALIASES[id] ?? "");
};
export const isCoverValue = (v: string) => isFileUrl(v) || Boolean(galleryCover(v));

/** Safe margin between a hero and the cover's edge, px: tighter on phones. */
export const heroMargin = (coverWidth: number) => (coverWidth < 640 ? 16 : 32);
const anchor = (a: HeroAlign) => (a === "center" ? 0.5 : a === "right" ? 1 : 0);
const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi));

/** Where a hero block sits on the cover, px from its top left, kept inside the safe margin however narrow the cover gets. */
export function placeHero(pos: HeroPos, cover: Size, block: Size): { x: number; y: number } {
  const m = heroMargin(cover.w);
  return { x: clamp((pos.x / 100) * cover.w - anchor(pos.align) * block.w, m, cover.w - m - block.w), y: clamp((pos.y / 100) * cover.h, m, cover.h - m - block.h) };
}

/** The guides a hero snaps to: safe margins, thirds and centre across; margins and middle down. */
export function heroLines(cover: Size): Lines {
  const m = heroMargin(cover.w);
  return { x: [m, cover.w / 3, cover.w / 2, (cover.w * 2) / 3, cover.w - m], y: [m, cover.h / 2, cover.h - m] };
}

/** A dragged hero box (px, relative to the cover): snapped to the guides, clamped inside, and stored as a position. */
export function dropHero(box: Rect, cover: Size, align: HeroAlign, shadow?: boolean): { pos: HeroPos; rect: Rect; guides: Lines } {
  const snapped = snapMove(box, heroLines(cover), 8);
  const m = heroMargin(cover.w);
  const rect = { ...snapped.rect, x: clamp(snapped.rect.x, m, cover.w - m - box.w), y: clamp(snapped.rect.y, m, cover.h - m - box.h) };
  const pct = (v: number, of: number) => Math.round(Math.min(100, Math.max(0, (v / of) * 100)) * 10) / 10;
  const pos: HeroPos = { x: pct(rect.x + anchor(align) * box.w, cover.w), y: pct(rect.y, cover.h), align, ...(shadow ? { shadow } : {}) };
  return { pos, rect, guides: snapped.guides };
}

/** What colour text over a cover needs: dark on a pale gallery cover, light on the rest; uploads also get a scrim. */
export const coverTone = (url: string | null | undefined): "light" | "dark" | "image" => {
  const g = galleryCover(url);
  return g ? (g.light ? "light" : "dark") : "image";
};
