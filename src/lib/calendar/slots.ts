/*
 * 7.4 CA-4 logic 10: "Find a time". Pure core of findFreeSlots: from a day, 7 days ahead, never in the past, 15-minute steps,
 * up to 5 slots where nobody is busy and everyone is inside working hours, earliest first. A person whose busy blocks are
 * unknown (Google shares nothing) never blocks a slot; their working hours still apply when they are an app user.
 */

export type Busy = { start: number; end: number }; // epoch ms, end exclusive
export type DayHours = { isWorking: boolean; start: string; end: string }; // "HH:MM" in the person's own zone
export type WeekHours = Record<number, DayHours>; // 0 Sunday to 6 Saturday
export type SlotPerson = { busy: Busy[] | null; hours: WeekHours; timeZone: string };

export const DEFAULT_HOURS: DayHours = { isWorking: true, start: "10:00", end: "18:30" };
/** Monday to Friday 10:00–18:30, the default for people without saved hours (weekend off). */
export const defaultWeek = (): WeekHours => Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, d === 0 || d === 6 ? { ...DEFAULT_HOURS, isWorking: false } : DEFAULT_HOURS]));

export const STEP_MIN = 15;
export const SLOT_DAYS = 7;
export const MAX_SLOTS = 5;

const fmts = new Map<string, Intl.DateTimeFormat>();
function localMinute(ms: number, tz: string): { weekday: number; minutes: number; day: string } {
  let f = fmts.get(tz);
  if (!f) fmts.set(tz, (f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", weekday: "short", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })));
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { weekday: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday), minutes: +p.hour * 60 + +p.minute, day: `${p.year}-${p.month}-${p.day}` };
}
const mins = (t: string) => +t.slice(0, 2) * 60 + +t.slice(3, 5);

function inHours(p: SlotPerson, s: number, e: number): boolean {
  const a = localMinute(s, p.timeZone);
  const b = localMinute(e - 1, p.timeZone); // last minute inside the slot
  if (a.day !== b.day) return false;
  const h = p.hours[a.weekday];
  return Boolean(h?.isWorking) && a.minutes >= mins(h.start) && b.minutes < mins(h.end);
}

/** `from` is the first instant to look at; slots start at 15-minute marks, never before `now`. */
export function findFreeSlots(o: { from: number; durationMin: number; people: SlotPerson[]; now?: number; days?: number; limit?: number }): { start: number; end: number }[] {
  const step = STEP_MIN * 60_000;
  const len = o.durationMin * 60_000;
  const first = Math.ceil(Math.max(o.from, o.now ?? Date.now()) / step) * step;
  const last = o.from + (o.days ?? SLOT_DAYS) * 86_400_000;
  const out: { start: number; end: number }[] = [];
  for (let s = first; s < last && out.length < (o.limit ?? MAX_SLOTS); s += step) {
    const e = s + len;
    if (o.people.every((p) => inHours(p, s, e) && !(p.busy ?? []).some((b) => b.start < e && b.end > s))) out.push({ start: s, end: e });
  }
  return out;
}
