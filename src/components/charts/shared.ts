/*
 * Shared bits of the hand-drawn SVG charts (workspace-plan D7: no chart library). Used by page components
 * (editor/components/ComponentBlock.tsx) and the table's chart view (database/views/ChartView.tsx).
 */
import { COLOR_VAR } from "@/lib/db-props";
import type { UserLocale } from "@/lib/format";

/** One bar, point or slice: `color` is an option colour name, or null for the series palette. */
export type ChartGroup = { key: string; label: string; color: string | null; value: number; /** Split charts: one value per series. */ parts?: number[] };
export type Series = { key: string; label: string; color: string | null };

/** `loc`: the person's number format; nothing chosen is the browser's, as before. */
export const fmt = (n: number | null, loc?: UserLocale) => (n === null ? "–" : new Intl.NumberFormat(loc?.numberLocale, { maximumFractionDigits: 2 }).format(n));
const SERIES = ["var(--series-1)", "var(--series-2)", "var(--series-3)", "var(--series-4)", "var(--tag-purple)", "var(--tag-orange)"];
// "No value" (key "") stays grey; other groups without an option colour take the series palette.
export const colorOf = (g: Series, i: number) => (g.color ? COLOR_VAR[g.color as keyof typeof COLOR_VAR] : g.key === "" ? "var(--series-other)" : SERIES[i % SERIES.length]);
