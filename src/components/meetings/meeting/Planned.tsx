"use client";

/*
 * 7.3 Planned meetings on their page: Reschedule (date, start, length) and Begin recording (consent first, as Start).
 * The microphone is asked for before beginScheduledMeeting, so a refusal leaves the meeting planned.
 * "Since last time": what the earlier meetings of this kind left open, read after the page is shown.
 */
import { useEffect, useId, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/Button";
import { Dialog, DialogClose } from "@/components/ui/Dialog";
import { Field, Input, fieldClass } from "@/components/ui/Input";
import { cx } from "@/components/ui/cx";
import { IconAtRisk } from "@/components/ui/icons";
import { beginScheduledMeeting, meetingBrief, updateMeetingDetails } from "@/server/meeting-actions";
import type { BriefPoint, MeetingBrief } from "@/server/meetings/brief";
import { useUserLocale } from "@/i18n/user-locale";
import { acquireCapture, hasMicrophone, NO_MIC, setPendingCapture, type CaptureMode } from "../live/capture";
import { useCaptureText } from "../live/captureText";
import { dayKey } from "../list/group";
import { zonedToUtc } from "../list/sections";
import { act, fmtDate, type View } from "./shared";
import { useErrorText } from "@/components/ui/useErrorText";

const LENGTHS = [15, 30, 45, 60, 90, 120, 180];
const hm = (d: Date, timeZone: string) => new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone }).format(d);

export function RescheduleDialog({ view, open, onOpenChange, fail, onDone }: { view: View; open: boolean; onOpenChange: (o: boolean) => void; fail: (m: string) => void; onDone: () => void }) {
  const t = useTranslations("meetings.planned");
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t("reschedule")} className="max-w-md">
      <RescheduleForm view={view} fail={fail} onClose={() => onOpenChange(false)} onDone={onDone} />
    </Dialog>
  );
}

function RescheduleForm({ view, fail, onClose, onDone }: { view: View; fail: (m: string) => void; onClose: () => void; onDone: () => void }) {
  const t = useTranslations("meetings.planned");
  const tz = view.meeting.timeZone ?? view.timeZone;
  const start = new Date(view.meeting.heldAt);
  const len = view.meeting.scheduledEnd ? Math.round((Date.parse(view.meeting.scheduledEnd) - start.getTime()) / 60_000) : 30;
  const today = useMemo(() => dayKey(new Date(), tz), [tz]);
  const [date, setDate] = useState(dayKey(start, tz));
  const [time, setTime] = useState(hm(start, tz));
  const [minutes, setMinutes] = useState(len);
  const [busy, setBusy] = useState(false);
  const at = zonedToUtc(date, time, tz);
  const error = !at ? t("pickStart") : at.getTime() < Date.now() - 60_000 ? t("passed") : null;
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
        <Field label={t("date")} className="col-span-2">{(f) => <Input {...f} type="date" value={date} min={today} onChange={(e) => setDate(e.target.value)} className="num" />}</Field>
        <Field label={t("starts")}>{(f) => <Input {...f} type="time" step={300} value={time} onChange={(e) => setTime(e.target.value)} className="num" />}</Field>
        <Field label={t("length")}>
          {(f) => (
            <select {...f} value={minutes} onChange={(e) => setMinutes(Number(e.target.value))} className={cx(fieldClass, "num border-line-input h-11 px-2.5 text-base min-[768px]:h-8")}>
              {lengths.map((n) => (
                <option key={n} value={n}>
                  {n < 60 ? t("minutes", { count: n }) : t("hours", { count: String(n / 60) })}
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
        <p className="text-sm text-ink-3">{t("zone", { zone: tz.replace("_", " ") })}</p>
      )}
      <div className="flex justify-end gap-2">
        <DialogClose asChild>
          <Button variant="ghost">{t("cancel")}</Button>
        </DialogClose>
        <Button type="submit" variant="primary" disabled={Boolean(error) || busy}>
          {busy ? t("saving") : t("save")}
        </Button>
      </div>
    </form>
  );
}

export function BeginDialog({ view, consentText, open, onOpenChange }: { view: View; consentText: string; open: boolean; onOpenChange: (o: boolean) => void }) {
  const t = useTranslations("meetings.planned");
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t("startRecording")} description={t("startBody")} className="max-w-lg">
      <BeginForm view={view} consentText={consentText} onDone={() => onOpenChange(false)} />
    </Dialog>
  );
}

