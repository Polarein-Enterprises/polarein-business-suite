import { formatDate } from "@/lib/format";
import { ENGLISH, type Words } from "../words";

/* Meetings list grouping (spec List logic): Today, Yesterday, This week (from Monday), then by month, in the workspace time zone. */

/** "2026-12-15" for the day `at` falls on in `timeZone`. */
export const dayKey = (at: Date, timeZone: string) => new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);

export function groupLabel(heldAt: Date, timeZone: string, now = new Date(), words: Words = ENGLISH): string {
  const today = dayKey(now, timeZone);
  const diff = Math.round((Date.parse(today) - Date.parse(dayKey(heldAt, timeZone))) / 86_400_000);
  if (diff <= 0) return words.t("today");
  if (diff === 1) return words.t("yesterday");
  const weekday = (new Date(today).getUTCDay() + 6) % 7; // Monday 0
  if (diff <= weekday) return words.t("thisWeek");
  const sameYear = today.slice(0, 4) === dayKey(heldAt, timeZone).slice(0, 4);
  return formatDate(heldAt, words.loc, { locale: "en-GB", timeZone }, { month: "long", ...(sameYear ? {} : { year: "numeric" }) });
}

/** "42 min", "1 h 5 min"; null for nothing recorded. */
export function duration(ms: number, words: Words = ENGLISH): string | null {
  const min = Math.round(ms / 60_000);
  if (ms <= 0) return null;
  if (min < 1) return words.t("underMinute");
  const hours = Math.floor(min / 60);
  return min < 60 ? words.t("minutes", { min }) : min % 60 ? words.t("hoursMinutes", { hours, min: min % 60 }) : words.t("hours", { hours });
}
