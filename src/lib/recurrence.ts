/*
 * PBS-7.2.18 recurring rows (TB-19): the schedule maths. Pure, shared by the scheduler (server/recurrence.ts),
 * the server actions (src/server/recurrence-actions.ts), the Repeat menu and the test.
 * Dates are calendar days "YYYY-MM-DD" in the workspace time zone (Asia/Kolkata by default), computed in UTC so
 * no local clock or DST can shift them. A series is a rule plus a start day, ended by an end day or a count.
 * - day:     every N days from the start
 * - week:    every N weeks (weeks start Monday) on the picked weekdays (default: the start's weekday)
 * - month:   every N months on day D (the 31st falls back to the month's last day, so February is safe and
 *            later months go back to the 31st) or on the nth weekday ("2nd Tuesday", or the last one)
 * - quarter: a month rule stepping 3 months at a time
 * - year:    every N years on the start's month and day (29 Feb falls back to 28 Feb)
 */
import { z } from "zod";
import { addDays, dateIn } from "./views/apply";

export const FREQS = ["day", "week", "month", "quarter", "year"] as const;
export type Freq = (typeof FREQS)[number];
/** Weekdays 0 = Monday … 6 = Sunday. nth: 1–4, or -1 for the last one in the month. */
export type Monthly = { by: "day"; day: number } | { by: "nth"; nth: 1 | 2 | 3 | 4 | -1; weekday: number };
export type Rule = { freq: Freq; interval: number; weekdays?: number[]; monthly?: Monthly };
export type Series = { rule: Rule; start: string; end?: string | null; count?: number | null };

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const day = z.string().regex(DAY, "Pick a date.").refine((s) => new Date(`${s}T00:00:00Z`).toISOString().startsWith(s), "Pick a real date.");
const weekday = z.number().int().min(0).max(6);
export const ruleSchema = z.object({
  freq: z.enum(FREQS),
  interval: z.number().int().min(1, "Repeat at least every 1.").max(366),
  weekdays: z.array(weekday).max(7).optional(),
  monthly: z.union([z.object({ by: z.literal("day"), day: z.number().int().min(1).max(31) }), z.object({ by: z.literal("nth"), nth: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(-1)]), weekday })]).optional(),
});
/** What the Repeat menu sends (validated again on the server). */
export const scheduleSchema = z
  .object({
    rule: ruleSchema,
    start: day,
    end: day.nullish(),
    count: z.number().int().min(1).max(1000).nullish(),
    datePropId: z.uuid().nullish(),
    templateId: z.uuid().nullish(),
    leadDays: z.number().int().min(0).max(365).default(0),
  })
  .refine((s) => !s.end || s.end >= s.start, { message: "The end date must be on or after the start." });
export type ScheduleInput = z.input<typeof scheduleSchema>;

const ms = (d: string) => Date.parse(`${d}T00:00:00Z`);
const ymd = (t: number) => new Date(t).toISOString().slice(0, 10);
/** 0 = Monday … 6 = Sunday. */
export const weekdayOf = (d: string) => (new Date(ms(d)).getUTCDay() + 6) % 7;
const daysIn = (y: number, m0: number) => new Date(Date.UTC(y, m0 + 1, 0)).getUTCDate();
const on = (y: number, m0: number, d: number) => ymd(Date.UTC(y, m0, Math.min(d, daysIn(y, m0))));

/** The nth (1–4) or last (-1) `weekday` of a month. */
export function nthWeekday(y: number, m0: number, nth: number, wd: number): string {
  if (nth === -1) {
    const last = Date.UTC(y, m0, daysIn(y, m0));
    return ymd(last - (((weekdayOf(ymd(last)) - wd + 7) % 7) * 86_400_000));
  }
  const first = Date.UTC(y, m0, 1);
  return ymd(first + (((wd - weekdayOf(ymd(first)) + 7) % 7) + (nth - 1) * 7) * 86_400_000);
}

/** The nth weekday of `d`'s month that `d` is: {nth, weekday}, with nth -1 when it's also the last (5th) one. */
export function nthOf(d: string): { nth: 1 | 2 | 3 | 4 | -1; weekday: number } {
  const n = Math.ceil(Number(d.slice(8, 10)) / 7);
  return { nth: (n >= 5 ? -1 : n) as 1 | 2 | 3 | 4, weekday: weekdayOf(d) };
}

const MAX_STEPS = 20_000; // ~55 years of daily copies: a guard, never reached by a real series

/** Candidate days of a rule in order, from the start's period on (some may fall before the start). */
function* candidates(rule: Rule, start: string): Generator<string> {
  const n = Math.max(1, Math.floor(rule.interval || 1));
  const [y, m, d] = start.split("-").map(Number);
  if (rule.freq === "day") {
    for (let k = 0; k < MAX_STEPS; k++) yield addDays(start, k * n);
    return;
  }
  if (rule.freq === "week") {
    const days = [...new Set(rule.weekdays?.length ? rule.weekdays : [weekdayOf(start)])].sort();
    const monday = addDays(start, -weekdayOf(start));
    for (let k = 0; k < MAX_STEPS; k++) for (const w of days) yield addDays(monday, k * 7 * n + w);
    return;
  }
  if (rule.freq === "year") {
    for (let k = 0; k < MAX_STEPS; k++) yield on(y + k * n, m - 1, d);
    return;
  }
  const step = rule.freq === "quarter" ? 3 * n : n;
  const monthly: Monthly = rule.monthly ?? { by: "day", day: d };
  for (let k = 0; k < MAX_STEPS; k++) {
    const t = new Date(Date.UTC(y, m - 1 + k * step, 1));
    yield monthly.by === "day" ? on(t.getUTCFullYear(), t.getUTCMonth(), monthly.day) : nthWeekday(t.getUTCFullYear(), t.getUTCMonth(), monthly.nth, monthly.weekday);
  }
}

