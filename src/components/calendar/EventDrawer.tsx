"use client";

/*
 * 7.4 CA-4 detail drawer for a Google event: read, Edit, Delete, Join, Copy Meet link, Open in Google. Edit and Delete show only
 * when the server says so (can_edit / writable calendar); otherwise the reason is shown. Everything from Google is drawn as text and
 * links go through safeHref. Delete asks "Send cancellation to guests / Don't send" (decision 15) and, for a repeating event, This or All.
 */
import { useTranslations } from "next-intl";
import { formatDate, formatTime, type UserLocale } from "@/lib/format";
import { gb, useCalendarLocale } from "./formats";
import { useEffect, useState } from "react";
import { HoldButton } from "@/components/ui/HoldButton";
import { Button, IconButton } from "@/components/ui/Button";
import { Dialog, Sheet } from "@/components/ui/Dialog";
import { DisabledReason } from "@/components/ui/Tooltip";
import { Segmented } from "@/components/ui/Segmented";
import { ServiceLogo } from "@/components/ui/ServiceLogo";
import { IconAtRisk, IconCalendar, IconClock, IconPencil, IconPin, IconText, IconTrash, IconUsers } from "@/components/ui/icons";
import { Skeleton, SkeletonGroup } from "@/components/ui/Skeleton";
import { checkClass } from "@/components/ui/Input";
import type { ItemRef } from "@/lib/calendar/contracts";
import { safeHref } from "@/lib/safe-url";
import { deleteCalendarEvent, getCalendarEvent, getCalendarEventDefaults } from "@/server/calendar-event-actions";
import type { EventView } from "@/server/calendar/events";
import { EventForm } from "./EventDialog";
import { useCopy } from "@/lib/use-copy";

