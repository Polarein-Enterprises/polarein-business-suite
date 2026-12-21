"use client";

/*
 * 7.3 Schedule a meeting (plan phase A scheduleMeeting): title, where it lives, date, start time, length, video link,
 * attendees and an agenda. Nothing is recorded and no consent is asked until someone begins it. Times are typed in
 * the workspace's time zone and the dialog says so. It can repeat; each repeat is its own planned meeting.
 */
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog, DialogClose } from "@/components/ui/Dialog";
import { Field, Input, Textarea, fieldClass } from "@/components/ui/Input";
import { cx } from "@/components/ui/cx";
import { IconAtRisk, IconNotetaker } from "@/components/ui/icons";
import { Switch } from "@/components/ui/Switch";
import { addAttendees, scheduleMeeting } from "@/server/meeting-actions";
import { dayKey } from "../list/group";
import { zonedToUtc } from "../list/sections";
import { AttendeePicker, type Attendee } from "./AttendeePicker";
import { ClientPicker } from "./ClientPicker";
import { ContextPicker, contextHint, contextInput, type ContextValue } from "./ContextPicker";
import { kindLabel, MAX_OCCURRENCES, MEETING_KINDS, REMINDER_MINUTES, type MeetingKind } from "@/lib/meetings/options";
import { PlatformNote, PlatformSelect, type PlatformChoice } from "./PlatformPicker";
import { InfoTip } from "@/components/ui/InfoTip";
import { attendeesFor, checkboxClass, selectClass, stickyFooter, type MeetingFormContext, type StartContext } from "./StartDialog";

const REPEATS = { none: "Does not repeat", day: "Daily", week: "Weekly", month: "Monthly" } as const;
const LENGTHS = [15, 30, 45, 60, 90, 120, 180];
const lengthLabel = (n: number) => (n < 60 ? `${n} min` : `${n / 60 === Math.floor(n / 60) ? n / 60 : (n / 60).toFixed(1)} h`);

/** The next half hour after `now`: its day ("YYYY-MM-DD") and time ("HH:MM") in the zone. */
function nextSlot(now: Date, timeZone: string) {
  const at = new Date(Math.ceil((now.getTime() + 60_000) / 1_800_000) * 1_800_000);
  const time = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone }).format(at);
  return { day: dayKey(at, timeZone), time };
}

/** `prefill`: a start and end (instants) the dialog opens with, e.g. from an empty slot on the Calendar (7.4); the length is the nearest choice below. */
export type SchedulePrefill = { start: string; end: string; title?: string };

/** The prefilled start as day and time in the zone. */
function prefillSlot(p: SchedulePrefill, timeZone: string) {
  const at = new Date(p.start);
  const time = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone }).format(at);
  return { day: dayKey(at, timeZone), time };
}
/** The longest listed length that fits the prefilled span (30 when it is shorter than 15 minutes or unreadable). */
function lengthFor(p: SchedulePrefill) {
  const min = (Date.parse(p.end) - Date.parse(p.start)) / 60_000;
  return [...LENGTHS].reverse().find((n) => n <= min) ?? 30;
}

export function ScheduleDialog({ open, onOpenChange, startContext, platform, onPlatform, onScheduled, prefill, ...ctx }: MeetingFormContext & { open: boolean; onOpenChange: (o: boolean) => void; startContext?: StartContext | null; platform: PlatformChoice; onPlatform: (p: PlatformChoice) => void; onScheduled: (message: string) => void; prefill?: SchedulePrefill | null }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Schedule a meeting" className="max-w-xl">
      <ScheduleForm {...ctx} prefill={prefill ?? null} startContext={startContext ?? null} platform={platform} onPlatform={onPlatform} onDone={(m) => (onOpenChange(false), onScheduled(m))} />
    </Dialog>
  );
}

