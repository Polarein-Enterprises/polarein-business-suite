/*
 * 7.3 Meetings home: which section a meeting belongs in (Live now, Today, Upcoming, Recent), the status chip, when a
 * Join button shows, and the day headers. Pure, in the workspace time zone, so it is unit-tested (sections.test.ts).
 */
import { formatDate, formatTime, type UserLocale } from "@/lib/format";
import { ENGLISH, type Words } from "../words";
import { dayKey } from "./group";

export type Row = {
  id: string;
  status: string;
  heldAt: string;
  scheduledEnd: string | null;
  summaryStatus: string;
  joinUrl: string | null;
  recordedMs: number;
};
export type Tone = "live" | "info" | "success" | "warning" | "danger" | "neutral";

/** Minutes before the start that Join appears; after the planned end (or an hour when none is set) it goes. */
export const JOIN_LEAD_MIN = 15;
const DEFAULT_LEN_MS = 60 * 60_000;

const startOf = (m: Row) => Date.parse(m.heldAt);
const endOf = (m: Row) => (m.scheduledEnd ? Date.parse(m.scheduledEnd) : startOf(m) + DEFAULT_LEN_MS);

/** The one chip a row shows: Scheduled, Live, Paused, Ended, Summary pending, Cancelled ... */
export function statusChip(m: Row, now = new Date(), words: Words = ENGLISH): { label: string; tone: Tone } {
  switch (m.status) {
    case "recording":
      return { label: words.t("live"), tone: "live" };
    case "paused":
      return { label: words.t("paused"), tone: "warning" };
    case "scheduled":
      return endOf(m) < now.getTime() ? { label: words.t("notHeld"), tone: "neutral" } : { label: words.t("scheduled"), tone: "info" };
    case "cancelled":
      return { label: words.t("cancelled"), tone: "neutral" };
    case "processing":
      return { label: words.t("processing"), tone: "info" };
    case "failed":
      return { label: words.t("failed"), tone: "danger" };
    case "not_recorded":
      return { label: words.t("notRecorded"), tone: "neutral" };
    default:
      if (m.summaryStatus === "queued" || m.summaryStatus === "running") return { label: words.t("summaryPending"), tone: "warning" };
      if (m.summaryStatus === "failed") return { label: words.t("summaryFailed"), tone: "danger" };
      return { label: words.t("ended"), tone: "success" };
  }
}

/** "Starts in 6 min" for a planned meeting that begins within the hour; null otherwise. */
export function startsIn(m: Row, now = new Date(), words: Words = ENGLISH): string | null {
  if (m.status !== "scheduled") return null;
  const min = Math.ceil((startOf(m) - now.getTime()) / 60_000);
  return min > 0 && min <= 60 ? words.t("startsIn", { min }) : null;
}

/** Join shows for a live meeting, and for a planned one from 15 minutes before it starts until it should be over. */
export function canJoin(m: Row, now = new Date()): boolean {
  if (!m.joinUrl) return false;
  if (m.status === "recording" || m.status === "paused") return true;
  if (m.status !== "scheduled") return false;
  return now.getTime() >= startOf(m) - JOIN_LEAD_MIN * 60_000 && now.getTime() <= endOf(m);
}

/** "Today", "Tomorrow", "Yesterday", else "Mon 14 Dec" (with the year when it isn't this one). */
export function dayLabel(at: Date, timeZone: string, now = new Date(), words: Words = ENGLISH): string {
  const today = dayKey(now, timeZone);
  const key = dayKey(at, timeZone);
  const diff = Math.round((Date.parse(key) - Date.parse(today)) / 86_400_000);
  if (diff === 0) return words.t("today");
  if (diff === 1) return words.t("tomorrow");
  if (diff === -1) return words.t("yesterday");
  const sameYear = today.slice(0, 4) === key.slice(0, 4);
  const f = (o: Intl.DateTimeFormatOptions) => formatDate(at, words.loc, { locale: "en-GB", timeZone }, o);
  return `${f({ weekday: "short" })} ${f({ day: "numeric", month: "short", ...(sameYear ? {} : { year: "numeric" }) })}`;
}

export type Sections<T extends Row> = { live: T[]; today: T[]; upcoming: T[]; past: { label: string; items: T[] }[] };

/**
 * Splits meetings (any mix, duplicates by id dropped) into the home's sections. Planned (and cancelled) meetings on today's date or
 * later go to Today and Upcoming, soonest first; planned ones on an earlier day sit in Recent as "Not held".
 * Recent is newest first, grouped by day.
 */
