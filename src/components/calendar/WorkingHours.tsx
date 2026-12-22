"use client";

/*
 * 7.4 CA-4 settings: working hours per weekday (used by Find a time) and the defaults for new events (Meet on, length, calendar).
 * Mounted by the Calendar settings page. Saves on change.
 */
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { Input, selectClass } from "@/components/ui/Input";
import { Switch } from "@/components/ui/Switch";
import { ServiceLogo } from "@/components/ui/ServiceLogo";
import { defaultWeek, type WeekHours } from "@/lib/calendar/slots";
import { getCalendarEventDefaults, getCalendarWorkingHours, setCalendarEventDefaults, setCalendarWorkingHours } from "@/server/calendar-event-actions";
import type { EventDefaults } from "@/server/calendar/freebusy";

const ORDER = [1, 2, 3, 4, 5, 6, 0];
const LENGTHS = [15, 30, 45, 60, 90, 120];

export function WorkingHours() {
  const t = useTranslations("calendar.hours");
  const [week, setWeek] = useState<WeekHours>(defaultWeek);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    getCalendarWorkingHours().then((r) => (r.ok ? setWeek(r.data) : setError(r.error)));
  }, []);
  const save = async (weekday: number, next: WeekHours[number]) => {
    const was = week;
    setWeek({ ...week, [weekday]: next });
    setError(null);
    const r = await setCalendarWorkingHours([{ weekday, isWorking: next.isWorking, start: next.start, end: next.end }]);
    if (!r.ok) (setWeek(was), setError(r.error));
  };
  return (
    <section aria-labelledby="wh-h" className="flex flex-col gap-2">
      <h3 id="wh-h" className="text-sm font-semibold text-ink">{t("title")}</h3>
      <ul className="flex flex-col gap-1">
        {ORDER.map((d) => {
          const h = week[d];
          const day = t(`weekday.${d}`);
          return (
            <li key={d} className="flex min-h-9 flex-wrap items-center gap-x-3 gap-y-1">
              <label className="flex w-36 items-center gap-2.5 text-sm text-ink">
                <Switch checked={h.isWorking} aria-label={t("working", { day })} onChange={(e) => save(d, { ...h, isWorking: e.target.checked })} />
                {day}
              </label>
              {h.isWorking ? (
                <span className="flex items-center gap-2 max-sm:pl-12">
                  <Input aria-label={t("starts", { day })} type="time" step={900} value={h.start} className="num w-28" onChange={(e) => e.target.value && save(d, { ...h, start: e.target.value })} />
                  <span className="text-ink-3">{t("to")}</span>
                  <Input aria-label={t("ends", { day })} type="time" step={900} value={h.end} className="num w-28" onChange={(e) => e.target.value && save(d, { ...h, end: e.target.value })} />
                </span>
              ) : null}
            </li>
          );
        })}
      </ul>
      {error ? <p role="alert" className="text-sm text-danger-ink">{error}</p> : null}
    </section>
  );
}

export function EventDefaultsForm() {
  const t = useTranslations("calendar.hours");
  const [d, setD] = useState<EventDefaults | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    getCalendarEventDefaults().then((r) => (r.ok ? setD(r.data) : setError(r.error)));
  }, []);
  const save = async (patch: Parameters<typeof setCalendarEventDefaults>[0]) => {
    const r = await setCalendarEventDefaults(patch);
    if (r.ok) (setD(r.data), setError(null));
    else setError(r.error);
  };
  if (!d) return error ? <p role="alert" className="text-sm text-danger-ink">{error}</p> : <div className="h-20 animate-pulse rounded-md bg-surface" aria-hidden />;
  return (
    <section aria-labelledby="ed-h" className="flex flex-col gap-3">
      <h3 id="ed-h" className="text-sm font-semibold text-ink">{t("newEvents")}</h3>
      <label className="flex items-center gap-2.5 text-sm text-ink">
        <Switch checked={d.addMeet} onChange={(e) => save({ defaultAddMeet: e.target.checked })} />
        <ServiceLogo id="google_meet" size={20} decorative />
        {t("addMeet")}
      </label>
      <label className="flex items-center gap-3 text-sm text-ink">
        <span className="w-36">{t("length")}</span>
        <select value={d.durationMin} onChange={(e) => save({ defaultDurationMin: Number(e.target.value) as 15 })} className={`${selectClass} max-w-40`}>
          {LENGTHS.map((n) => <option key={n} value={n}>{t("minutes", { count: n })}</option>)}
        </select>
      </label>
      <label className="flex items-center gap-3 text-sm text-ink">
        <span className="w-36">{t("calendar")}</span>
        <select value={d.calendarId ?? ""} onChange={(e) => save({ defaultEventCalendarId: e.target.value })} className={`${selectClass} max-w-64`}>
          {d.calendars.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </label>
      {error ? <p role="alert" className="text-sm text-danger-ink">{error}</p> : null}
    </section>
  );
}
