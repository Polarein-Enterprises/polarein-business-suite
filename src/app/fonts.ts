import { Inter } from "next/font/google";
import localFont from "next/font/local";

/*
 * Typefaces, in one place (DESIGN.md "Type").
 *
 * Inter by Rasmus Andersson, SIL Open Font License 1.1. next/font downloads it at build time and serves it from
 * this app (no request to Google from the browser). Variable weight plus the optical-size axis (opsz 14–32), so
 * page titles get Inter Display's tighter shapes automatically. It is the UI, editor and table face
 * (`--font-inter`, read by globals.css as --font-sans).
 *
 * Switzer (Indian Type Foundry, ITF Free Font License 2.0, ./fonts/switzer/FFL.txt) stays bundled as a choice in
 * Settings ▸ Appearance ▸ Font family. Its files must not be modified or redistributed, so this repo stays private.
 */
export const inter = Inter({
  subsets: ["latin", "latin-ext"],
  axes: ["opsz"],
  variable: "--font-inter",
  display: "swap",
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

/** Class names that declare the font CSS variables; put on <html>. */
export const fontVariables = `${inter.variable} ${reckonSans.variable}`;