export function splitSections<T extends Row>(items: T[], timeZone: string, now = new Date(), words: Words = ENGLISH): Sections<T> {
  const seen = new Set<string>();
  const today = dayKey(now, timeZone);
  const out: Sections<T> = { live: [], today: [], upcoming: [], past: [] };
  const past: T[] = [];
  for (const m of items) {
    if (seen.has(m.id)) continue;
    seen.add(m.id);
    const day = dayKey(new Date(m.heldAt), timeZone);
    if (m.status === "recording" || m.status === "paused") out.live.push(m);
    else if ((m.status === "scheduled" || m.status === "cancelled") && day === today) out.today.push(m);
    else if ((m.status === "scheduled" || m.status === "cancelled") && day > today) out.upcoming.push(m);
    else past.push(m);
  }
  const asc = (a: T, b: T) => startOf(a) - startOf(b) || a.id.localeCompare(b.id);
  out.live.sort(asc);
  out.today.sort(asc);
  out.upcoming.sort(asc);
  past.sort((a, b) => startOf(b) - startOf(a) || b.id.localeCompare(a.id));
  for (const m of past) {
    const label = dayLabel(new Date(m.heldAt), timeZone, now, words);
    if (out.past.at(-1)?.label === label) out.past.at(-1)!.items.push(m);
    else out.past.push({ label, items: [m] });
  }
  return out;
}

/** Groups already-sorted planned meetings by day for the Upcoming section. */
export function groupByDay<T extends Row>(items: T[], timeZone: string, now = new Date(), words: Words = ENGLISH): { label: string; items: T[] }[] {
  const out: { label: string; items: T[] }[] = [];
  for (const m of items) {
    const label = dayLabel(new Date(m.heldAt), timeZone, now, words);
    if (out.at(-1)?.label === label) out.at(-1)!.items.push(m);
    else out.push({ label, items: [m] });
  }
  return out;
}

/** "10:00 – 10:45 · 45 min" for a planned meeting, "10:02 · 42 min" for a held one, "10:02" when nothing was recorded. */
export function timeText(m: Row, timeZone: string, words: Words = ENGLISH): string {
  const t = (d: Date) => formatTime(d, words.loc, { locale: "en-GB", timeZone }, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const start = new Date(m.heldAt);
  const mins = (ms: number) => {
    const n = Math.round(ms / 60_000);
    const hours = Math.floor(n / 60);
    return n < 1 ? null : n < 60 ? words.t("minutes", { min: n }) : n % 60 ? words.t("hoursMinutes", { hours, min: n % 60 }) : words.t("hours", { hours });
  };
  if (m.status === "scheduled" || m.status === "cancelled") {
    if (!m.scheduledEnd) return t(start);
    const len = mins(Date.parse(m.scheduledEnd) - start.getTime());
    return `${t(start)} – ${t(new Date(m.scheduledEnd))}${len ? ` · ${len}` : ""}`;
  }
  const len = m.recordedMs > 0 ? mins(m.recordedMs) : null;
  return len ? `${t(start)} · ${len}` : t(start);
}

/** "6 Dec", the day a meeting's lists and titles show. */
export const shortDate = (at: Date | string, timeZone: string, loc: UserLocale) => formatDate(at, loc, { locale: "en-GB", timeZone }, { day: "numeric", month: "short" });

/** The meeting's title, or "Untitled meeting, 6 Dec" (displayTitle of lib/meetings/templates, in the person's words). */
export const meetingTitle = (title: string, heldAt: Date, timeZone: string, words: Words) => title.trim() || words.t("untitledDated", { date: shortDate(heldAt, timeZone, words.loc) });

/** Wall time in a zone to UTC: "2026-12-16", "14:30", "Asia/Kolkata" → the instant. Null for a bad date or time. */
export function zonedToUtc(date: string, time: string, timeZone: string): Date | null {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const t = /^(\d{2}):(\d{2})$/.exec(time);
  if (!d || !t) return null;
  const wall = Date.UTC(+d[1], +d[2] - 1, +d[3], +t[1], +t[2]);
  const offsetAt = (ms: number) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }).formatToParts(new Date(ms)).map((x) => [x.type, +x.value]));
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
  };
  let guess = wall - offsetAt(wall);
  guess = wall - offsetAt(guess); // once more across a daylight-saving edge
  const r = new Date(guess);
  return Number.isNaN(r.getTime()) ? null : r;
}
