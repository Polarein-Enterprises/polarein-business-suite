"use client";

/*
 * 7.4 CA-4 New event / Edit event dialog: title, date and time (15-minute steps, End follows Start), guests with busy markers,
 * Find a time, Meet, place, notes, repeat, calendar. A fresh client request id per opening is the Google event id, so Save twice
 * is one event. On a Google error the dialog stays open with the input. EventForm is shared with the drawer's Edit.
 */
import { useTranslations } from "next-intl";
import { formatDateTime, type UserLocale } from "@/lib/format";
import { gb, useCalendarLocale } from "./formats";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Field, Input, Textarea, selectClass } from "@/components/ui/Input";
import { Segmented } from "@/components/ui/Segmented";
import { ServiceLogo } from "@/components/ui/ServiceLogo";
import { Switch } from "@/components/ui/Switch";
import { IconAtRisk } from "@/components/ui/icons";
import type { NewItemDraft } from "@/lib/calendar/contracts";
import { newRequestId, wallTime } from "@/lib/calendar/event-body";
import { REPEATS, type Repeat } from "@/lib/calendar/repeat";
import { zonedToUtc } from "@/lib/reminders";
import { createCalendarEvent, findCalendarFreeSlots, getCalendarEvent, getCalendarEventDefaults, getCalendarFreeBusy, updateCalendarEvent } from "@/server/calendar-event-actions";
import type { EventView } from "@/server/calendar/events";
import type { EventDefaults } from "@/server/calendar/freebusy";
import { GuestsBox, type GuestInfo, type Marker } from "./GuestsBox";

const DAY = 86_400_000;
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

type Init = { title: string; allDay: boolean; sDate: string; sTime: string; eDate: string; eTime: string; guests: GuestInfo[]; meet: boolean; location: string; notes: string };

/** Form values from a draft (instants, or dates for all-day with end exclusive) or an existing event. */
function initOf(src: { title: string; start: string; end: string; allDay: boolean; guests?: GuestInfo[]; location?: string | null; description?: string | null; meet?: boolean }, tz: string): Init {
  const base = { title: src.title, allDay: src.allDay, guests: src.guests ?? [], meet: src.meet ?? false, location: src.location ?? "", notes: src.description ?? "" };
  if (src.allDay) {
    const last = src.end > src.start ? addDays(src.end, -1) : src.start;
    return { ...base, sDate: src.start, sTime: "10:00", eDate: last, eTime: "11:00" };
  }
  const s = wallTime(src.start, tz);
  const e = wallTime(src.end, tz);
  return { ...base, sDate: s.slice(0, 10), sTime: s.slice(11, 16), eDate: e.slice(0, 10), eTime: e.slice(11, 16) };
}