function ScheduleForm({ templates, people, timeZone, platforms, isAdmin, teamspaces, notetaker, startContext, platform, onPlatform, onDone, prefill }: MeetingFormContext & { prefill: SchedulePrefill | null; startContext: StartContext | null; platform: PlatformChoice; onPlatform: (p: PlatformChoice) => void; onDone: (message: string) => void }) {
  const now = useMemo(() => new Date(), []);
  const today = dayKey(now, timeZone);
  const ids = useId();
  const [title, setTitle] = useState(() => prefill?.title ?? "");
  const [context, setContext] = useState<ContextValue>(startContext?.type === "teamspace" ? { type: "teamspace", id: startContext.id, name: startContext.name } : startContext?.type === "page" ? { type: "page", id: startContext.id, title: startContext.name } : { type: "personal" });
  const slot = useMemo(() => (prefill && !Number.isNaN(Date.parse(prefill.start)) ? prefillSlot(prefill, timeZone) : nextSlot(now, timeZone)), [now, timeZone, prefill]);
  const [date, setDate] = useState(slot.day);
  const [time, setTime] = useState(slot.time);
  const [minutes, setMinutes] = useState(() => (prefill ? lengthFor(prefill) : 30));
  const [attendees, setAttendees] = useState<Attendee[]>(() => attendeesFor(templates[0], people));
  const [clients, setClients] = useState<string[]>([]);
  const [agenda, setAgenda] = useState("");
  const [location, setLocation] = useState("");
  const [kind, setKind] = useState<MeetingKind>("video");
  const [customUrl, setCustomUrl] = useState("");
  const [dialIn, setDialIn] = useState("");
  const [tz, setTz] = useState(timeZone);
  const [repeat, setRepeat] = useState<keyof typeof REPEATS>("none");
  const [every, setEvery] = useState(1);
  const [times, setTimes] = useState(4);
  const [waitingRoom, setWaitingRoom] = useState(false);
  const [autoTranscribe, setAutoTranscribe] = useState(false);
  // On by default once there is someone to invite; a person's own choice sticks.
  const [emailChoice, setEmailChoice] = useState<boolean | null>(null);
  const emailInvites = emailChoice ?? attendees.length > 0;
  const [bot, setBot] = useState(notetaker.enabled);
  const [reminder, setReminder] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const zones = useMemo(() => (typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [timeZone]), [timeZone]);
  const video = kind === "video" && platform !== "none";
  const googleEmail = video && platform === "google_meet";
  const startsAt = zonedToUtc(date, time, tz);
  const past = startsAt !== null && startsAt.getTime() < Date.now() - 60_000;
  const timeError = !startsAt ? "Pick a date and a start time." : past ? "That time has already passed. Pick a later time." : undefined;
  const pageNeeded = context.type === "page" && !context.id;
  const form = useRef<HTMLFormElement>(null);
  // The menu that opened this dialog hands focus back to its button as it closes; take it again for the title.
  useEffect(() => {
    const id = setTimeout(() => form.current?.querySelector("input")?.focus(), 120);
    return () => clearTimeout(id);
  }, []);
  const missingTitle = !title.trim();

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || !startsAt || timeError || pageNeeded || missingTitle) return;
    if (video && platform === "other" && !/^https:\/\/\S+$/.test(customUrl.trim())) return setError("Paste the meeting link (it must start with https://).");
    setBusy(true);
    setError(null);
    const r = await scheduleMeeting({
      title: title.trim(),
      mode: video ? "online" : "in_person",
      attendees,
      context: contextInput(context),
      platform: video ? platform : null,
      customUrl: video && platform === "other" ? customUrl.trim() : undefined,
      options: { ...(waitingRoom && video ? { waitingRoom: true } : {}), ...(googleEmail && emailInvites ? { emailInvites: true } : {}), ...(autoTranscribe ? { autoTranscribe: true } : {}), ...(video && bot !== notetaker.enabled ? { notetaker: bot } : {}), ...(reminder ? { reminderMinutes: reminder } : {}), ...(kind === "phone" && dialIn.trim() ? { dialIn: dialIn.trim() } : {}) },
      recurrence: repeat === "none" ? undefined : { freq: repeat, interval: every, count: times },
      startsAt: startsAt.toISOString(),
      endsAt: new Date(startsAt.getTime() + minutes * 60_000).toISOString(),
      timeZone: tz,
      agenda: agenda.trim() || undefined,
      location: location.trim() || undefined,
    });
    if (r.ok && clients.length) await addAttendees(r.data.meetingId, { userIds: clients });
    setBusy(false);
    if (!r.ok) return setError(r.error);
    const link = r.data.link;
    onDone(link && !link.ok ? `Scheduled. ${link.message}` : "series" in r.data ? `${r.data.series.length} meetings scheduled` : "Meeting scheduled");
  };

  return (
    <form ref={form} onSubmit={submit} className="flex flex-col gap-4">
      <Field label="Title">{(f) => <Input {...f} value={title} maxLength={200} required autoFocus placeholder="Meeting title" onChange={(e) => setTitle(e.target.value)} />}</Field>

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
        ) : null}
      </div>

      {kind === "video" ? (
        <>
          <Field label="Video platform">{(f) => <div className="flex flex-col items-start gap-2"><PlatformSelect {...f} value={platform} onChange={onPlatform} platforms={platforms} /><PlatformNote choice={platform} platforms={platforms} isAdmin={isAdmin} /></div>}</Field>
          {platform === "other" ? <Field label="Meeting link">{(f) => <Input {...f} value={customUrl} maxLength={1000} placeholder="https://" onChange={(e) => setCustomUrl(e.target.value)} />}</Field> : null}
        </>
      ) : null}

      <div className="flex flex-col gap-1.5">
        <span id={`${ids}-att`} className="text-sm font-medium text-ink-2">Attendees</span>
        <AttendeePicker people={people} value={attendees} onChange={setAttendees} />
      </div>

      <>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Kind of meeting">
              {(f) => (
                <select {...f} value={kind} onChange={(e) => setKind(e.target.value as MeetingKind)} className={selectClass}>
                  {MEETING_KINDS.map((k) => (
                    <option key={k} value={k}>
                      {kindLabel[k]}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          </div>
          {kind === "phone" ? <Field label="Dial-in number and PIN">{(f) => <Input {...f} value={dialIn} maxLength={80} placeholder="+91 80 1234 5678, PIN 4321#" onChange={(e) => setDialIn(e.target.value)} />}</Field> : null}
          {kind !== "video" || platform === "none" ? <Field label={kind === "in_person" ? "Room or address" : "Place (optional)"}>{(f) => <Input {...f} value={location} maxLength={300} placeholder="Room, address or phone" onChange={(e) => setLocation(e.target.value)} />}</Field> : null}
          <Field label={<span className="inline-flex items-center gap-1">Where it lives <InfoTip text={contextHint(context)} /></span>}>{(f) => <ContextPicker id={f.id} value={context} onChange={setContext} teamspaces={teamspaces} />}</Field>
          <Field label="Agenda">{(f) => <Textarea {...f} value={agenda} maxLength={5000} rows={3} placeholder="What to cover" onChange={(e) => setAgenda(e.target.value)} />}</Field>
          <ClientPicker value={clients} onChange={setClients} />
          <div className="grid grid-cols-2 gap-3">
            <Field label="Repeat">
              {(f) => (
                <select {...f} value={repeat} onChange={(e) => setRepeat(e.target.value as keyof typeof REPEATS)} className={selectClass}>
                  {Object.entries(REPEATS).map(([k, l]) => (
                    <option key={k} value={k}>
                      {l}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            <Field label="Reminder">
              {(f) => (
                <select {...f} value={reminder} onChange={(e) => setReminder(Number(e.target.value))} className={selectClass}>
                  <option value={0}>None</option>
                  {REMINDER_MINUTES.map((n) => (
                    <option key={n} value={n}>
                      {n >= 1440 ? "1 day before" : `${n} min before`}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          </div>
          {repeat !== "none" ? (
            <div className="grid grid-cols-2 gap-3">
              <Field label={`Every (${repeat === "day" ? "days" : repeat === "week" ? "weeks" : "months"})`}>{(f) => <Input {...f} type="number" min={1} max={30} value={every} onChange={(e) => setEvery(Math.max(1, Number(e.target.value) || 1))} className="num" />}</Field>
              <Field label={<span className="inline-flex items-center gap-1">Number of meetings <InfoTip text={`Up to ${MAX_OCCURRENCES}. Each is planned (and gets its own link) now.`} /></span>}>{(f) => <Input {...f} type="number" min={2} max={MAX_OCCURRENCES} value={times} onChange={(e) => setTimes(Math.min(MAX_OCCURRENCES, Math.max(2, Number(e.target.value) || 2)))} className="num" />}</Field>
            </div>
          ) : null}
          <Field label="Time zone">
            {(f) => (
              <select {...f} value={tz} onChange={(e) => setTz(e.target.value)} className={selectClass}>
                {(zones.includes(timeZone) ? zones : [timeZone, ...zones]).map((z) => (
                  <option key={z} value={z}>
                    {z.replace(/_/g, " ")}
                  </option>
                ))}
              </select>
            )}
          </Field>
          {video ? (
            <label title={notetaker.name} className="flex w-fit items-center gap-2 text-ink-2">
              <IconNotetaker size={18} />
              <Switch checked={bot} onChange={(e) => setBot(e.target.checked)} aria-label={notetaker.name} />
            </label>
          ) : null}
          {googleEmail ? (
            <label className="flex w-fit items-center gap-2 text-sm text-ink-2" title="Google emails each attendee the invitation, and any later change or cancellation">
              Email invitations
              <Switch checked={emailInvites} onChange={(e) => setEmailChoice(e.target.checked)} aria-label="Email invitations" />
            </label>
          ) : null}
          {video && ["zoom", "teams", "webex"].includes(platform) ? (
            <label className="flex items-start gap-2 text-sm text-ink-2">
              <input type="checkbox" className={checkboxClass} checked={waitingRoom} onChange={(e) => setWaitingRoom(e.target.checked)} />
              Waiting room: people wait until the host lets them in
            </label>
          ) : null}
          <label className="flex items-start gap-2 text-sm text-ink-2">
            <input type="checkbox" className={checkboxClass} checked={autoTranscribe} onChange={(e) => setAutoTranscribe(e.target.checked)} />
            <span className="inline-flex items-center gap-1">
              Transcribe automatically <InfoTip text="Starts transcribing at the start time with no click: the notetaker joins the call, or your open PBS tab records the microphone if it does not. It stops when the meeting really ends, then writes the notes. Turning this on is your consent to record." />
            </span>
          </label>
      </>

      {error ? (
        <p role="alert" className="flex items-start gap-2 rounded-md bg-danger-soft p-3 text-sm text-danger-ink">
          <IconAtRisk size={16} className="mt-px shrink-0" />
          {error}
        </p>
      ) : null}
      <div className={cx(stickyFooter, "justify-end")}>
        <DialogClose asChild>
          <Button variant="ghost">Cancel</Button>
        </DialogClose>
        <Button type="submit" variant="primary" disabled={busy || Boolean(timeError) || pageNeeded || missingTitle}>
          {busy ? "Scheduling…" : "Schedule"}
        </Button>
      </div>
    </form>
  );
}
