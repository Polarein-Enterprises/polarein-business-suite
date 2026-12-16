"use client";

/*
 * 7.3 Planned meetings on their page: Reschedule (date, start, length) and Begin recording (consent first, as Start).
 * The microphone is asked for before beginScheduledMeeting, so a refusal leaves the meeting planned.
 */
import { useEffect, useId, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/Button";
import { Dialog, DialogClose } from "@/components/ui/Dialog";
import { Field, Input, fieldClass } from "@/components/ui/Input";
import { cx } from "@/components/ui/cx";
import { IconAtRisk } from "@/components/ui/icons";
import { beginScheduledMeeting, updateMeetingDetails } from "@/server/meeting-actions";
import { acquireCapture, canRecordOnline, hasMicrophone, NO_MIC, ONLINE_NEEDS_CHROME, setPendingCapture, type CaptureMode } from "../live/capture";
import { dayKey } from "../list/group";
import { zonedToUtc } from "../list/sections";
import { act, type View } from "./shared";

const LENGTHS = [15, 30, 45, 60, 90, 120, 180];
const hm = (d: Date, timeZone: string) => new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone }).format(d);

export function RescheduleDialog({ view, open, onOpenChange, fail, onDone }: { view: View; open: boolean; onOpenChange: (o: boolean) => void; fail: (m: string) => void; onDone: () => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Reschedule" className="max-w-md">
      <RescheduleForm view={view} fail={fail} onClose={() => onOpenChange(false)} onDone={onDone} />
    </Dialog>
  );
}

function RescheduleForm({ view, fail, onClose, onDone }: { view: View; fail: (m: string) => void; onClose: () => void; onDone: () => void }) {
  const tz = view.meeting.timeZone ?? view.timeZone;
  const start = new Date(view.meeting.heldAt);
  const len = view.meeting.scheduledEnd ? Math.round((Date.parse(view.meeting.scheduledEnd) - start.getTime()) / 60_000) : 30;
  const today = useMemo(() => dayKey(new Date(), tz), [tz]);
  const [date, setDate] = useState(dayKey(start, tz));
  const [time, setTime] = useState(hm(start, tz));
  const [minutes, setMinutes] = useState(len);
  const [busy, setBusy] = useState(false);
  const at = zonedToUtc(date, time, tz);
  const error = !at ? "Pick a date and a start time." : at.getTime() < Date.now() - 60_000 ? "That time has already passed. Pick a later time." : null;
  const lengths = LENGTHS.includes(minutes) ? LENGTHS : [...LENGTHS, minutes].sort((a, b) => a - b);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!at || error || busy) return;
    setBusy(true);
    onClose(); // close at once; the save and the page refresh follow, and a failure shows as a message
    const r = await act(updateMeetingDetails(view.id, { heldAt: at.toISOString(), scheduledEnd: new Date(at.getTime() + minutes * 60_000).toISOString() }), fail);
    setBusy(false);
    if (r !== undefined) onDone();
  };
  return (
    <form onSubmit={save} className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3">
        <Field label="Date" className="col-span-2">{(f) => <Input {...f} type="date" value={date} min={today} onChange={(e) => setDate(e.target.value)} className="num" />}</Field>
        <Field label="Starts">{(f) => <Input {...f} type="time" step={300} value={time} onChange={(e) => setTime(e.target.value)} className="num" />}</Field>
        <Field label="Length">
          {(f) => (
            <select {...f} value={minutes} onChange={(e) => setMinutes(Number(e.target.value))} className={cx(fieldClass, "num border-line-input h-11 px-2.5 text-base min-[768px]:h-8")}>
              {lengths.map((n) => (
                <option key={n} value={n}>
                  {n < 60 ? `${n} min` : `${n / 60} h`}
                </option>
              ))}
            </select>
          )}
        </Field>
      </div>
      {error ? (
        <p role="alert" className="flex items-start gap-1.5 text-sm text-danger-ink">
          <IconAtRisk size={15} className="mt-px shrink-0" />
          {error}
        </p>
      ) : (
        <p className="text-sm text-ink-3">Times are in {tz.replace("_", " ")}. Attendees are not notified of the change.</p>
      )}
      <div className="flex justify-end gap-2">
        <DialogClose asChild>
          <Button variant="ghost">Cancel</Button>
        </DialogClose>
        <Button type="submit" variant="primary" disabled={Boolean(error) || busy}>
          {busy ? "Saving…" : "Save"}
        </Button>
      </div>
    </form>
  );
}

