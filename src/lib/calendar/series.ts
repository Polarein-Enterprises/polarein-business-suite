/* A series' RRULE/EXDATE lines after "All events" was moved to another day or time, so they agree with the new start. Pure. */
import { zonedToUtc } from "../reminders";

const DAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
const DAY = 86_400_000;
const day = (s: string) => Date.parse(`${s.slice(0, 10)}T00:00:00Z`);
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const basic = (s: string) => s.replace(/[-:]/g, "");

/**
 * `was`/`now`: the series' first start before and after, as a date or a wall time in `zone`. `moved`: the new date of the
 * occurrence the person moved (monthly rules follow it). Returns the lines and the series' first date, or null when the
 * rule can't be moved without guessing.
 */
export function moveSeries(lines: string[], was: string, now: string, moved: string, zone: string): { lines: string[]; start: string } | null {
  const allDay = now.length === 10;
  let delta = Math.round((day(now) - day(was)) / DAY);
  let start = now.slice(0, 10);
  const out: string[] = [];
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
      } else if (freq === "MONTHLY" && (only("BYMONTHDAY") || only("BYDAY"))) {
        const to = new Date(day(moved));
        const month = `${was.slice(0, 7)}-01`;
        if (only("BYMONTHDAY")) {
          if (Number(parts.get("BYMONTHDAY")) < 0) return null;
          parts.set("BYMONTHDAY", String(to.getUTCDate()));
          start = iso(day(month) + (to.getUTCDate() - 1) * DAY);
        } else {
          const m = /^([+-]?\d)([A-Z]{2})$/.exec(parts.get("BYDAY")!);
          if (!m) return null;
          const fifth = Math.ceil(to.getUTCDate() / 7);
          const lastWeek = new Date(to.getTime() + 7 * DAY).getUTCMonth() !== to.getUTCMonth();
          const n = fifth === 5 || (m[1] === "-1" && lastWeek) ? -1 : fifth;
          parts.set("BYDAY", `${n}${DAYS[to.getUTCDay()]}`);
          const first = new Date(day(month));
          const nextMonth = Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 1);
          start = iso(n === -1 ? nextDayBefore(nextMonth, to.getUTCDay()) : first.getTime() + (((to.getUTCDay() - first.getUTCDay() + 7) % 7) + (n - 1) * 7) * DAY);
        }
        delta = Math.round((day(start) - day(was)) / DAY);
      } else if (by.length) return null;
    }
    const until = parts.get("UNTIL");
    if (until) {
      const end = iso(Date.parse(`${until.slice(0, 4)}-${until.slice(4, 6)}-${until.slice(6, 8)}T00:00:00Z`) + delta * DAY);
      // Timed: the end of that day in the series' zone, so a later hour never drops the last occurrence.
      parts.set("UNTIL", allDay ? basic(end) : `${basic(zonedToUtc(`${end}T23:59`, zone)!.toISOString()).slice(0, 15)}Z`);
    }
    out.push(`RRULE:${[...parts].map(([k, v]) => `${k}=${v}`).join(";")}`);
  }
  for (const line of lines.filter((l) => !l.startsWith("RRULE:"))) {
    const m = /^EXDATE(?:;[^:]*)?:(.+)$/.exec(line);
    if (!m) return null;
    const dates = m[1].split(",").map((v) => {
      // A UTC value names a day in the series' zone.
      const local = v.endsWith("Z") ? new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(Date.parse(v.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, "$1-$2-$3T$4:$5:$6Z"))) : `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}`;
      return exValue(iso(day(local) + delta * DAY), now);
    });
    out.push(exLine(dates, allDay, zone));
  }
  return { lines: out, start };
}

/** The last `weekday` before `before` (midnight UTC ms). */
function nextDayBefore(before: number, weekday: number): number {
  let t = before - DAY;
  while (new Date(t).getUTCDay() !== weekday) t -= DAY;
  return t;
}

/** One EXDATE value: the date, with the series' start time when it is timed. */
export const exValue = (date: string, start: string) => (start.length === 10 ? basic(date) : `${basic(date)}T${basic(start.slice(11, 19)).padEnd(6, "0")}`);
export const exLine = (values: string[], allDay: boolean, zone: string) => `EXDATE;${allDay ? "VALUE=DATE" : `TZID=${zone}`}:${values.join(",")}`;