function BeginForm({ view, consentText, onDone }: { view: View; consentText: string; onDone: () => void }) {
  const errText = useErrorText();
  const t = useTranslations("meetings.planned");
  const captureText = useCaptureText();
  const router = useRouter();
  const ids = useId();
  const online = true; // online records the microphone; call audio is added from the live view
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
        setError(errText(err));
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
        <legend className="mb-1.5 text-sm font-medium text-ink-2">{t("how")}</legend>
        {(["in_person", "online"] as const).map((v) => (
          <label key={v} className="flex cursor-pointer items-start gap-2.5 text-sm has-disabled:cursor-not-allowed has-disabled:opacity-50">
            <input type="radio" name={ids} checked={mode === v} disabled={v === "online" && !online} onChange={() => setMode(v)} className="mt-0.5 size-4 accent-(--accent)" />
            <span className="flex flex-col">
              <span className="font-medium text-ink">{v === "in_person" ? t("inPerson") : t("online")}</span>
              <span className="text-ink-3">{v === "in_person" ? t("deviceMic") : t("yourMic")}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <div className="flex flex-col gap-3 border-t border-line-faint pt-3">
        <p className="text-sm text-ink-2">{consentText}</p>
        <label className="flex cursor-pointer items-start gap-2.5 text-sm font-medium text-ink">
          <input type="checkbox" required checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-0.5 size-4 shrink-0 accent-(--accent)" />{t("consent")}
        </label>
      </div>
      {error || noMic ? (
        <div role="alert" className="flex items-start gap-2 rounded-md bg-danger-soft p-3 text-sm text-danger-ink">
          <IconAtRisk size={16} className="mt-px shrink-0" />
          <span>{captureText(error ?? NO_MIC)}</span>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" disabled={busy === "notes"} onClick={() => void go("notes_only")} className="text-sm font-medium text-ink-2 underline-offset-4 hover:text-ink hover:underline disabled:opacity-50">
          {busy === "notes" ? t("opening") : t("notesOnly")}
        </button>
        <span className="flex-1" />
        <DialogClose asChild>
          <Button variant="ghost">{t("cancel")}</Button>
        </DialogClose>
        <Button type="submit" variant="primary" disabled={!consent || Boolean(busy)}>
          {busy === "rec" ? t("starting") : t("startRecording")}
        </Button>
      </div>
    </form>
  );
}

const briefLink = "flex min-h-11 flex-col justify-center rounded-sm py-1 text-sm text-ink hover:underline focus-visible:outline-2 focus-visible:outline-(--accent-mark) min-[768px]:min-h-0";

/**
 * What the earlier meetings of this kind left behind: the last one, what is still open, what was decided and asked.
 * It is read after the page is shown and takes no room until there is something to show.
 */
export function SinceLastTime({ view }: { view: View }) {
  const t = useTranslations("meetings.brief");
  const loc = useUserLocale();
  const ids = useId();
  const [brief, setBrief] = useState<MeetingBrief | null>(null);
  useEffect(() => {
    let on = true;
    void meetingBrief(view.id).then((r) => on && r.ok && setBrief(r.data), () => {});
    return () => void (on = false);
  }, [view.id]);
  if (!brief) return null;
  const day = (iso: string) => fmtDate(iso, view.timeZone, { day: "numeric", month: "short" }, loc);
  const list = (title: string, points: BriefPoint[]) =>
    points.length ? (
      <div className="flex flex-col">
        <h3 className="text-xs font-medium text-ink-3">{title}</h3>
        <ul>
          {points.map((p, i) => (
            <li key={i}><Link href={p.href} className={briefLink}>{p.text}</Link></li>
          ))}
        </ul>
      </div>
    ) : null;
  return (
    <section aria-labelledby={ids} className="flex flex-col gap-3 border-t border-line-faint pt-4">
      <h2 id={ids} className="text-sm font-medium text-ink-2">{t("title")}</h2>
      <Link href={`/meetings/${brief.last.id}`} className={briefLink}>
        <span><span className="font-medium">{brief.last.title || t("untitled")}</span> <span className="num text-ink-3">{day(brief.last.heldAt)}</span></span>
        {brief.last.line ? <span className="text-ink-2">{brief.last.line}</span> : null}
      </Link>
      {brief.open.length ? (
        <div className="flex flex-col">
          <h3 className="text-xs font-medium text-ink-3">{t("open")}</h3>
          <ul>
            {brief.open.map((i) => {
              const due = i.due ? (/^\d{4}-\d\d-\d\d$/.test(i.due) ? day(i.due) : i.due) : null;
              const meta = [i.owner, i.task?.status].filter(Boolean).join(" · ");
              return (
                <li key={i.id}>
                  <Link href={i.href} className={briefLink}>
                    <span>{i.task?.title ?? i.text}</span>
                    {meta || due ? (
                      <span className="text-xs text-ink-3">
                        {meta}
                        {meta && due ? " · " : null}
                        {due ? <span className={i.overdue ? "text-danger-ink" : undefined}>{i.overdue ? t("overdue", { date: due }) : t("due", { date: due })}</span> : null}
                      </span>
                    ) : null}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
      {list(t("decided"), brief.decisions)}
      {list(t("questions"), brief.questions)}
    </section>
  );
}
