/*
 * Number and duration display for table cells, formulas and totals. Native Intl only: Indian grouping is locale
 * en-IN, international is en-US (workspace-plan §3.2).
 */
import type { NumberFormat } from "./props/types";

/** Currencies offered in the format picker (ISO 4217). Names come from Intl.DisplayNames. */
export const CURRENCIES = [
  "INR", "USD", "EUR", "GBP", "JPY", "CNY", "AUD", "CAD", "SGD", "AED", "SAR", "CHF", "HKD", "NZD", "SEK", "NOK", "DKK", "PLN",
  "CZK", "HUF", "RUB", "TRY", "ZAR", "BRL", "MXN", "ARS", "CLP", "COP", "PEN", "KRW", "IDR", "MYR", "THB", "PHP", "VND",
  "PKR", "BDT", "LKR", "NPR", "ILS", "EGP", "NGN", "KES", "TWD", "QAR", "KWD",
] as const;

export const currencyName = (code: string, language = "en") => {
  try {
    return new Intl.DisplayNames([language], { type: "currency" }).of(code) ?? code;
  } catch {
    return code;
  }
};

const cache = new Map<string, Intl.NumberFormat>();

/** A number as text in the column's format. No format means a plain number as typed. */
export function formatNumber(v: number, fmt?: NumberFormat | null): string {
  if (!Number.isFinite(v)) return "";
  const kind = fmt?.kind ?? "number";
  const grouping = fmt?.grouping ?? "indian";
  const d = fmt?.decimals;
  const fixed = typeof d === "number";
  const opts: Intl.NumberFormatOptions = {
    useGrouping: kind !== "number" && grouping !== "none",
    minimumFractionDigits: fixed ? d : 0,
    maximumFractionDigits: fixed ? d : kind === "currency" ? 2 : 10,
  };
  if (kind === "percent") opts.style = "percent";
  if (kind === "currency") Object.assign(opts, { style: "currency", currency: fmt?.currency || "INR" });
  const locale = grouping === "international" ? "en-US" : "en-IN";
  const key = locale + JSON.stringify(opts);
  let nf = cache.get(key);
  if (!nf) cache.set(key, (nf = new Intl.NumberFormat(locale, opts)));
  return nf.format(v);
}

/** What a person typed in a number cell: "₹1,23,456.5", " 42 ", "-3". Percent cells take "50%" as 0.5. Null when it isn't a number. */
export function parseNumber(s: string): number | null {
  const t = s.trim();
  if (!t) return null;
  const pct = t.endsWith("%");
  const n = Number(t.replace(/[^\d.eE+-]/g, ""));
  if (!/\d/.test(t) || !Number.isFinite(n)) return null;
  return pct ? n / 100 : n;
}

/** Bar/ring fill, 0–1: the value over "divide by" (Notion's default is 100). */
export const fillOf = (v: number, fmt?: NumberFormat | null) => Math.max(0, Math.min(1, v / (fmt?.divideBy || 100)));

/** Duration cells store minutes. 450 → "07:30"; negative and over 99 hours work too. */
export function formatDuration(min: number): string {
  const sign = min < 0 ? "-" : "";
  const m = Math.round(Math.abs(min));
  return `${sign}${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

/** "07:30" or "7:30" → 450; "45", "45m" → 45 minutes; "1.5h", "1h 30m" → 90. Null when it can't be read. */
export function parseDuration(s: string): number | null {
  const t = s.trim().toLowerCase();
  let m = t.match(/^(-)?(\d+):([0-5]\d)$/);
  if (m) return (m[1] ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3]));
  if (/^-?\d+$/.test(t)) return Number(t);
  // Hours, then minutes; either alone. After hours, the minutes' "m" may be left out ("1h30").
  m = t.match(/^(-)?\s*(?:(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|h))?\s*(?:(\d+)\s*(minutes?|mins?|m)?)?$/);
  if (!m || (!m[2] && !m[4])) return null;
  return (m[1] ? -1 : 1) * Math.round(Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0));
}
