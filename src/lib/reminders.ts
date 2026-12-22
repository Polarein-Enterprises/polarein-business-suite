/*
 * 4C reminders, the pure part (runs in the browser, the collab process and tests):
 * - parseRemind: the text after "@remind" ("in 10 min", "tomorrow 9am", "2026-12-20 14:30") as a local time;
 * - zonedToUtc / propRemindAt: when a date property's reminder fires, in the workspace time zone;
 * - isDue / notificationSource / initialSent: the rules server/reminders.ts applies in SQL, kept here so they're tested.
 */

/** A reminder set more than this far in the past is stored as already sent, so it never fires late. */
export const GRACE_MS = 5 * 60_000;
/** Date-only properties remind at 9:00 local, as Notion does. */
export const DAY_TIME = "09:00";

/** Offsets (minutes before the event) a date property can remind at; date-only columns use the day-based ones. */
export const DATE_OFFSETS: { min: number; label: string; timed: boolean }[] = [
  { min: 0, label: "On day of event (9:00 AM)", timed: false },
  { min: 1440, label: "1 day before (9:00 AM)", timed: false },
  { min: 2880, label: "2 days before (9:00 AM)", timed: false },
  { min: 10080, label: "1 week before (9:00 AM)", timed: false },
  { min: 0, label: "At time of event", timed: true },
  { min: 5, label: "5 minutes before", timed: true },
  { min: 15, label: "15 minutes before", timed: true },
  { min: 60, label: "1 hour before", timed: true },
  { min: 1440, label: "1 day before", timed: true },
  { min: 2880, label: "2 days before", timed: true },
];

/** The offset of `tz` from UTC at instant `t`, in ms (positive east of Greenwich). */
function tzOffset(t: number, tz: string) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
      .formatToParts(new Date(t))
      .map((x) => [x.type, Number(x.value)]),
  );
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(t / 1000) * 1000;
}

/** "2026-12-15T09:00" (wall-clock time in `tz`) as a UTC instant. A time skipped by DST moves forward. */
export function zonedToUtc(local: string, tz: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/.exec(local);
  if (!m) return null;
  const guess = Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0));
  const t1 = guess - tzOffset(guess, tz);
  const off2 = tzOffset(t1, tz);
  const t2 = guess - off2;
  if (t2 === t1 || tzOffset(t2, tz) === off2) return new Date(t2); // DST changed between guess and answer: the second offset is right
  return new Date(Math.max(t1, t2)); // a wall time skipped by DST: the later instant
}

/** When a date property's reminder fires: the start of the value ("2026-12-15" or "2026-12-15T14:00", optionally "/end"), minus the offset. */
export function propRemindAt(value: unknown, offsetMin: number, tz: string): Date | null {
  if (typeof value !== "string") return null;
  const start = value.split("/")[0];
  const at = zonedToUtc(start.length === 10 ? `${start}T${DAY_TIME}` : start, tz);
  return at && new Date(at.getTime() - offsetMin * 60_000);
}

export type ReminderState = { id: string; remindAt: Date; sentAt: Date | null };

/** Due: not sent and its time has come. server/reminders.ts claims these with one UPDATE … RETURNING, so each fires once. */
export const isDue = (r: ReminderState, now: Date) => !r.sentAt && r.remindAt.getTime() <= now.getTime();

/** The notification's de-dupe key: one per reminder per time, so a re-armed (moved) reminder can fire again. */
export const notificationSource = (r: Pick<ReminderState, "id" | "remindAt">) => `remind:${r.id}:${r.remindAt.getTime()}`;

/** sent_at for a reminder being (re)armed: already "sent" if its time is well past, so old dates never notify. */
export const initialSent = (remindAt: Date, now: Date) => (remindAt.getTime() < now.getTime() - GRACE_MS ? now : null);

/**
 * The text typed after "@remind", in the local time zone of `now`. Returns null when it isn't a time.
 * Understands: "in 5 min", "in 2 hours", "in 3 days", "today 5pm", "tomorrow at 9:30", "14:30", "5 pm",
 * "2026-12-20", "2026-12-20 14:30". A bare time already past today means tomorrow; a bare day means 9:00 AM.
 */
export function parseRemind(text: string, now: Date): Date | null {
  const s = text.trim().toLowerCase().replace(/\s+/g, " ");
  if (!s) return null;
  const rel = /^in (\d{1,4}) ?(m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days|w|week|weeks)$/.exec(s);
  if (rel) {
    const unit = { m: 60_000, h: 3600_000, d: 86400_000, w: 604800_000 }[rel[2][0] as "m" | "h" | "d" | "w"];
    return new Date(now.getTime() + Number(rel[1]) * unit);
  }
  const m = /^(?:(today|tomorrow|tmrw|\d{4}-\d{2}-\d{2}))?(?: ?(?:at )?(\d{1,2})(?::(\d{2}))? ?(am|pm)?)?$/.exec(s);
  if (!m || (!m[1] && !m[2])) return null;
  let h = m[2] ? Number(m[2]) : 9;
  const min = m[3] ? Number(m[3]) : 0;
  if (m[4]) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (m[4] === "pm" ? 12 : 0);
  }
  if (h > 23 || min > 59) return null;
  let d: Date;
  if (m[1] && /^\d/.test(m[1])) {
    const [y, mo, day] = m[1].split("-").map(Number);
    d = new Date(y, mo - 1, day, h, min);
    if (d.getMonth() !== mo - 1) return null; // 2026-02-31
  } else {
    d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + (m[1] && m[1] !== "today" ? 1 : 0), h, min);
    if (!m[1] && d.getTime() <= now.getTime()) d.setDate(d.getDate() + 1);
  }
  return d;
}

/** "Today 9:00 AM", "Tomorrow 5:30 PM", "Dec 20 9:00 AM" (or with the year when it isn't this year), in local time. */
export function remindLabel(iso: string, now = new Date(), t?: (key: "pickTime" | "today" | "tomorrow" | "yesterday") => string) {
  const d = new Date(iso);
  if (!iso || Number.isNaN(d.getTime())) return t ? t("pickTime") : "Pick a time";
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(d) - day(now)) / 86400_000);
  const date = diff === 0 ? (t ? t("today") : "Today") : diff === 1 ? (t ? t("tomorrow") : "Tomorrow") : diff === -1 ? (t ? t("yesterday") : "Yesterday") : d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: d.getFullYear() === now.getFullYear() ? undefined : "numeric" });
  return `${date} ${d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
}
