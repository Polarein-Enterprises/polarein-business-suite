"use client";

/*
 * 7.4 CA-4 detail drawer for a Google event: read, Edit, Delete, Join, Copy Meet link, Open in Google. Edit and Delete show only
 * when the server says so (can_edit / writable calendar); otherwise the reason is shown. Everything from Google is drawn as text and
 * links go through safeHref. Delete asks "Send cancellation to guests / Don't send" (decision 15) and, for a repeating event, This or All.
 */
import { useEffect, useState } from "react";
import { HoldButton } from "@/components/ui/HoldButton";
import { Button, IconButton } from "@/components/ui/Button";
import { Dialog, Sheet } from "@/components/ui/Dialog";
import { DisabledReason } from "@/components/ui/Tooltip";
import { Segmented } from "@/components/ui/Segmented";
import { ServiceLogo } from "@/components/ui/ServiceLogo";
import { IconAtRisk, IconCalendar, IconClock, IconPencil, IconTrash, IconUsers } from "@/components/ui/icons";
import { checkClass } from "@/components/ui/Input";
import type { ItemRef } from "@/lib/calendar/contracts";
import { safeHref } from "@/lib/safe-url";
import { deleteCalendarEvent, getCalendarEvent, getCalendarEventDefaults } from "@/server/calendar-event-actions";
import type { EventView } from "@/server/calendar/events";
import { EventForm } from "./EventDialog";

const day = (d: string, tz?: string) => new Intl.DateTimeFormat("en-GB", { timeZone: tz ?? "UTC", weekday: "short", day: "numeric", month: "short", year: "numeric" }).format(new Date(tz ? d : `${d}T00:00:00Z`));
const hm = (d: string, tz: string) => new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(d));

