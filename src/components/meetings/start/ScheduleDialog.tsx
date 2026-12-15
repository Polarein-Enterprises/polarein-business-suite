"use client";

/*
 * 7.3 Schedule a meeting (plan phase A scheduleMeeting): title, where it lives, date, start time, length, video link,
 * attendees and an agenda. Nothing is recorded and no consent is asked until someone begins it. Times are typed in
 * the workspace's time zone and the dialog says so. The data model has no recurrence, so there is none here.
 */
import { useId, useMemo, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog, DialogClose } from "@/components/ui/Dialog";
import { Field, Input, Textarea, fieldClass } from "@/components/ui/Input";
import { cx } from "@/components/ui/cx";
import { IconAtRisk } from "@/components/ui/icons";
import { addAttendees, scheduleMeeting } from "@/server/meeting-actions";
import { dayKey } from "../list/group";
import { zonedToUtc } from "../list/sections";
import { AttendeePicker, type Attendee } from "./AttendeePicker";
import { ClientPicker } from "./ClientPicker";
import { ContextPicker, contextHint, contextInput, type ContextValue } from "./ContextPicker";
import { PlatformNote, PlatformSelect, type PlatformChoice } from "./PlatformPicker";
import { TemplateSelect, attendeesFor, autoTitle, type MeetingFormContext, type StartContext } from "./StartDialog";

const LENGTHS = [15, 30, 45, 60, 90, 120, 180];
const lengthLabel = (n: number) => (n < 60 ? `${n} min` : `${n / 60 === Math.floor(n / 60) ? n / 60 : (n / 60).toFixed(1)} h`);
const selectClass = cx(fieldClass, "border-line-input h-11 px-2.5 text-base min-[768px]:h-8");

/** The next half hour after `now`: its day ("YYYY-MM-DD") and time ("HH:MM") in the zone. */
function nextSlot(now: Date, timeZone: string) {
  const at = new Date(Math.ceil((now.getTime() + 60_000) / 1_800_000) * 1_800_000);
  const time = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone }).format(at);
  return { day: dayKey(at, timeZone), time };
}

export function ScheduleDialog({ open, onOpenChange, startContext, platform, onPlatform, onScheduled, ...ctx }: MeetingFormContext & { open: boolean; onOpenChange: (o: boolean) => void; startContext?: StartContext | null; platform: PlatformChoice; onPlatform: (p: PlatformChoice) => void; onScheduled: (message: string) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Schedule a meeting" className="max-w-xl">
      <ScheduleForm {...ctx} startContext={startContext ?? null} platform={platform} onPlatform={onPlatform} onDone={(m) => (onOpenChange(false), onScheduled(m))} />
    </Dialog>
  );
}

