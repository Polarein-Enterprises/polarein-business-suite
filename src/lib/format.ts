/*
 * 7.8 GP-13: the one place for dates, times, relative times and numbers. A person's preference wins, then the workspace
 * default, then what the calling screen shows today (`today`). Nothing is read from the machine, so server and browser
 * print the same string. Pure.
 */
import { CHOICES, isTimeZone } from "./appearance";
import { readGeneralSettings } from "./general-settings";
import { timeAgo } from "./teamspace";

type Choice<K extends keyof typeof CHOICES> = (typeof CHOICES)[K][number][0];
/** Only what somebody chose; an unset field keeps today's output. Plain data, safe to hand to a client component. */
export type UserLocale = {
  language: string;
  timeZone?: string;
  /** The workspace's own zone, for "today" as the firm counts it (set for signed-in screens). */
  firmTimeZone?: string;
  dateFormat?: Choice<"tables.dateFormat">;
  timeFormat?: Choice<"tables.timeFormat">;
  weekStart?: Choice<"tables.weekStart">;
  numberLocale?: Choice<"tables.numberLocale">;
};
/** What the calling screen uses today. For a screen that passed `undefined` to Intl: the browser's (or server's) locale and zone. */
export type Today = { locale: string; timeZone: string };
export type DateValue = Date | number | string;

/** users.settings and workspaces.settings, raw. Not resolveSettings: its built-in defaults would override today's output. */
export function resolveUserLocale(user: unknown, workspace: unknown): UserLocale {
  const u = (user ?? {}) as Record<string, unknown>;
  const w = (workspace ?? {}) as Record<string, unknown>;
  const pick = <T>(values: unknown[], ok: (v: unknown) => v is T) => values.find(ok);
  const choice = <K extends keyof typeof CHOICES>(k: K) => pick([u[k], w[k]], (v): v is Choice<K> => CHOICES[k].some(([c]) => c === v));
  const ws = readGeneralSettings(w);
  const usable = (v: string) => v !== "" && !ws["workspace.languagesOff"].includes(v);
  const out: UserLocale = {
    language: [readGeneralSettings(u)["general.language"], ws["workspace.language"]].find(usable) ?? "en",
    timeZone: pick([u["general.timezone"], w["workspace.timezone"]], isTimeZone)?.trim(),
    dateFormat: choice("tables.dateFormat"),
    timeFormat: choice("tables.timeFormat"),
    weekStart: choice("tables.weekStart"),
    numberLocale: choice("tables.numberLocale"),
  };
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined)) as UserLocale;
}

/** English keeps the screen's own locale (en-IN, en-GB, ...); another language replaces it. */
const localeFor = (loc: UserLocale, locale: string) => (/^en(-|$)/.test(loc.language) ? locale : loc.language);

const cache = new Map<string, Intl.DateTimeFormat>();
function dtf(locale: string, o: Intl.DateTimeFormatOptions) {
  const key = locale + JSON.stringify(o);
  let f = cache.get(key);
  if (!f) cache.set(key, (f = new Intl.DateTimeFormat(locale, o)));
  return f;
}

/** "2026-12-01" and "2026-12-01T17:30" are wall-clock values: they print as written in every zone. */
const WALL = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?)?$/;

function format(value: DateValue, loc: UserLocale, today: Today, shape: Intl.DateTimeFormatOptions): string {
  const wall = typeof value === "string" && WALL.test(value);
  const at = new Date(wall && value.length > 10 ? `${value}Z` : value);
  if (Number.isNaN(at.getTime())) return "";
  const timeZone = wall ? "UTC" : (loc.timeZone ?? today.timeZone);
  const locale = localeFor(loc, today.locale);
  const { dateStyle, timeStyle, hour, minute, second, hour12, hourCycle, timeZoneName, ...date } = shape;
  const clock: Intl.DateTimeFormatOptions = loc.timeFormat ? { hourCycle: loc.timeFormat === "12h" ? "h12" : "h23" } : { hour12, hourCycle };
  const time: Intl.DateTimeFormatOptions = { timeStyle, hour, minute, second, timeZoneName, ...(timeStyle || hour ? clock : {}) };

  // A chosen date format applies to anything that shows a day; "December 2026" or a weekday alone stays.
  if (!loc.dateFormat || !(dateStyle || date.day)) return dtf(locale, { ...date, dateStyle, ...time, timeZone }).format(at);
  const year = dateStyle || date.year ? ("numeric" as const) : undefined;
  const weekday = date.weekday ?? (dateStyle === "full" ? "long" : undefined);
  let out: string;
  if (loc.dateFormat === "long") {
    out = dtf(localeFor(loc, "en-GB"), { weekday, day: "numeric", month: "short", year, timeZone }).format(at);
  } else {
    const p = Object.fromEntries(dtf("en-US", { year: "numeric", month: "2-digit", day: "2-digit", timeZone }).formatToParts(at).map((x) => [x.type, x.value]));
    const order = { dmy: [p.day, p.month, year && p.year], mdy: [p.month, p.day, year && p.year], ymd: [year && p.year, p.month, p.day] }[loc.dateFormat];
    out = order.filter(Boolean).join(loc.dateFormat === "ymd" ? "-" : "/");
    if (weekday) out = `${dtf(locale, { weekday, timeZone }).format(at)} ${out}`;
  }
  return timeStyle || hour ? `${out}, ${dtf(locale, { ...time, timeZone }).format(at)}` : out;
}

/*
 * The three take the Intl options the screen uses today as `shape`. A value that isn't a date gives "".
 */
export const formatDate = (value: DateValue, loc: UserLocale, today: Today, shape: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", year: "numeric" }) => format(value, loc, today, shape);
export const formatTime = (value: DateValue, loc: UserLocale, today: Today, shape: Intl.DateTimeFormatOptions = { hour: "numeric", minute: "2-digit" }) => format(value, loc, today, shape);
export const formatDateTime = (value: DateValue, loc: UserLocale, today: Today, shape: Intl.DateTimeFormatOptions = { dateStyle: "medium", timeStyle: "short" }) => format(value, loc, today, shape);

const UNITS = [["year", 31536000], ["month", 2592000], ["week", 604800], ["day", 86400], ["hour", 3600], ["minute", 60]] as const;

/** "3 hours ago", "in 2 days", "Just now" (timeAgo's rules). `now` is passed in so server and browser agree. */
export function formatRelative(value: DateValue, loc: UserLocale, now: number): string {
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) return "";
  if (/^en(-|$)/.test(loc.language)) return timeAgo(at, now);
  const s = Math.round((at.getTime() - now) / 1000);
  for (const [unit, size] of UNITS) if (Math.abs(s) >= size) return new Intl.RelativeTimeFormat(loc.language, { numeric: "always" }).format(Math.trunc(s / size), unit);
  return new Intl.RelativeTimeFormat(loc.language, { numeric: "auto" }).format(0, "second");
}

/** For a screen with its own thresholds: it picks the amount and unit, this words them ("yesterday", "in 3 hours"). */
export const formatRelativeUnit = (amount: number, unit: Intl.RelativeTimeFormatUnit, loc: UserLocale, locale: string, numeric: "auto" | "always" = "auto") =>
  new Intl.RelativeTimeFormat(localeFor(loc, locale), { numeric }).format(amount, unit);

/** Grouping follows the chosen number format, never the language. Table columns keep their own (number-format.ts). */
export const formatNumber = (value: number, loc: UserLocale, locale: string, options?: Intl.NumberFormatOptions) => new Intl.NumberFormat(loc.numberLocale ?? locale, options).format(value);