const instant = (d: string, t: string, tz: string) => zonedToUtc(`${d}T${t}`, tz);
const fmtSlot = (iso: string, loc: UserLocale, tz: string) => formatDateTime(new Date(iso), loc, gb(tz), { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

export function EventDialog({ draft, timeZone, onClose, onSaved }: { draft: NewItemDraft | null; timeZone: string; onClose: () => void; onSaved: () => void }) {
  const t = useTranslations("calendar.eventDialog");
  return (
    <Dialog open={draft !== null} onOpenChange={(o) => !o && onClose()} title={t("new")} className="max-w-xl">
      {draft ? <EventForm key={`${draft.start}|${draft.end}|${draft.title}`} mode={{ kind: "new", draft }} timeZone={timeZone} onSaved={onSaved} /> : null}
    </Dialog>
  );
}

export type FormMode = { kind: "new"; draft: NewItemDraft } | { kind: "edit"; event: EventView };

export function EventForm({ mode, timeZone, onSaved }: { mode: FormMode; timeZone: string; onSaved: (e?: EventView) => void }) {
  const edit = mode.kind === "edit" ? mode.event : null;
  const t = useTranslations("calendar.eventDialog");
  const tCommon = useTranslations("calendar.common");
  const tRepeat = useTranslations("labels.repeat");
  const loc = useCalendarLocale();
  const tz = timeZone; // the person's zone; the event keeps its own zone name in Google
  const requestId = useMemo(() => newRequestId(), []);
  const [orig, setOrig] = useState(edit);
  const first = useMemo(() => initOf(mode.kind === "new" ? mode.draft : { title: mode.event.title, start: mode.event.start, end: mode.event.end, allDay: mode.event.allDay, guests: mode.event.guests.filter((g) => !g.organizer).map((g) => ({ email: g.email, name: g.name, outside: false })), location: mode.event.location, description: mode.event.description, meet: Boolean(mode.event.conferenceUrl) }, tz), []); // eslint-disable-line react-hooks/exhaustive-deps
  const [f, setF] = useState(first);
  const set = <K extends keyof Init>(k: K, v: Init[K]) => setF((p) => ({ ...p, [k]: v }));
  const [repeat, setRepeat] = useState<Repeat>("none");
  const [calendarId, setCalendarId] = useState("");
  const [scope, setScope] = useState<"this" | "all">("this");
  const [defs, setDefs] = useState<EventDefaults | null>(null);
  const [markers, setMarkers] = useState<Record<string, Marker>>({});
  const [slots, setSlots] = useState<{ start: string; end: string }[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ warning: string; event: EventView } | null>(null);
  const form = useRef<HTMLFormElement>(null);

  useEffect(() => {
    getCalendarEventDefaults().then((r) => {
      if (!r.ok) return setError(r.error);
      setDefs(r.data);
      if (!edit) {
        setCalendarId(r.data.calendarId ?? "");
        setF((p) => ({ ...p, meet: r.data.addMeet && !p.allDay }));
      }
    });
  }, [edit]);

  const startAt = f.allDay ? null : instant(f.sDate, f.sTime, tz);
  const endAt = f.allDay ? null : instant(f.eDate, f.eTime, tz);
  const emails = f.guests.map((g) => g.email);
  const emailKey = emails.join(",");

  // Busy markers for the chosen time (logic 9); a guest who shares nothing stays "unknown" and never blocks Save.
  useEffect(() => {
    if (!emails.length || !startAt || !endAt || endAt <= startAt) return setMarkers({});
    const day = instant(f.sDate, "00:00", tz);
    if (!day) return;
    const t = setTimeout(async () => {
      const r = await getCalendarFreeBusy(emails, day.toISOString(), new Date(day.getTime() + DAY).toISOString());
      if (!r.ok) return;
      setMarkers(Object.fromEntries(emails.map((e) => {
        const a = r.data[e];
        const state: Marker = !a || a.state === "unknown" ? "unknown" : a.busy.some((b) => Date.parse(b.start) < endAt.getTime() && Date.parse(b.end) > startAt.getTime()) ? "busy" : "free";
        return [e, state];
      })));
    }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [emailKey, f.sDate, f.sTime, f.eDate, f.eTime, f.allDay, tz]);

  /** End follows Start, keeping the length. */
  const moveStart = (date: string, time: string) => {
    const a = startAt;
    const b = endAt;
    const na = instant(date, time, tz);
    if (!a || !b || !na) return setF((p) => ({ ...p, sDate: date, sTime: time }));
    const e = wallTime(new Date(na.getTime() + (b.getTime() - a.getTime())), tz);
    setF((p) => ({ ...p, sDate: date, sTime: time, eDate: e.slice(0, 10), eTime: e.slice(11, 16) }));
  };
  /** An end time at or before the start means the next day (an overnight event). */
  const setEnd = (time: string) => setF((p) => ({ ...p, eTime: time, eDate: time <= p.sTime && p.eDate === p.sDate ? addDays(p.sDate, 1) : time > p.sTime && p.eDate === addDays(p.sDate, 1) ? p.sDate : p.eDate }));
  const moveStartDay = (date: string) => {
    if (!f.allDay) return moveStart(date, f.sTime);
    const gap = Date.parse(f.eDate) - Date.parse(f.sDate);
    setF((p) => ({ ...p, sDate: date, eDate: addDays(date, Math.round(gap / DAY)) }));
  };

  const findTime = async () => {
    setSlots(null);
    const mins = startAt && endAt && endAt > startAt ? Math.round((endAt.getTime() - startAt.getTime()) / 60_000) : (defs?.durationMin ?? 30);
    const from = instant(f.sDate, "00:00", tz) ?? new Date();
    const r = await findCalendarFreeSlots(emails, mins, from.toISOString());
    if (r.ok) setSlots(r.data);
    else setError(r.error);
  };
  const pick = (iso: string, endIso: string) => {
    const s = wallTime(iso, tz);
    const e = wallTime(endIso, tz);
    setF((p) => ({ ...p, allDay: false, sDate: s.slice(0, 10), sTime: s.slice(11, 16), eDate: e.slice(0, 10), eTime: e.slice(11, 16) }));
    setSlots(null);
  };

  const bad = f.allDay ? f.eDate < f.sDate : !startAt || !endAt || endAt <= startAt;
  const when = () => (f.allDay ? { allDay: true, start: f.sDate, end: addDays(f.eDate, 1) } : { allDay: false, start: startAt!.toISOString(), end: endAt!.toISOString() });

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || bad) return;
    setBusy(true);
    setError(null);
    const w = when();
    if (!edit) {
      const r = await createCalendarEvent({ requestId, calendarId, title: f.title.trim(), description: f.notes.trim() || undefined, location: f.location.trim() || undefined, ...w, guests: emails, addMeet: f.meet, repeat });
      setBusy(false);
      if (!r.ok) return setError(r.code === "GOOGLE_RECONNECT" ? tCommon("reconnectToSave") : r.error);
      if (r.data.warning || r.data.meetPending) return setDone({ warning: [r.data.warning, r.data.meetPending ? t("meetPending") : null].filter(Boolean).join(" "), event: r.data.event });
      return onSaved(r.data.event);
    }
    const o = orig!;
    const patch = {
      title: f.title.trim(),
      description: f.notes.trim() || null,
      location: f.location.trim() || null,
      guests: emails,
      when: w,
      ...(f.meet && !o.conferenceUrl ? { addMeet: true as const } : {}),
    };
    const r = await updateCalendarEvent({ calendarId: o.calendarId, eventId: o.id }, patch, scope, o.etag);
    setBusy(false);
    if (r.ok) return r.data.warning ? setDone({ warning: r.data.warning, event: r.data.event }) : onSaved(r.data.event);
    if (r.code === "CONFLICT") {
      // Show Google's new version in the form so the person can review it.
      const fresh = await getCalendarEvent({ calendarId: o.calendarId, eventId: o.id });
      if (fresh.ok) {
        setOrig(fresh.data);
        setF(initOf({ title: fresh.data.title, start: fresh.data.start, end: fresh.data.end, allDay: fresh.data.allDay, guests: fresh.data.guests.filter((g) => !g.organizer), location: fresh.data.location, description: fresh.data.description, meet: Boolean(fresh.data.conferenceUrl) }, tz));
      }
    }
    setError(r.code === "GOOGLE_RECONNECT" ? tCommon("reconnectToSave") : r.error);
  };

  if (done)
    return (
      <div className="flex flex-col gap-4">
        <p role="status" className="text-sm text-ink-2">{t("saved", { warning: done.warning })}</p>
        <Button variant="primary" className="self-end" onClick={() => onSaved(done.event)} autoFocus>{t("close")}</Button>
      </div>
    );

  const sticky = "sticky -bottom-5 z-10 -mx-5 -mb-5 flex flex-wrap items-center justify-end gap-2 border-t border-line bg-overlay px-5 py-3 sm:-bottom-6 sm:-mx-6 sm:-mb-6 sm:px-6";
  return (
    <form ref={form} onSubmit={submit} className="flex flex-col gap-4">
      <Field label={t("title")}>{(p) => <Input {...p} value={f.title} maxLength={1024} autoFocus placeholder={t("titlePlaceholder")} onChange={(e) => set("title", e.target.value)} />}</Field>

      <div className="flex flex-col gap-2">
        <div className={f.allDay ? "grid grid-cols-2 gap-3" : "grid grid-cols-2 gap-3 sm:grid-cols-[minmax(0,1fr)_8rem_8rem]"}>
          <Field label={t("date")} className={f.allDay ? "" : "col-span-2 sm:col-span-1"}>{(p) => <Input {...p} type="date" value={f.sDate} className="num" onChange={(e) => e.target.value && moveStartDay(e.target.value)} />}</Field>
          {f.allDay ? null : <Field label={t("starts")}>{(p) => <Input {...p} type="time" step={900} value={f.sTime} className="num" onChange={(e) => e.target.value && moveStart(f.sDate, e.target.value)} />}</Field>}
          {f.allDay ? null : <Field label={t("ends")}>{(p) => <Input {...p} type="time" step={900} value={f.eTime} className="num" onChange={(e) => e.target.value && setEnd(e.target.value)} />}</Field>}
          {f.allDay || f.eDate !== f.sDate ? <Field label={t("until")} className={f.allDay ? "" : "col-span-2 sm:col-span-1"}>{(p) => <Input {...p} type="date" value={f.eDate} min={f.sDate} className="num" onChange={(e) => e.target.value && set("eDate", e.target.value)} />}</Field> : null}
        </div>
        <label className="flex w-fit items-center gap-2 text-sm text-ink-2">
          <Switch checked={f.allDay} onChange={(e) => set("allDay", e.target.checked)} />
          {t("allDay")}
        </label>
        {bad ? <p role="alert" className="flex items-center gap-1.5 text-sm text-danger-ink"><IconAtRisk size={15} />{t("endAfterStart")}</p> : null}
      </div>

      <div className="flex flex-col gap-2">
        <span className="text-sm font-medium text-ink-2">{t("guests")}</span>
        <GuestsBox value={f.guests} onChange={(g) => set("guests", g)} markers={markers} onError={setError} />
        {f.guests.length && !f.allDay ? (
          <div className="flex flex-col gap-2">
            <Button size="sm" variant="ghost" className="self-start" onClick={findTime}>{t("findTime")}</Button>
            {slots ? (
              slots.length ? (
                <ul className="flex flex-wrap gap-1.5">
                  {slots.map((s) => (
                    <li key={s.start}><Button size="sm" onClick={() => pick(s.start, s.end)}>{fmtSlot(s.start, loc, tz)}</Button></li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-ink-3">{t("noFree")}</p>
              )
            ) : null}
          </div>
        ) : null}
      </div>

      <label className="flex items-center gap-2.5 text-sm text-ink">
        <Switch checked={f.meet} disabled={Boolean(orig?.conferenceUrl)} onChange={(e) => set("meet", e.target.checked)} />
        <ServiceLogo id="google_meet" size={20} decorative />
        <span>{t("addMeet")}</span>
      </label>

      <Field label={t("place")}>{(p) => <Input {...p} value={f.location} maxLength={1024} onChange={(e) => set("location", e.target.value)} />}</Field>
      <Field label={t("notes")}>{(p) => <Textarea {...p} value={f.notes} maxLength={8192} rows={3} onChange={(e) => set("notes", e.target.value)} />}</Field>

      {edit ? null : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label={t("repeat")}>
            {(p) => (
              <select {...p} value={repeat} onChange={(e) => setRepeat(e.target.value as Repeat)} className={selectClass}>
                {REPEATS.map((r) => <option key={r} value={r}>{tRepeat(r)}</option>)}
              </select>
            )}
          </Field>
          <Field label={t("calendar")}>
            {(p) => (
              <select {...p} value={calendarId} onChange={(e) => setCalendarId(e.target.value)} className={selectClass}>
                {(defs?.calendars ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            )}
          </Field>
        </div>
      )}

      {error ? <p role="alert" className="flex items-start gap-1.5 text-sm text-danger-ink"><IconAtRisk size={15} className="mt-px shrink-0" />{error}</p> : null}

      <div className={sticky}>
        {edit?.recurring ? <Segmented label={t("applyTo")} size="sm" value={scope} onChange={setScope} options={[{ value: "this", label: t("thisEvent") }, { value: "all", label: t("allEvents") }]} className="mr-auto" /> : null}
        <Button type="submit" variant="primary" disabled={busy || bad || (!edit && !calendarId)}>{busy ? t("saving") : t("save")}</Button>
      </div>
    </form>
  );
}