const day = (d: string, loc: UserLocale, tz?: string) => formatDate(new Date(tz ? d : `${d}T00:00:00Z`), loc, gb(tz), { weekday: "short", day: "numeric", month: "short", year: "numeric" });
const hm = (d: string, loc: UserLocale, tz: string) => formatTime(new Date(d), loc, gb(tz), { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

export function whenText(e: Pick<EventView, "allDay" | "start" | "end">, loc: UserLocale, tz: string): string {
  if (e.allDay) {
    const last = new Date(Date.parse(`${e.end}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
    return last > e.start ? `${day(e.start, loc)} – ${day(last, loc)}` : day(e.start, loc);
  }
  const same = new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date(e.start)) === new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date(e.end));
  return same ? `${day(e.start, loc, tz)}, ${hm(e.start, loc, tz)}–${hm(e.end, loc, tz)}` : `${day(e.start, loc, tz)}, ${hm(e.start, loc, tz)} – ${day(e.end, loc, tz)}, ${hm(e.end, loc, tz)}`;
}

const RESPONSES = ["accepted", "declined", "tentative"];
/** One fact of the event: its icon in a fixed gutter (the name is the tooltip and the accessible name), then the value. */
const Fact = ({ icon, label, children }: { icon: React.ReactNode; label: string; children: React.ReactNode }) => (
  <div className="flex items-start gap-3">
    <span role="img" aria-label={label} title={label} className="mt-0.5 flex size-4 shrink-0 items-center justify-center text-ink-3">{icon}</span>
    <div className="min-w-0 flex-1">{children}</div>
  </div>
);

export function EventDrawer({ item, timeZone, onClose, onChanged }: { item: Extract<ItemRef, { type: "event" }> | null; timeZone: string; onClose: () => void; onChanged: () => void }) {
  const copy = useCopy();
  const t = useTranslations("calendar.eventDrawer");
  const tCommon = useTranslations("calendar.common");
  const loc = useCalendarLocale();
  const [ev, setEv] = useState<EventView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<"view" | "edit" | "delete">("view");
  const [copied, setCopied] = useState(false);
  const key = item ? `${item.calendarId}:${item.eventId}` : null;

  useEffect(() => {
    setEv(null);
    setError(null);
    setMode("view");
    if (!item) return;
    let live = true;
    getCalendarEvent({ calendarId: item.calendarId, eventId: item.eventId }).then((r) => live && (r.ok ? setEv(r.data) : setError(r.error)));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const open = item !== null;
  const meet = safeHref(ev?.conferenceUrl);
  const google = safeHref(ev?.htmlLink);
  return (
    <>
      <Sheet open={open && mode !== "edit"} onOpenChange={(o) => !o && onClose()} title={ev ? ev.title || tCommon("noTitle") : t("event")} className="sm:bottom-auto! sm:max-h-[calc(100dvh-1rem)]!" /* wide: as tall as its content, not a mostly empty full-height panel */>
        {error ? <p role="alert" className="flex items-start gap-1.5 text-sm text-danger-ink"><IconAtRisk size={15} className="mt-px shrink-0" />{error}</p> : null}
        {!ev && !error ? (
          <SkeletonGroup className="flex flex-col gap-4">
            {[56, 28, 44].map((w) => (
              <div key={w} className="flex items-center gap-3">
                <Skeleton className="size-4 shrink-0" />
                <Skeleton className="h-3" w={`${w}%`} />
              </div>
            ))}
            <Skeleton className="h-8 w-40" />
          </SkeletonGroup>
        ) : null}
        {ev ? (
          /* One column on one grid: an icon gutter, then the fact. When, calendar, place, guests, notes; Join; then what can be done. */
          <div className="flex flex-col gap-4 text-sm">
            <div className="flex flex-col gap-3">
              <Fact icon={<IconClock size={16} />} label={t("when")}><span className="num font-medium text-ink">{whenText(ev, loc, timeZone)}</span></Fact>
              <Fact icon={<IconCalendar size={16} />} label={t("calendar")}><span className="text-ink-2">{ev.calendarName}</span></Fact>
              {ev.location ? <Fact icon={<IconPin size={16} />} label={t("place")}><span className="whitespace-pre-wrap break-words text-ink">{ev.location}</span></Fact> : null}
              {ev.guests.length ? (
                <Fact icon={<IconUsers size={16} />} label={t("guests")}>
                  <ul className="flex min-w-0 flex-col gap-1.5">
                    {ev.guests.map((g) => (
                      <li key={g.email} className="flex min-w-0 items-baseline gap-2">
                        <span className="truncate text-ink" title={g.email}>{g.name || g.email}</span>
                        {g.organizer ? <span className="shrink-0 text-xs text-ink-3">{t("organiser")}</span> : null}
                        {g.response && g.response !== "needsAction" ? <span className="ml-auto shrink-0 text-xs text-ink-3">{RESPONSES.includes(g.response) ? t(`response.${g.response}`) : g.response}</span> : null}
                      </li>
                    ))}
                  </ul>
                </Fact>
              ) : null}
              {ev.description ? <Fact icon={<IconText size={16} />} label={t("notes")}><p className="whitespace-pre-wrap break-words text-ink-2">{ev.description}</p></Fact> : null}
            </div>
            {ev.conferenceUrl ? (
              <div className="flex flex-wrap items-center gap-2">
                {meet ? (
                  <Button asChild variant="primary" className="max-[767px]:h-11 max-[767px]:flex-1">
                    <a href={meet} target="_blank" rel="noopener noreferrer"><ServiceLogo id="google_meet" size={16} decorative />{t("join")}</a>
                  </Button>
                ) : null}
                <Button className="max-[767px]:h-11 max-[767px]:flex-1" onClick={() => copy(ev.conferenceUrl!).then((ok) => ok && (setCopied(true), setTimeout(() => setCopied(false), 2000)))}>{copied ? t("copied") : t("copyMeet")}</Button>
              </div>
            ) : null}
            {!ev.canEdit && ev.readOnlyReason ? <p className="text-ink-3">{ev.readOnlyReason}</p> : null}
            {ev.canEdit || ev.canDelete || google ? (
              <div className="flex items-center gap-1 border-t border-line pt-3">
                {ev.canEdit ? <Button variant="ghost" size="sm" className="max-[767px]:h-11" icon={<IconPencil size={16} />} title={t("editTitle")} onClick={() => setMode("edit")}>{t("edit")}</Button> : null}
                {ev.canDelete ? <Button variant="ghost" size="sm" className="text-danger-ink hover:bg-danger-soft hover:text-danger-ink max-[767px]:h-11" icon={<IconTrash size={16} />} title={t("deleteTitle")} onClick={() => setMode("delete")}>{t("delete")}</Button> : null}
                {google ? <IconButton label={t("openGoogle")} size="sm" className="ml-auto max-[767px]:size-11" icon={<ServiceLogo id="google_calendar" size={16} decorative />} onClick={() => window.open(google, "_blank", "noopener,noreferrer")} /> : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </Sheet>
      <Dialog open={open && mode === "edit"} onOpenChange={(o) => !o && setMode("view")} title={t("editTitle")} className="max-w-xl">
        {ev && mode === "edit" ? <EventForm mode={{ kind: "edit", event: ev }} timeZone={timeZone} onSaved={(e) => (e && setEv(e), setMode("view"), onChanged())} /> : null}
      </Dialog>
      <Dialog open={open && mode === "delete"} onOpenChange={(o) => !o && setMode("view")} title={t("deleteTitle")}>
        {ev && mode === "delete" ? <DeleteForm ev={ev} onCancel={() => setMode("view")} onDone={() => (onChanged(), onClose())} /> : null}
      </Dialog>
    </>
  );
}

function DeleteForm({ ev, onCancel, onDone }: { ev: EventView; onCancel: () => void; onDone: () => void }) {
  const t = useTranslations("calendar.eventDrawer");
  const tCommon = useTranslations("calendar.common");
  const hasGuests = ev.guests.some((g) => !g.organizer);
  const asks = ev.isOrganizer && hasGuests;
  const [scope, setScope] = useState<"this" | "all">("this");
  const [send, setSend] = useState(false);
  const [canMail, setCanMail] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (asks) getCalendarEventDefaults().then((r) => setCanMail(r.ok ? r.data.canSendMail : false));
  }, [asks]);

  const go = async () => {
    setBusy(true);
    // A thrown action (network, server error) must not leave the button stuck on "Deleting…".
    const r = await deleteCalendarEvent({ calendarId: ev.calendarId, eventId: ev.id }, scope, asks && send).catch(() => null);
    setBusy(false);
    if (!r) return setError(t("failed"));
    if (!r.ok) return setError(r.error);
    onDone();
  };
  const radio = "flex min-h-9 items-center gap-2.5 text-sm text-ink max-[767px]:min-h-11";
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-ink">{ev.isOrganizer ? (ev.title || tCommon("noTitle")) : t("mineOnly")}</p>
      {ev.recurring ? <Segmented label={t("delete")} value={scope} onChange={setScope} options={[{ value: "this", label: t("thisEvent") }, { value: "all", label: t("allEvents") }]} /> : null}
      {asks ? (
        <fieldset className="flex flex-col">
          <legend className="sr-only">{t("guests")}</legend>
          {canMail === false ? (
            <DisabledReason reason={t("connectGmail")}>
              <label className={`${radio} opacity-50`}><input type="radio" disabled className={checkClass} />{t("send")}</label>
            </DisabledReason>
          ) : (
            <label className={radio}><input type="radio" name="send" checked={send} onChange={() => setSend(true)} disabled={canMail === null} className={checkClass} />{t("send")}</label>
          )}
          <label className={radio}><input type="radio" name="send" checked={!send} onChange={() => setSend(false)} className={checkClass} />{t("dontSend")}</label>
        </fieldset>
      ) : null}
      {error ? <p role="alert" className="text-sm text-danger-ink">{error}</p> : null}
      <div className="flex justify-end gap-2 max-[767px]:*:h-11">
        <Button onClick={onCancel}>{t("cancel")}</Button>
        <HoldButton onConfirm={go} disabled={busy} title={t("holdTitle")}>{busy ? t("deleting") : t("hold")}</HoldButton>
      </div>
    </div>
  );
}

/** "This event / All events" for a repeating event that was dragged (decision Q4); Cancel puts it back. */
export function ScopeDialog({ open, onChoose, onCancel }: { open: boolean; onChoose: (s: "this" | "all") => void; onCancel: () => void }) {
  const t = useTranslations("calendar.eventDrawer");
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onCancel()} title={t("changeRepeating")}>
      <div className="flex flex-col gap-2 max-[767px]:*:h-11">
        <Button variant="primary" onClick={() => onChoose("this")}>{t("thisEvent")}</Button>
        <Button onClick={() => onChoose("all")}>{t("allEvents")}</Button>
        <Button variant="ghost" onClick={onCancel}>{t("cancel")}</Button>
      </div>
    </Dialog>
  );
}
