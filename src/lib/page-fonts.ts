/*
 * Page fonts: the faces a page can use for its body and title (page ••• menu ▸ Style, Settings ▸ Pages).
 * "default", "serif" and "mono" are the original three and keep their stored ids; the rest are free-for-commercial-use
 * faces self-hosted by src/app/fonts.ts (Google Fonts under OFL/Apache via next/font/google; Fontshare under the ITF
 * Free Font License). Each declares a CSS variable `--font-pf-<id>`; the @font-face only downloads once text uses it.
 * Pure data: shared by the options schema, the menu, the page view and the print view.
 */
export type PageFontGroup = "Sans" | "Serif" | "Display" | "Mono";
export type PageFont = { id: string; label: string; group: PageFontGroup; stack: string };

const SANS = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", "Noto Sans Devanagari", "Kohinoor Devanagari", "Nirmala UI", sans-serif';
const SERIF = 'ui-serif, Georgia, "Times New Roman", serif';
const MONO = 'ui-monospace, "SF Mono", Menlo, Consolas, monospace';
const f = (id: string, label: string, group: PageFontGroup, fallback: string): PageFont => ({ id, label, group, stack: `var(--font-pf-${id}), ${fallback}` });

/** The three built-in styles, shown as the big tiles. "default" follows Settings ▸ Appearance ▸ Font family. */
export const BASE_FONTS = [
  { id: "default", label: "Default", group: "Sans", stack: "var(--font-global)" },
  { id: "serif", label: "Serif", group: "Serif", stack: 'Georgia, ui-serif, "Times New Roman", serif' },
  { id: "mono", label: "Mono", group: "Mono", stack: 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace' },
] as const satisfies readonly PageFont[];

export const MORE_FONTS: PageFont[] = [
  f("inter", "Inter", "Sans", SANS),
  f("geist", "Geist", "Sans", SANS),
  f("satoshi", "Satoshi", "Sans", SANS),
  f("general-sans", "General Sans", "Sans", SANS),
  f("manrope", "Manrope", "Sans", SANS),
  f("dm-sans", "DM Sans", "Sans", SANS),
  f("plus-jakarta-sans", "Plus Jakarta Sans", "Sans", SANS),
  f("source-serif-4", "Source Serif 4", "Serif", SERIF),
  f("fraunces", "Fraunces", "Serif", SERIF),
  f("lora", "Lora", "Serif", SERIF),
  f("newsreader", "Newsreader", "Serif", SERIF),
  f("clash-display", "Clash Display", "Display", SANS),
  f("cabinet-grotesk", "Cabinet Grotesk", "Display", SANS),
  f("jetbrains-mono", "JetBrains Mono", "Mono", MONO),
  f("ibm-plex-mono", "IBM Plex Mono", "Mono", MONO),
];

export const FONT_IDS = [...BASE_FONTS.map((b) => b.id), ...MORE_FONTS.map((m) => m.id)] as [string, ...string[]];
const BY_ID = new Map<string, PageFont>([...BASE_FONTS, ...MORE_FONTS].map((x) => [x.id, x]));
export const fontLabel = (id: string) => BY_ID.get(id)?.label ?? id;
/** The CSS font-family stack for a page font id, or null for "default" (which follows the global font setting). */
export const fontStack = (id: string | undefined) => (id && id !== "default" ? BY_ID.get(id)?.stack ?? null : null);

/** Meeting notes written by hand, the default: three different hands, as in good handwritten notes. Each has Hindi. */
export const HANDWRITTEN = {
  id: "handwritten",
  text: "var(--font-hand-text), cursive",
  heading: "var(--font-hand-heading), var(--font-hand-heading-hindi), cursive",
  subheading: "var(--font-hand-subheading), var(--font-hand-text), cursive",
} as const;

/** The faces of meeting notes for a chosen font. A heading never shares its face with a subheading, whatever is chosen. */
export function notesFaces(id: string): { text: string | null; heading: string; subheading: string } {
  if (id === HANDWRITTEN.id) return HANDWRITTEN;
  const text = fontStack(id);
  return { text, heading: `var(--font-pf-${BY_ID.get(id)?.group === "Serif" ? "cabinet-grotesk" : "source-serif-4"}), ${BY_ID.get(id)?.group === "Serif" ? SANS : SERIF}`, subheading: text ?? "var(--font-headings, var(--font-editor, var(--font-global)))" };
}
