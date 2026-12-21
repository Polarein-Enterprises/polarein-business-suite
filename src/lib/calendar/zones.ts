/* 7.4 time zone helpers (CA-10): labels, conversions between named zones, the day an item sits on. Pure; DST comes from the IANA names. */
import { zonedToUtc } from "../reminders";

const parts = (at: Date, tz: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", ...o }).formatToParts(at);

/** The zone's offset from UTC at `at`, in minutes (Kathmandu +345, Kolkata +330). */
export function offsetMinutes(tz: string, at: Date): number {
  const p = Object.fromEntries(parts(at, tz, { year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return Math.round((asUtc - Math.floor(at.getTime() / 1000) * 1000) / 60000);
}

/** "+5:30", "-8:00", "+0:00". */
export function offsetText(min: number): string {
  const a = Math.abs(min);
  return `${min < 0 ? "-" : "+"}${Math.floor(a / 60)}:${String(a % 60).padStart(2, "0")}`;
}

/** "IST +5:30": the zone's short name (when it has one) and its offset at `at`. Zones without a short name read "GMT +5:45". */
export function zoneLabel(tz: string, at: Date = new Date()): string {
  let abbr = "GMT";
  for (const loc of ["en-US", "en-GB", "en-IN"]) {
    const n = new Intl.DateTimeFormat(loc, { timeZone: tz, timeZoneName: "short" }).formatToParts(at).find((x) => x.type === "timeZoneName")?.value;
    if (n && /^[A-Z]{2,5}$/.test(n)) {
      abbr = n;
      break;
    }
  }
  return `${abbr} ${offsetText(offsetMinutes(tz, at))}`;
}

/** The date ("2026-12-21") and time ("09:30") an instant has on the wall in `tz`. */
export function wallIn(instant: Date, tz: string): { date: string; time: string } {
  const p = Object.fromEntries(parts(instant, tz, { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

/** A wall time in one zone as the wall time in another: ("2026-12-21T15:00", Kolkata, London) is "2026-12-21T09:30". Null for a malformed input. */
export function convertWall(local: string, from: string, to: string): string | null {
  const at = zonedToUtc(local, from);
  if (!at) return null;
  const w = wallIn(at, to);
  return `${w.date}T${w.time}`;
}

/** The day an item is drawn on: an all-day item keeps its own date in every zone; a timed one lands on the day it has in `tz`. */
export function itemDay(item: { start: string; allDay: boolean }, tz: string): string {
  return item.allDay ? item.start.slice(0, 10) : wallIn(new Date(item.start), tz).date;
}

/** A grid range string (an instant with offset, or a bare date) as a UTC instant ISO string, a bare date meaning midnight in `tz`. */
export function toInstant(s: string, tz: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return (zonedToUtc(s, tz) ?? new Date(s)).toISOString();
  return new Date(s).toISOString();
}
