/* A series' RRULE/EXDATE lines after "All events" was moved to another day or time, so they agree with the new start. Pure. */
import { zonedToUtc } from "../reminders";

const DAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
const DAY = 86_400_000;
const day = (s: string) => Date.parse(`${s.slice(0, 10)}T00:00:00Z`);
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const basic = (s: string) => s.replace(/[-:]/g, "");

/**
 * `was`/`now`: the series' first start before and after, as a date or a wall time in `zone`. `from`/`moved`: the date of the
 * occurrence the person moved, before and after (monthly rules follow it). Returns the lines and the series' first date, or
 * null when the rule can't be moved without guessing.
 */
export function moveSeries(lines: string[], was: string, now: string, from: string, moved: string, zone: string): { lines: string[]; start: string } | null {
  const allDay = now.length === 10;
  let delta = Math.round((day(now) - day(was)) / DAY);
  let start = now.slice(0, 10);
  const out: string[] = [];
  // A monthly rule moved to other days: where it falls in any month ("YYYY-MM"), or null when that month has no such day.
  let inMonth: ((month: string) => string | null) | null = null;
  // Where it fell before the move.
  let wasInMonth: (month: string) => string | null = () => null;
  // A UTC value names a day in the series' zone.
  const dayIn = (v: string) => (v.endsWith("Z") ? new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(Date.parse(v.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, "$1-$2-$3T$4:$5:$6Z"))) : `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}`);
  for (const line of lines.filter((l) => l.startsWith("RRULE:"))) {
    const parts = new Map(line.slice(6).split(";").map((p) => p.split("=") as [string, string]));
    if (delta !== 0) {
      const freq = parts.get("FREQ");
      const by = [...parts.keys()].filter((k) => k.startsWith("BY"));
      const only = (k: string) => by.length === 1 && by[0] === k && !parts.get(k)!.includes(",");
      const oldDay = new Date(day(was)).getUTCDay();
      if (freq === "WEEKLY" && only("BYDAY") && parts.get("BYDAY") === DAYS[oldDay]) parts.set("BYDAY", DAYS[new Date(day(start)).getUTCDay()]);
      else if (freq === "WEEKLY" && by.join() === "BYDAY" && delta % 7 === 0) {
        /* the same weekdays, whole weeks later */
      } else if (freq === "MONTHLY" && (!by.length || only("BYMONTHDAY") || only("BYDAY"))) {
        // Moved into another month: which month the rule should now mean is a guess.
        if (moved.slice(0, 7) !== from.slice(0, 7)) return null;
        const to = new Date(day(moved));
        let pick: (month: string) => string | null;
        if (by[0] === "BYDAY") {
          const rule = /^([+-]?\d)([A-Z]{2})$/.exec(parts.get("BYDAY")!);
          if (!rule) return null;
          wasInMonth = (month) => nthWeekday(month, Number(rule[1]), DAYS.indexOf(rule[2]));
          const fifth = Math.ceil(to.getUTCDate() / 7);
          const lastWeek = new Date(to.getTime() + 7 * DAY).getUTCMonth() !== to.getUTCMonth();
          const n = fifth === 5 || (parts.get("BYDAY")!.startsWith("-1") && lastWeek) ? -1 : fifth;
          parts.set("BYDAY", `${n}${DAYS[to.getUTCDay()]}`);
          pick = (month) => nthWeekday(month, n, to.getUTCDay());
        } else {
          if (by.length) {
            if (Number(parts.get("BYMONTHDAY")) < 0) return null;
            parts.set("BYMONTHDAY", String(to.getUTCDate()));
          }
          const monthDay = (date: number) => (month: string) => {
            const d = iso(day(`${month}-01`) + (date - 1) * DAY);
            return d.startsWith(month) ? d : null;
          };
          wasInMonth = monthDay(new Date(day(was)).getUTCDate());
          pick = monthDay(to.getUTCDate());
        }
        const first = pick(was.slice(0, 7));
        if (!first) return null; // the first month has no such day: the series would start somewhere else
        inMonth = pick;
        start = first;
        delta = Math.round((day(start) - day(was)) / DAY);
      } else if (by.length) return null;
    }
    const until = parts.get("UNTIL");
    if (until) {
      const old = dayIn(until);
      let end = iso(day(old) + delta * DAY);
      // Monthly: the last month may move the other way from the first; if the series reached it, it still does.
      if (inMonth) {
        const last = wasInMonth(old.slice(0, 7));
        const next = inMonth(old.slice(0, 7));
        if (last && old >= last && next && next > end) end = next;
      }
      // Timed: the end of that day in the series' zone, so a later hour never drops the last occurrence.
      parts.set("UNTIL", allDay ? basic(end) : `${basic(zonedToUtc(`${end}T23:59`, zone)!.toISOString()).slice(0, 15)}Z`);
    }
    out.push(`RRULE:${[...parts].map(([k, v]) => `${k}=${v}`).join(";")}`);
  }
  for (const line of lines.filter((l) => !l.startsWith("RRULE:"))) {
    const m = /^EXDATE(?:;[^:]*)?:(.+)$/.exec(line);
    if (!m) return null;
    const dates = m[1].split(",").flatMap((v) => {
      const old = dayIn(v);
      // Monthly: the removed date is the new rule's date in its own month, which is not "so many days later".
      const next = inMonth ? inMonth(old.slice(0, 7)) : iso(day(old) + delta * DAY);
      return next ? [exValue(next, now)] : [];
    });
    if (dates.length) out.push(exLine(dates, allDay, zone));
  }
  return { lines: out, start };
}

/** The nth (-1: last) `weekday` of the month "YYYY-MM". */
function nthWeekday(month: string, n: number, weekday: number): string {
  const first = new Date(day(`${month}-01`));
  if (n > 0) return iso(first.getTime() + (((weekday - first.getUTCDay() + 7) % 7) + (n - 1) * 7) * DAY);
  let t = Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0);
  while (new Date(t).getUTCDay() !== weekday) t -= DAY;
  return iso(t);
}

/** One EXDATE value: the date, with the series' start time when it is timed. */
export const exValue = (date: string, start: string) => (start.length === 10 ? basic(date) : `${basic(date)}T${basic(start.slice(11, 19)).padEnd(6, "0")}`);
export const exLine = (values: string[], allDay: boolean, zone: string) => `EXDATE;${allDay ? "VALUE=DATE" : `TZID=${zone}`}:${values.join(",")}`;