function ScheduleForm({ templates, people, timeZone, platforms, isAdmin, teamspaces, startContext, platform, onPlatform, onDone }: MeetingFormContext & { startContext: StartContext | null; platform: PlatformChoice; onPlatform: (p: PlatformChoice) => void; onDone: (message: string) => void }) {
  const now = useMemo(() => new Date(), []);
  const today = dayKey(now, timeZone);
  const ids = useId();
  const [templateId, setTemplateId] = useState(templates[0]?.id ?? "");
  const t = templates.find((x) => x.id === templateId);
  const [title, setTitle] = useState<string | null>(null);
  const [context, setContext] = useState<ContextValue>(startContext?.type === "teamspace" ? { type: "teamspace", id: startContext.id, name: startContext.name } : startContext?.type === "page" ? { type: "page", id: startContext.id, title: startContext.name } : { type: "personal" });
  const slot = useMemo(() => nextSlot(now, timeZone), [now, timeZone]);
  const [date, setDate] = useState(slot.day);
  const [time, setTime] = useState(slot.time);
  const [minutes, setMinutes] = useState(30);
  const [attendees, setAttendees] = useState<Attendee[]>(() => attendeesFor(t, people));
  const [clients, setClients] = useState<string[]>([]);
  const [agenda, setAgenda] = useState("");
  const [location, setLocation] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const startsAt = zonedToUtc(date, time, timeZone);
  const past = startsAt !== null && startsAt.getTime() < Date.now() - 60_000;
  const timeError = !startsAt ? "Pick a date and a start time." : past ? "That time has already passed. Pick a later time." : undefined;
  const pageNeeded = context.type === "page" && !context.id;
  const shown = title ?? autoTitle(t, context.type === "page" && context.id ? { id: context.id, title: context.title } : null, startsAt ?? now, timeZone);

  const pickTemplate = (id: string) => {
    setTemplateId(id);
    setAttendees(attendeesFor(templates.find((x) => x.id === id), people));
  };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || !startsAt || timeError || pageNeeded) return;
    setBusy(true);
    setError(null);
    const r = await scheduleMeeting({
      title: shown.trim(),
      templateId: templateId || null,
      mode: platform === "none" ? "in_person" : "online",
      attendees,
      context: contextInput(context),
      platform: platform === "none" ? null : platform,
      startsAt: startsAt.toISOString(),
      endsAt: new Date(startsAt.getTime() + minutes * 60_000).toISOString(),
      timeZone,
      agenda: agenda.trim() || undefined,
      location: location.trim() || undefined,
    });
    if (r.ok && clients.length) await addAttendees(r.data.meetingId, { userIds: clients });
    setBusy(false);
    if (!r.ok) return setError(r.error);
    const link = r.data.link;
    onDone(link && !link.ok ? `Scheduled. ${link.message}` : "Meeting scheduled");
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <Field label="Title">{(f) => <Input {...f} value={shown} maxLength={200} onChange={(e) => setTitle(e.target.value)} />}</Field>
      <Field label="Where it lives" hint={contextHint(context)}>{(f) => <ContextPicker id={f.id} value={context} onChange={setContext} teamspaces={teamspaces} />}</Field>

      <div className="flex flex-col gap-1.5">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-[1fr_7.5rem_7.5rem]">
          <Field label="Date" className="col-span-2 sm:col-span-1">{(f) => <Input {...f} type="date" value={date} min={today} onChange={(e) => setDate(e.target.value)} className="num" />}</Field>
          <Field label="Starts">{(f) => <Input {...f} type="time" step={300} value={time} onChange={(e) => setTime(e.target.value)} className="num" />}</Field>
          <Field label="Length">
            {(f) => (
              <select {...f} value={minutes} onChange={(e) => setMinutes(Number(e.target.value))} className={cx(selectClass, "num")}>
                {LENGTHS.map((n) => (
                  <option key={n} value={n}>
                    {lengthLabel(n)}
                  </option>
                ))}
              </select>
            )}
          </Field>
        </div>
        {timeError ? (
          <p role="alert" className="flex items-start gap-1.5 text-sm text-danger-ink">
            <IconAtRisk size={15} className="mt-px shrink-0" />
            {timeError}
          </p>
        ) : (
          <p className="text-sm text-ink-3">Times are in {timeZone.replace("_", " ")}.</p>
        )}
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Type">{(f) => <TemplateSelect {...f} templates={templates} value={templateId} onChange={pickTemplate} />}</Field>
        <Field label="Video link">{(f) => <PlatformSelect {...f} value={platform} onChange={onPlatform} platforms={platforms} />}</Field>
      </div>
      <PlatformNote choice={platform} platforms={platforms} isAdmin={isAdmin} />
      {platform === "none" ? <Field label="Place (optional)">{(f) => <Input {...f} value={location} maxLength={300} placeholder="Room, address or phone" onChange={(e) => setLocation(e.target.value)} />}</Field> : null}

      <div className="flex flex-col gap-1.5">
        <span id={`${ids}-att`} className="text-sm font-medium text-ink-2">Attendees</span>
        <AttendeePicker people={people} value={attendees} onChange={setAttendees} />
        <p className="text-sm text-ink-3">People in the firm get a note in their Inbox. Nothing is emailed.</p>
      </div>
      <ClientPicker value={clients} onChange={setClients} />
      <Field label="Agenda (optional)">{(f) => <Textarea {...f} value={agenda} maxLength={5000} rows={3} placeholder="What to cover" onChange={(e) => setAgenda(e.target.value)} />}</Field>

      {error ? (
        <p role="alert" className="flex items-start gap-2 rounded-md bg-danger-soft p-3 text-sm text-danger-ink">
          <IconAtRisk size={16} className="mt-px shrink-0" />
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
        <DialogClose asChild>
          <Button variant="ghost">Cancel</Button>
        </DialogClose>
        <Button type="submit" variant="primary" disabled={busy || Boolean(timeError) || pageNeeded}>
          {busy ? "Scheduling…" : "Schedule"}
        </Button>
      </div>
    </form>
  );
}