/** Every occurrence of a series in order: on or after its start, up to its end day, at most `count` of them. */
export function* occurrences(s: Series): Generator<string> {
  let made = 0;
  for (const c of candidates(s.rule, s.start)) {
    if (c < s.start) continue;
    if ((s.end && c > s.end) || (s.count != null && made >= s.count)) return;
    made++;
    yield c;
  }
}

/** The first occurrence after `after` (exclusive), or the first one when `after` is null; null when the series is over. */
export function nextOccurrence(s: Series, after: string | null): string | null {
  for (const c of occurrences(s)) if (after === null || c > after) return c;
  return null;
}

/** recurrences.paused_reason of a stopped schedule: it's kept, with its runs, so starting it again never re-makes a copy. */
export const STOPPED = "stopped";

/**
 * The last occurrence a saved schedule counts as made: the latest of the copies already made and the row itself,
 * which stands for its own due date or, with no date, the series' first day (so that day gets no extra copy).
 */
export function madeThrough(s: Series, lastMade: string | null, rowDue: string | null): string | null {
  const own = rowDue ?? nextOccurrence(s, null);
  return lastMade && own ? (lastMade > own ? lastMade : own) : (lastMade ?? own);
}

/** Today in a time zone. */
export const todayIn = (timeZone = "Asia/Kolkata", now = new Date()) => dateIn(now, timeZone);

/** The day a copy for `due` is made: `leadDays` before it (0: on the day). */
export const createOn = (due: string, leadDays: number) => addDays(due, -Math.max(0, leadDays));

/**
 * The occurrences due by `today` that haven't been made, oldest first, at most `cap` of them, and the next one
 * still to come. `done` holds the days already made or skipped (the unique key per series and day), so a second
 * run with the same `done` plans nothing: the scheduler is idempotent.
 */
export function plan(s: Series, next: string | null, today: string, leadDays: number, done: Set<string>, cap = 20): { make: string[]; next: string | null } {
  const make: string[] = [];
  let at = next;
  while (at && createOn(at, leadDays) <= today && make.length < cap) {
    if (!done.has(at)) make.push(at);
    at = nextOccurrence(s, at);
  }
  return { make, next: at };
}

/**
 * Where a schedule picks up after it is saved: the first occurrence on or after `today` that comes after the last
 * day already made, so an edit only changes copies still to come.
 */
export function resumeFrom(s: Series, today: string, lastMade: string | null): string | null {
  const after = addDays(today, -1);
  return nextOccurrence(s, lastMade && lastMade > after ? lastMade : after);
}

/**
 * A copy's due-date cell: the occurrence day, keeping the source value's time of day and range length
 * ("2026-12-01T09:30" → "2027-01-01T09:30"; a 3-day range stays 3 days).
 */
export function dueValue(source: unknown, due: string): string {
  if (typeof source !== "string" || !DAY.test(source.slice(0, 10))) return due;
  const [a, b] = source.split("/");
  const shift = Math.round((ms(due) - ms(a.slice(0, 10))) / 86_400_000);
  const move = (p: string) => addDays(p.slice(0, 10), shift) + p.slice(10);
  return b ? `${move(a)}/${move(b)}` : move(a);
}

/** Moves a date cell by whole days (sub-items keep their offset from the parent's due date). Other values pass through. */
export function shiftValue(v: unknown, days: number): unknown {
  if (typeof v !== "string" || !DAY.test(v.slice(0, 10)) || !days) return v;
  return v
    .split("/")
    .map((p) => addDays(p.slice(0, 10), days) + p.slice(10))
    .join("/");
}

export const daysBetween = (a: string, b: string) => Math.round((ms(b) - ms(a)) / 86_400_000);

const WD = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const WD_LONG = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const NTH: Record<number, string> = { 1: "1st", 2: "2nd", 3: "3rd", 4: "4th", [-1]: "last" };
const UNIT: Record<Freq, string> = { day: "day", week: "week", month: "month", quarter: "quarter", year: "year" };
const ordinal = (n: number) => `${n}${n % 10 === 1 && n !== 11 ? "st" : n % 10 === 2 && n !== 12 ? "nd" : n % 10 === 3 && n !== 13 ? "rd" : "th"}`;
export const formatDay = (d: string) => new Date(ms(d)).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** "Every 2 weeks on Mon, Wed", "Every month on the 2nd Tuesday", "Every quarter on day 31". */
export function describeRule(rule: Rule, start: string): string {
  const n = Math.max(1, rule.interval);
  let out = n === 1 ? `Every ${UNIT[rule.freq]}` : `Every ${n} ${UNIT[rule.freq]}s`;
  if (rule.freq === "week") out += ` on ${(rule.weekdays?.length ? [...rule.weekdays].sort() : [weekdayOf(start)]).map((w) => WD[w]).join(", ")}`;
  if (rule.freq === "month" || rule.freq === "quarter") {
    const m = rule.monthly ?? { by: "day" as const, day: Number(start.slice(8, 10)) };
    out += m.by === "day" ? ` on the ${ordinal(m.day)}` : ` on the ${NTH[m.nth]} ${WD_LONG[m.weekday]}`;
  }
  if (rule.freq === "year") out += ` on ${new Date(ms(start)).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })}`;
  return out;
}