export function BeginDialog({ view, consentText, open, onOpenChange }: { view: View; consentText: string; open: boolean; onOpenChange: (o: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Begin recording" description="Recording starts now and the meeting moves to live." className="max-w-lg">
      <BeginForm view={view} consentText={consentText} onDone={() => onOpenChange(false)} />
    </Dialog>
  );
}

function BeginForm({ view, consentText, onDone }: { view: View; consentText: string; onDone: () => void }) {
  const router = useRouter();
  const ids = useId();
  const [online] = useState(canRecordOnline);
  const [mode, setMode] = useState<CaptureMode>(view.meeting.mode === "online" && online ? "online" : "in_person");
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState<"rec" | "notes" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [noMic, setNoMic] = useState(false);
  useEffect(() => void hasMicrophone().then((has) => !has && setNoMic(true)), []);

  const go = async (as: CaptureMode | "notes_only") => {
    if (busy) return;
    setBusy(as === "notes_only" ? "notes" : "rec");
    setError(null);
    let handle;
    if (as !== "notes_only") {
      try {
        handle = await acquireCapture(as);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        return setBusy(null);
      }
    }
    const r = await beginScheduledMeeting(view.id, { mode: as, consent: true, clientInfo: { userAgent: navigator.userAgent } });
    if (!r.ok) {
      handle?.stop();
      setError(r.error);
      return setBusy(null);
    }
    if (handle) setPendingCapture(view.id, handle);
    onDone();
    router.refresh();
  };
  return (
    <form onSubmit={(e) => (e.preventDefault(), consent && void go(mode))} className="flex flex-col gap-4">
      <fieldset className="flex flex-col gap-1.5">
        <legend className="mb-1.5 text-sm font-medium text-ink-2">How it&rsquo;s recorded</legend>
        {(["in_person", "online"] as const).map((v) => (
          <label key={v} className="flex cursor-pointer items-start gap-2.5 text-sm has-disabled:cursor-not-allowed has-disabled:opacity-50">
            <input type="radio" name={ids} checked={mode === v} disabled={v === "online" && !online} onChange={() => setMode(v)} className="mt-0.5 size-4 accent-(--accent)" />
            <span className="flex flex-col">
              <span className="font-medium text-ink">{v === "in_person" ? "In person" : "Online call"}</span>
              <span className="text-ink-3">{v === "in_person" ? "This device's microphone" : "The meeting tab and your microphone"}</span>
            </span>
          </label>
        ))}
        {!online ? <p className="text-sm text-ink-3">{ONLINE_NEEDS_CHROME}</p> : null}
      </fieldset>
      <div className="flex flex-col gap-3 border-t border-line-faint pt-3">
        <p className="text-sm text-ink-2">{consentText}</p>
        <label className="flex cursor-pointer items-start gap-2.5 text-sm font-medium text-ink">
          <input type="checkbox" required checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-0.5 size-4 shrink-0 accent-(--accent)" />I have told everyone in this meeting that it is being recorded
        </label>
      </div>
      {error || noMic ? (
        <div role="alert" className="flex items-start gap-2 rounded-md bg-danger-soft p-3 text-sm text-danger-ink">
          <IconAtRisk size={16} className="mt-px shrink-0" />
          <span>{error ?? NO_MIC}</span>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" disabled={busy === "notes"} onClick={() => void go("notes_only")} className="text-sm font-medium text-ink-2 underline-offset-4 hover:text-ink hover:underline disabled:opacity-50">
          {busy === "notes" ? "Opening…" : "Notes only, no recording"}
        </button>
        <span className="flex-1" />
        <DialogClose asChild>
          <Button variant="ghost">Cancel</Button>
        </DialogClose>
        <Button type="submit" variant="primary" disabled={!consent || Boolean(busy)}>
          {busy === "rec" ? "Starting…" : "Begin recording"}
        </Button>
      </div>
    </form>
  );
}