export function whenText(e: Pick<EventView, "allDay" | "start" | "end">, tz: string): string {
  if (e.allDay) {
    const last = new Date(Date.parse(`${e.end}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
    return last > e.start ? `${day(e.start)} – ${day(last)}` : day(e.start);
  }
  const same = new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date(e.start)) === new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date(e.end));
  return same ? `${day(e.start, tz)}, ${hm(e.start, tz)}–${hm(e.end, tz)}` : `${day(e.start, tz)}, ${hm(e.start, tz)} – ${day(e.end, tz)}, ${hm(e.end, tz)}`;
}

export function EventDrawer({ item, timeZone, onClose, onChanged }: { item: Extract<ItemRef, { type: "event" }> | null; timeZone: string; onClose: () => void; onChanged: () => void }) {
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
      <Sheet open={open && mode !== "edit"} onOpenChange={(o) => !o && onClose()} title={ev ? ev.title || "(No title)" : "Event"}>
        {error ? <p role="alert" className="flex items-start gap-1.5 text-sm text-danger-ink"><IconAtRisk size={15} className="mt-px shrink-0" />{error}</p> : null}
        {!ev && !error ? <div className="h-24 animate-pulse rounded-md bg-surface" aria-hidden /> : null}
        {ev ? (
          <div className="flex flex-col gap-4 text-sm">
            <div className="flex items-center gap-1">
              {ev.canEdit ? <IconButton label="Edit" icon={<IconPencil size={16} />} onClick={() => setMode("edit")} /> : null}
              {ev.canDelete ? <IconButton label="Delete" icon={<IconTrash size={16} />} onClick={() => setMode("delete")} className="text-danger-ink hover:bg-danger-soft" /> : null}
              {google ? <IconButton label="Open in Google Calendar" icon={<ServiceLogo id="google_calendar" size={16} decorative />} onClick={() => window.open(google, "_blank", "noopener,noreferrer")} /> : null}
            </div>
            <p className="flex items-start gap-2.5 text-ink"><IconClock size={16} className="mt-0.5 shrink-0 text-ink-3" />{whenText(ev, timeZone)}</p>
            <p className="flex items-start gap-2.5 text-ink-2"><IconCalendar size={16} className="mt-0.5 shrink-0 text-ink-3" />{ev.calendarName}</p>
            {ev.location ? <p className="whitespace-pre-wrap break-words text-ink">{ev.location}</p> : null}
            {ev.conferenceUrl ? (
              <div className="flex flex-wrap items-center gap-2">
                {meet ? (
                  <Button asChild variant="primary" size="sm" icon={<ServiceLogo id="google_meet" size={16} decorative />}>
                    <a href={meet} target="_blank" rel="noopener noreferrer">Join</a>
                  </Button>
                ) : null}
                <Button size="sm" onClick={() => navigator.clipboard.writeText(ev.conferenceUrl!).then(() => (setCopied(true), setTimeout(() => setCopied(false), 2000)))}>{copied ? "Copied" : "Copy Meet link"}</Button>
              </div>
            ) : null}
            {ev.guests.length ? (
              <div className="flex items-start gap-2.5">
                <IconUsers size={16} className="mt-0.5 shrink-0 text-ink-3" />
                <ul className="flex min-w-0 flex-1 flex-col gap-1">
                  {ev.guests.map((g) => (
                    <li key={g.email} className="flex min-w-0 items-center gap-2">
                      <span className="truncate">{g.name || g.email}</span>
                      {g.organizer ? <span className="shrink-0 text-xs text-ink-3">organiser</span> : null}
                      {g.response && g.response !== "needsAction" ? <span className="shrink-0 text-xs text-ink-3">{g.response}</span> : null}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {ev.description ? <p className="whitespace-pre-wrap break-words text-ink-2">{ev.description}</p> : null}
            {!ev.canEdit && ev.readOnlyReason ? <p className="text-ink-3">{ev.readOnlyReason}</p> : null}
          </div>
        ) : null}
      </Sheet>
      <Dialog open={open && mode === "edit"} onOpenChange={(o) => !o && setMode("view")} title="Edit event" className="max-w-xl">
        {ev && mode === "edit" ? <EventForm mode={{ kind: "edit", event: ev }} timeZone={timeZone} onSaved={(e) => (e && setEv(e), setMode("view"), onChanged())} /> : null}
      </Dialog>
      <Dialog open={open && mode === "delete"} onOpenChange={(o) => !o && setMode("view")} title="Delete event">
        {ev && mode === "delete" ? <DeleteForm ev={ev} onCancel={() => setMode("view")} onDone={() => (onChanged(), onClose())} /> : null}
      </Dialog>
    </>
  );
}

function DeleteForm({ ev, onCancel, onDone }: { ev: EventView; onCancel: () => void; onDone: () => void }) {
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
    if (!r) return setError("Couldn't delete the event. Try again.");
    if (!r.ok) return setError(r.error);
    onDone();
  };
  const radio = "flex min-h-9 items-center gap-2.5 text-sm text-ink";
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-ink">{ev.isOrganizer ? (ev.title || "(No title)") : "This removes it from your calendar only."}</p>
      {ev.recurring ? <Segmented label="Delete" value={scope} onChange={setScope} options={[{ value: "this", label: "This event" }, { value: "all", label: "All events" }]} /> : null}
      {asks ? (
        <fieldset className="flex flex-col">
          <legend className="sr-only">Guests</legend>
          {canMail === false ? (
            <DisabledReason reason="Connect Gmail sending (Reconnect Google) to email a cancellation.">
              <label className={`${radio} opacity-50`}><input type="radio" disabled className={checkClass} />Send cancellation to guests</label>
            </DisabledReason>
          ) : (
            <label className={radio}><input type="radio" name="send" checked={send} onChange={() => setSend(true)} disabled={canMail === null} className={checkClass} />Send cancellation to guests</label>
          )}
          <label className={radio}><input type="radio" name="send" checked={!send} onChange={() => setSend(false)} className={checkClass} />Don&apos;t send</label>
        </fieldset>
      ) : null}
      {error ? <p role="alert" className="text-sm text-danger-ink">{error}</p> : null}
      <div className="flex justify-end gap-2">
        <Button onClick={onCancel}>Cancel</Button>
        <HoldButton onConfirm={go} disabled={busy} title="Press and hold to delete">{busy ? "Deleting…" : "Hold to delete"}</HoldButton>
      </div>
    </div>
  );
}

/** "This event / All events" for a repeating event that was dragged (decision Q4); Cancel puts it back. */
export function ScopeDialog({ open, onChoose, onCancel }: { open: boolean; onChoose: (s: "this" | "all") => void; onCancel: () => void }) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onCancel()} title="Change repeating event">
      <div className="flex flex-col gap-2">
        <Button variant="primary" onClick={() => onChoose("this")}>This event</Button>
        <Button onClick={() => onChoose("all")}>All events</Button>
        <Button variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </Dialog>
  );
}
