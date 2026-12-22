/*
 * 7.4 decision 6: typed quick-add. "Lunch with Rhea Tue 1pm" becomes an event draft in the person's zone (D1).
 * Pure: `now` and the zone are passed in. Anything ambiguous (a bare "at 3", two dates, an all-day with a time) returns
 * null rather than guessing; the palette then simply doesn't offer "Create event".
 */
import type { NewItemDraft } from "./contracts";

export const DEFAULT_MINUTES = 60;
const MIN = 60_000;

type Ymd = { y: number; m: number; d: number };
const pad = (n: number, w = 2) => String(n).padStart(w, "0");
export const ymdKey = ({ y, m, d }: Ymd) => `${pad(y, 4)}-${pad(m)}-${pad(d)}`;
const validYmd = ({ y, m, d }: Ymd) => {
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
};
const addDays = ({ y, m, d }: Ymd, n: number): Ymd => {
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
};
const weekdayOf = ({ y, m, d }: Ymd) => new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0 = Sunday

/** Wall-clock parts of an instant in a zone. */
function partsIn(at: number, zone: string) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" })
      .formatToParts(new Date(at))
      .map((x) => [x.type, Number(x.value)]),
  );
  return { y: p.year, m: p.month, d: p.day, h: p.hour, min: p.minute, s: p.second };
}
/** Zone offset from UTC at an instant, in minutes. */
function offsetAt(at: number, zone: string): number {
  const p = partsIn(Math.floor(at / 1000) * 1000, zone);
  return Math.round((Date.UTC(p.y, p.m - 1, p.d, p.h, p.min, p.s) - Math.floor(at / 1000) * 1000) / MIN);
}
/** The instant of a wall-clock time in a zone (a time skipped by DST lands just after the gap). */
function instantOf(day: Ymd, h: number, min: number, zone: string): number {
  const wall = Date.UTC(day.y, day.m - 1, day.d, h, min);
  const first = wall - offsetAt(wall, zone) * MIN;
  return wall - offsetAt(first, zone) * MIN;
}
/** ISO string with the zone's offset, e.g. 2026-12-22T13:00:00+05:30. */
export function isoIn(at: number, zone: string): string {
  const p = partsIn(at, zone);
  const off = offsetAt(at, zone);
  const a = Math.abs(off);
  return `${ymdKey(p)}T${pad(p.h)}:${pad(p.min)}:00${off < 0 ? "-" : "+"}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
}

const WEEKDAYS: [RegExp, number][] = [
  [/sun(?:day)?/, 0], [/mon(?:day)?/, 1], [/tue(?:s|sday)?/, 2], [/wed(?:s|nesday)?/, 3], [/thu(?:r|rs|rsday)?/, 4], [/fri(?:day)?/, 5], [/sat(?:urday)?/, 6],
];
const WD_SRC = WEEKDAYS.map(([r]) => r.source).join("|");
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH_SRC = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
const monthNo = (s: string) => MONTHS.indexOf(s.slice(0, 3).toLowerCase()) + 1;

const RE = {
  allDay: /\ball[\s-]?day\b/i,
  duration: /(?:\bfor\s+)?(?<![\d:.])(?:(\d+(?:\.\d+)?)\s*(?:h|hrs?|hours?)(?![a-z])(?:\s*(\d{1,2})\s*(?:m|mins?|minutes?)\b)?|(\d{1,3})\s*(?:m|mins?|minutes?)\b)/i,
  ampm: /(?:\b(?:at|@)\s*)?(?<![\d:.])(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?(?![a-z])/i,
  h24: /(?:\b(?:at|@)\s*)?(?<![\d:.])(\d{1,2}):(\d{2})(?![\d:])/,
  noon: /(?:\b(?:at|@)\s*)?\b(noon|midnight)\b/i,
  iso: /(?:\bon\s+)?(?<![\d-])(\d{4})-(\d{2})-(\d{2})(?![\d-])/,
  dayMonth: new RegExp(`(?:\\bon\\s+)?(?<![\\d:])(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTH_SRC})\\b(?:,?\\s+(\\d{4})\\b)?`, "i"),
  monthDay: new RegExp(`(?:\\bon\\s+)?\\b(${MONTH_SRC})\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?![:\\d])(?:,?\\s+(\\d{4})\\b)?`, "i"),
  relative: /(?:\bon\s+)?\b(today|tonight|tomorrow|tmrw|tmr)\b/i,
  weekday: new RegExp(`(?:\\bon\\s+)?\\b(next\\s+)?(${WD_SRC})\\b`, "i"),
};

/** Removes the first match of `re` from `s`; null when it matches twice (ambiguous). */
function take(s: string, re: RegExp): { m: RegExpExecArray; rest: string } | null | undefined {
  const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g");
  const all = [...s.matchAll(g)];
  if (all.length === 0) return undefined;
  if (all.length > 1) return null;
  const m = all[0] as RegExpExecArray;
  return { m, rest: s.slice(0, m.index) + " " + s.slice(m.index + m[0].length) };
}

type DateHit = { day: Ymd; explicit: "weekday" | "fixed" };
/** Finds one date phrase. Returns undefined for none, null for ambiguous (two dates, impossible date). */
function takeDate(s: string, today: Ymd, nowAtStart: (d: Ymd) => boolean): { day: Ymd; rest: string } | null | undefined {
  const found: { hit: DateHit | "bad"; rest: string }[] = [];
  const iso = take(s, RE.iso);
  if (iso === null) return null;
  if (iso) { const d = { y: +iso.m[1], m: +iso.m[2], d: +iso.m[3] }; found.push({ hit: validYmd(d) ? { day: d, explicit: "fixed" } : "bad", rest: iso.rest }); }
  const dm = take(s, RE.dayMonth);
  if (dm === null) return null;
  if (dm) found.push({ hit: monthDay(+dm.m[1], monthNo(dm.m[2]), dm.m[3], today), rest: dm.rest });
  const md = take(s, RE.monthDay);
  if (md === null) return null;
  if (md) found.push({ hit: monthDay(+md.m[2], monthNo(md.m[1]), md.m[3], today), rest: md.rest });
  const rel = take(s, RE.relative);
  if (rel === null) return null;
  if (rel) found.push({ hit: { day: /^to(day|night)$/i.test(rel.m[1]) ? today : addDays(today, 1), explicit: "fixed" }, rest: rel.rest });
  const wd = take(s, RE.weekday);
  if (wd === null) return null;
  if (wd) {
    const target = WEEKDAYS.find(([r]) => new RegExp(`^(?:${r.source})$`, "i").test(wd.m[2]))![1];
    let ahead = (target - weekdayOf(today) + 7) % 7;
    // Today counts only when its time is still ahead; "next tue" is always after today.
    if (ahead === 0 && (wd.m[1] || !nowAtStart(today))) ahead = 7;
    found.push({ hit: { day: addDays(today, ahead), explicit: "weekday" }, rest: wd.rest });
  }
  if (found.length === 0) return undefined;
  if (found.length > 1 || found[0].hit === "bad") return null;
  return { day: (found[0].hit as DateHit).day, rest: found[0].rest };
}
/** "24 Dec": this year, or next year when that day has passed. A year typed out is used as it is. */
function monthDay(d: number, m: number, year: string | undefined, today: Ymd): DateHit | "bad" {
  if (year) { const x = { y: +year, m, d }; return validYmd(x) ? { day: x, explicit: "fixed" } : "bad"; }
  let x = { y: today.y, m, d };
  if (!validYmd(x)) return "bad";
  if (ymdKey(x) < ymdKey(today)) { x = { y: today.y + 1, m, d }; if (!validYmd(x)) return "bad"; }
  return { day: x, explicit: "fixed" };
}

const tidy = (s: string) =>
  s
    .replace(/[,;]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^(?:\s|[-–—:@]|\b(?:at|on|for|by|from)\b)+/i, "")
    .replace(/(?:\s|[-–—:@]|\b(?:at|on|for|by|from|next)\b)+$/i, "")
    .trim();

/** "Lunch with Rhea Tue 1pm" → a draft in `zone`, or null when there is no time or date, or the text is ambiguous. */
export function parseQuickAdd(text: string, zone: string, now: Date): NewItemDraft | null {
  let s = ` ${text.normalize("NFKC")} `;
  if (text.length > 300) return null;
  const nowMs = now.getTime();
  const t = partsIn(nowMs, zone);
  const today: Ymd = { y: t.y, m: t.m, d: t.d };

  const ad = take(s, RE.allDay);
  if (ad === null) return null;
  if (ad) s = ad.rest;

  const du = take(s, RE.duration);
  if (du === null) return null;
  let minutes: number | null = null;
  if (du) {
    s = du.rest;
    minutes = du.m[3] ? +du.m[3] : Math.round(+du.m[1] * 60 + (du.m[2] ? +du.m[2] : 0));
    if (!(minutes > 0 && minutes <= 24 * 60)) return null;
  }

  // One time at most: "1pm", "13:00", "noon".
  let time: { h: number; min: number } | null = null;
  for (const re of [RE.ampm, RE.h24, RE.noon]) {
    const r = take(s, re);
    if (r === null || (r && time)) return null;
    if (!r) continue;
    s = r.rest;
    if (re === RE.ampm) {
      const h = +r.m[1], min = r.m[2] ? +r.m[2] : 0;
      if (h < 1 || h > 12 || min > 59) return null;
      time = { h: (h % 12) + (r.m[3].toLowerCase() === "p" ? 12 : 0), min };
    } else if (re === RE.h24) {
      const h = +r.m[1], min = +r.m[2];
      if (h > 23 || min > 59) return null;
      time = { h, min };
    } else time = { h: /^noon$/i.test(r.m[1]) ? 12 : 0, min: 0 };
  }
  if (/\b(?:at|@)\s*\d{1,2}\b/i.test(s)) return null; // "at 3": am or pm?

  const startsLater = (d: Ymd) => !time || instantOf(d, time.h, time.min, zone) > nowMs;
  const dt = takeDate(s, today, startsLater);
  if (dt === null) return null;
  if (dt) s = dt.rest;

  const title = tidy(s);
  if (!title || title.length > 200) return null;
  if (!time && !dt && !ad) return null;

  if (ad || (!time && dt)) {
    if (time || minutes) return null; // an all-day item has no clock time or length
    const day = dt?.day ?? today;
    return { kind: "event", title, start: ymdKey(day), end: ymdKey(addDays(day, 1)), allDay: true };
  }
  const tm = time!;
  let day = dt?.day;
  if (!day) day = startsLater(today) ? today : addDays(today, 1); // no date: the next time that hour comes round
  const start = instantOf(day, tm.h, tm.min, zone);
  const end = start + (minutes ?? DEFAULT_MINUTES) * MIN;
  return { kind: "event", title, start: isoIn(start, zone), end: isoIn(end, zone), allDay: false };
}

/** A whole string that is only a date ("24 dec", "tomorrow", "fri", "2026-12-24") → "YYYY-MM-DD"; for ⌘K's Go to date. */
export function parseQuickDate(text: string, zone: string, now: Date): string | null {
  if (text.length > 60) return null;
  const t = partsIn(now.getTime(), zone);
  const today: Ymd = { y: t.y, m: t.m, d: t.d };
  const r = takeDate(` ${text.normalize("NFKC")} `, today, () => true);
  if (!r || tidy(r.rest)) return null;
  return ymdKey(r.day);
}
