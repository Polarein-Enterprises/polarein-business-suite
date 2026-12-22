/*
 * 7.8 GP-13: dates and times on the calendar screens. The calendar's own zone and week start (calendar preferences) keep winning:
 * the person's general time zone is dropped, and only their date and time format (with language and digits) is taken.
 */
import { useMemo } from "react";
import { useUserLocale } from "@/i18n/user-locale";
import type { UserLocale } from "@/lib/format";

export const withoutZone = ({ timeZone: _ignored, ...loc }: UserLocale): UserLocale => loc;
export const useCalendarLocale = () => {
  const loc = useUserLocale();
  return useMemo(() => withoutZone(loc), [loc]);
};
/** The calendar screens format as en-GB, in the zone given (dates without a time: UTC). */
export const gb = (timeZone = "UTC") => ({ locale: "en-GB", timeZone });
