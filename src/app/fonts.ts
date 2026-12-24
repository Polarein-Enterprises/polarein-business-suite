import { Amita, DM_Sans, Fraunces, Geist, IBM_Plex_Mono, Inter, JetBrains_Mono, Kalam, Kaushan_Script, Lora, Manrope, Newsreader, Playpen_Sans_Deva, Plus_Jakarta_Sans, Source_Serif_4 } from "next/font/google";
import localFont from "next/font/local";

/*
 * Typefaces, in one place (DESIGN.md "Type").
 *
 * The app chrome uses the system stack (San Francisco on Apple devices), declared in globals.css as --font-sans, so it
 * ships no font file. Inter and Switzer below stay bundled only as choices in Settings ▸ Appearance ▸ Font family.
 *
 * Inter by Rasmus Andersson, SIL Open Font License 1.1. next/font downloads it at build time and serves it from
 * this app (no request to Google from the browser). Variable weight plus the optical-size axis (opsz 14–32), so
 * page titles get Inter Display's tighter shapes automatically (`--font-inter`, the "Inter" family choice).
 *
 * Switzer (Indian Type Foundry, ITF Free Font License 2.0, ./fonts/switzer/FFL.txt) stays bundled as a choice. Its files must not be modified or redistributed, so this repo stays private.
 */
export const inter = Inter({
  subsets: ["latin", "latin-ext"],
  axes: ["opsz"],
  variable: "--font-inter",
  display: "swap",
  preload: false,
});

export const reckonSans = localFont({
  src: [
    { path: "./fonts/switzer/Switzer-Variable.woff2", weight: "100 900", style: "normal" },
    { path: "./fonts/switzer/Switzer-VariableItalic.woff2", weight: "100 900", style: "italic" },
  ],
  variable: "--font-reckon-sans",
  display: "swap",
  preload: false,
  adjustFontFallback: "Arial",
});

/*
 * Page fonts (src/lib/page-fonts.ts): choosable per page in the page ••• menu. All are free for commercial use and
 * served from this app. Google Fonts (OFL / Apache) via next/font/google, Fontshare (ITF Free Font License, FFL.txt
 * beside each file; do not modify or redistribute the files) via local files. `preload: false`: the CSS declares each
 * face but the browser only downloads one when a page, or the font list in the ••• menu, actually draws text in it.
 */
// next/font needs literal options (no spreads or helpers), hence the repetition.
const pf_inter = Inter({ subsets: ["latin"], display: "swap", preload: false, axes: ["opsz"], variable: "--font-pf-inter" });
const pf_geist = Geist({ subsets: ["latin"], display: "swap", preload: false, variable: "--font-pf-geist" });
const pf_manrope = Manrope({ subsets: ["latin"], display: "swap", preload: false, variable: "--font-pf-manrope" });
const pf_dm_sans = DM_Sans({ subsets: ["latin"], display: "swap", preload: false, variable: "--font-pf-dm-sans" });
const pf_plus_jakarta_sans = Plus_Jakarta_Sans({ subsets: ["latin"], display: "swap", preload: false, variable: "--font-pf-plus-jakarta-sans" });
const pf_source_serif_4 = Source_Serif_4({ subsets: ["latin"], display: "swap", preload: false, variable: "--font-pf-source-serif-4" });
const pf_fraunces = Fraunces({ subsets: ["latin"], display: "swap", preload: false, variable: "--font-pf-fraunces" });
const pf_lora = Lora({ subsets: ["latin"], display: "swap", preload: false, variable: "--font-pf-lora" });
const pf_newsreader = Newsreader({ subsets: ["latin"], display: "swap", preload: false, variable: "--font-pf-newsreader" });
const pf_jetbrains_mono = JetBrains_Mono({ subsets: ["latin"], display: "swap", preload: false, variable: "--font-pf-jetbrains-mono" });
const pf_ibm_plex_mono = IBM_Plex_Mono({ subsets: ["latin"], display: "swap", preload: false, weight: ["400", "500", "600", "700"], variable: "--font-pf-ibm-plex-mono" });
const pf_satoshi = localFont({ src: [{ path: "./fonts/satoshi/Satoshi-Variable.woff2", weight: "100 900", style: "normal" }, { path: "./fonts/satoshi/Satoshi-VariableItalic.woff2", weight: "100 900", style: "italic" }], variable: "--font-pf-satoshi", display: "swap", preload: false, adjustFontFallback: "Arial" });
const pf_general_sans = localFont({ src: [{ path: "./fonts/general-sans/GeneralSans-Variable.woff2", weight: "100 900", style: "normal" }, { path: "./fonts/general-sans/GeneralSans-VariableItalic.woff2", weight: "100 900", style: "italic" }], variable: "--font-pf-general-sans", display: "swap", preload: false, adjustFontFallback: "Arial" });
const pf_clash_display = localFont({ src: [{ path: "./fonts/clash-display/ClashDisplay-Variable.woff2", weight: "100 900", style: "normal" }], variable: "--font-pf-clash-display", display: "swap", preload: false, adjustFontFallback: "Arial" });
const pf_cabinet_grotesk = localFont({ src: [{ path: "./fonts/cabinet-grotesk/CabinetGrotesk-Variable.woff2", weight: "100 900", style: "normal" }], variable: "--font-pf-cabinet-grotesk", display: "swap", preload: false, adjustFontFallback: "Arial" });

/*
 * Handwritten meeting notes (HANDWRITTEN in src/lib/page-fonts.ts), all OFL: a brush pen for headings (Kaushan Script;
 * Amita writes the Hindi ones), a neat print hand for subheadings (Playpen Sans Deva), a ballpoint for the text (Kalam).
 * No size-adjusted Arial in between: Hindi letters must reach the next face in the stack.
 */
const hand_heading = Kaushan_Script({ subsets: ["latin"], display: "swap", preload: false, weight: "400", adjustFontFallback: false, variable: "--font-hand-heading" });
const hand_heading_hindi = Amita({ subsets: ["devanagari"], display: "swap", preload: false, weight: "700", adjustFontFallback: false, variable: "--font-hand-heading-hindi" });
const hand_subheading = Playpen_Sans_Deva({ subsets: ["latin", "devanagari"], display: "swap", preload: false, adjustFontFallback: false, variable: "--font-hand-subheading" });
const hand_text = Kalam({ subsets: ["latin", "devanagari"], display: "swap", preload: false, weight: ["300", "400", "700"], adjustFontFallback: false, variable: "--font-hand-text" });

/** Class names that declare the font CSS variables; put on <html>. */
export const fontVariables = [inter.variable, reckonSans.variable, pf_inter.variable, pf_geist.variable, pf_manrope.variable, pf_dm_sans.variable, pf_plus_jakarta_sans.variable, pf_source_serif_4.variable, pf_fraunces.variable, pf_lora.variable, pf_newsreader.variable, pf_jetbrains_mono.variable, pf_ibm_plex_mono.variable, pf_satoshi.variable, pf_general_sans.variable, pf_clash_display.variable, pf_cabinet_grotesk.variable, hand_heading.variable, hand_heading_hindi.variable, hand_subheading.variable, hand_text.variable].join(" ");
