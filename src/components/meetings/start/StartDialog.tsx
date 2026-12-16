"use client";

/*
 * 7.3 Start new meeting (spec "Starting a meeting and consent", MT-14). The browser asks for the microphone (and the
 * meeting tab online) BEFORE startMeeting, so a refusal leaves no meeting behind; the streams go to the live view
 * through setPendingCapture. The consent box is required every time and never remembered: the form mounts fresh
 * with each open.
 */
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog, DialogClose } from "@/components/ui/Dialog";
import { Segmented } from "@/components/ui/Segmented";
import { Field, Input, fieldClass } from "@/components/ui/Input";
import { cx } from "@/components/ui/cx";
import { IconAtRisk, IconCheck, IconCopy, IconInfo } from "@/components/ui/icons";
import { Tooltip } from "@/components/ui/Tooltip";
import { LANGUAGE_LABEL } from "@/lib/meetings/settings";
import { titleFromPattern } from "@/lib/meetings/templates";
import { addAttendees, startMeeting } from "@/server/meeting-actions";
import { acquireCapture, canRecordOnline, hasMicrophone, NO_MIC, ONLINE_NEEDS_CHROME, setPendingCapture, type CaptureMode } from "../live/capture";
import { AttendeePicker, type Attendee, type Person } from "./AttendeePicker";
import type { PageRef } from "./PagePicker";
import { ClientPicker } from "./ClientPicker";
import { ContextPicker, contextHint, contextInput, type ContextValue } from "./ContextPicker";
import { PlatformNote, PlatformSelect, type PlatformChoice, type PlatformState } from "./PlatformPicker";

export type Language = keyof typeof LANGUAGE_LABEL;
export type TemplateOption = {
  id: string;
  name: string;
  iconEmoji: string | null;
  titlePattern: string;
  defaultMode: "in_person" | "online" | null;
  defaultLanguage: Language | null;
  defaultAttendeeIds: string[];
};
/** What both dialogs need from the page. Templates come most used first. */
export type MeetingFormContext = { templates: TemplateOption[]; people: Person[]; defaultLanguage: Language; timeZone: string; aiReady: boolean; platforms: PlatformState[]; defaultPlatform: PlatformChoice; isAdmin: boolean; teamspaces: { id: string; name: string; canAdd: boolean }[] };

export const selectClass = cx(fieldClass, "border-line-input h-11 px-2.5 text-base min-[768px]:h-8");
export const checkboxClass = "mt-0.5 size-4 shrink-0 accent-(--accent)";
/** Footer that stays at the bottom of the scrolling dialog (Dialog pads p-6, p-5 on phones). */
export const stickyFooter = "sticky bottom-0 z-10 -mx-5 -mb-5 flex flex-wrap items-center gap-2 border-t border-line bg-overlay px-5 py-3 sm:-mx-6 sm:-mb-6 sm:px-6";

/** A small (i) whose text lives in a tooltip, for help that would otherwise be a line under a field. */
export function InfoTip({ text }: { text: string }) {
  return (
    <Tooltip content={text}>
      <button type="button" aria-label={text} className="inline-flex size-5 items-center justify-center rounded-full text-ink-3 hover:text-ink">
        <IconInfo size={14} />
      </button>
    </Tooltip>
  );
}

const CAPTURE_HELP = "Join Meet, Teams or Zoom in a Chrome or Edge tab, pick that tab and tick “Also share tab audio”. Desktop apps: share the screen with system audio (Windows, ChromeOS; not Mac). Safari and Firefox can't share sound: use Chrome or Edge, or upload a recording. Your mic is saved as you; others are split into Speaker 1, 2 … when you stop.";
const RECORDING_MESSAGE = "This meeting is being recorded";

export const attendeesFor = (t: TemplateOption | undefined, people: Person[]): Attendee[] => (t?.defaultAttendeeIds ?? []).filter((id) => people.some((p) => p.id === id)).map((userId) => ({ userId }));

/** The template's title pattern, or the plain one when no type is picked. */
export const autoTitle = (t: TemplateOption | undefined, page: PageRef | null, at: Date, timeZone: string) =>
  titleFromPattern(t?.titlePattern ?? "{template}, {date}", { template: t?.name ?? "Meeting", project: page?.title, at, timeZone });

export function TemplateSelect({ templates, value, onChange, id }: { templates: TemplateOption[]; value: string; onChange: (id: string) => void; id?: string }) {
  return (
    <select id={id} value={value} onChange={(e) => onChange(e.target.value)} className={selectClass}>
      {templates.map((t) => (
        <option key={t.id} value={t.id}>
          {t.iconEmoji ? `${t.iconEmoji}  ` : ""}
          {t.name}
        </option>
      ))}
      <option value="">No type</option>
    </select>
  );
}

export function LanguageSelect({ value, onChange, id }: { value: Language; onChange: (l: Language) => void; id?: string }) {
  return (
    <select id={id} value={value} onChange={(e) => onChange(e.target.value as Language)} className={selectClass}>
      {(Object.keys(LANGUAGE_LABEL) as Language[]).map((l) => (
        <option key={l} value={l}>
          {LANGUAGE_LABEL[l]}
        </option>
      ))}
    </select>
  );
}

/** Where "New meeting" was pressed: inside a teamspace or on a page or row. Sent as the meeting's context. */
export type StartContext = { type: "teamspace" | "page"; id: string; name: string };

export function StartDialog({ open, onOpenChange, consentText, startContext, platform, onPlatform, ...ctx }: MeetingFormContext & { open: boolean; onOpenChange: (open: boolean) => void; consentText: string; startContext?: StartContext | null; platform: PlatformChoice; onPlatform: (p: PlatformChoice) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Start new meeting" className="max-w-xl">
      <StartForm {...ctx} consentText={consentText} startContext={startContext ?? null} platform={platform} onPlatform={onPlatform} />
    </Dialog>
  );
}

function StartForm({ templates, people, defaultLanguage, timeZone, platforms, isAdmin, teamspaces, consentText, startContext, platform, onPlatform }: MeetingFormContext & { consentText: string; startContext: StartContext | null; platform: PlatformChoice; onPlatform: (p: PlatformChoice) => void }) {
  const router = useRouter();
  const [templateId, setTemplateId] = useState(templates[0]?.id ?? "");
  const t = templates.find((x) => x.id === templateId);
  const [online] = useState(canRecordOnline);
  const [mode, setMode] = useState<CaptureMode>(online ? "online" : "in_person");
  const [language, setLanguage] = useState<Language>(t?.defaultLanguage ?? defaultLanguage);
  const [attendees, setAttendees] = useState<Attendee[]>(() => attendeesFor(t, people));
  const [context, setContext] = useState<ContextValue>(startContext?.type === "teamspace" ? { type: "teamspace", id: startContext.id, name: startContext.name } : startContext?.type === "page" ? { type: "page", id: startContext.id, title: startContext.name } : { type: "personal" });
  const page: PageRef | null = context.type === "page" && context.id ? { id: context.id, title: context.title } : null;
  const [clients, setClients] = useState<string[]>([]);
  const [title, setTitle] = useState<string | null>(null); // null: follows the template's pattern
  const [customUrl, setCustomUrl] = useState("");
  const [waitingRoom, setWaitingRoom] = useState(false);
  const [consent, setConsent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [noMic, setNoMic] = useState(false);
  const [micFailed, setMicFailed] = useState(false); // refused, missing or silent mic: offer notes only
  const [busy, setBusy] = useState<"start" | "notes" | null>(null);
  const [copied, setCopied] = useState(false);
  const skipped = useRef(false); // "Notes only" chosen while the microphone prompt was still open

  useEffect(() => void hasMicrophone().then((has) => !has && setNoMic(true)), []);

  const pickTemplate = (id: string) => {
    const next = templates.find((x) => x.id === id);
    setTemplateId(id);
    setLanguage(next?.defaultLanguage ?? defaultLanguage);
    setAttendees(attendeesFor(next, people));
  };
  const shownTitle = title ?? autoTitle(t, page, new Date(), timeZone);
  const input = (m: CaptureMode | "notes_only") => ({ templateId: templateId || null, title: shownTitle.trim(), mode: m, language, attendees, context: contextInput(context), platform: platform === "none" || mode === "in_person" ? null : platform, customUrl: platform === "other" ? customUrl.trim() : undefined, options: waitingRoom && mode === "online" ? { waitingRoom: true } : undefined, consent: true });
  /** Clients are added once the meeting exists (the owner may); a refusal doesn't undo the meeting. */
  const addClients = (meetingId: string) => (clients.length ? addAttendees(meetingId, { userIds: clients }).then(() => undefined) : Promise.resolve());

  const start = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!consent || busy) return;
    if (mode === "online" && platform === "other" && !/^https:\/\/\S+$/.test(customUrl.trim())) return setError("Paste the meeting link (it must start with https://).");
    setBusy("start");
    setError(null);
    let handle;
    try {
      handle = await acquireCapture(mode);
    } catch (err) {
      if (skipped.current) return;
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === NO_MIC) setNoMic(true);
      setMicFailed(true);
      setError(msg);
      return setBusy(null);
    }
    if (skipped.current) return handle.stop();
    const r = await startMeeting({ ...input(mode), clientInfo: { userAgent: navigator.userAgent } });
    if (!r.ok) {
      handle.stop();
      setError(r.error);
      return setBusy(null);
    }
    setPendingCapture(r.data.meetingId, handle);
    await addClients(r.data.meetingId);
    router.push(`/meetings/${r.data.meetingId}`);
  };

  const notesOnly = async () => {
    if (busy === "notes") return;
    skipped.current = true;
    setBusy("notes");
    setError(null);
    const r = await startMeeting(input("notes_only"));
    if (!r.ok) return (setError(r.error), setBusy(null), void (skipped.current = false));
    await addClients(r.data.meetingId);
    router.push(`/meetings/${r.data.meetingId}`);
  };

  return (
    <form onSubmit={start} className="flex flex-col gap-4">
      <Input aria-label="Title" placeholder="Title" value={shownTitle} maxLength={200} onChange={(e) => setTitle(e.target.value)} />

      {mode === "online" ? (
      <div className="flex flex-col gap-1.5">
        <Field label="Video link">{(f) => <PlatformSelect {...f} value={platform} onChange={onPlatform} platforms={platforms} />}</Field>
        <PlatformNote choice={platform} platforms={platforms} isAdmin={isAdmin} />
        {platform === "other" ? <Field label="Meeting link">{(f) => <Input {...f} value={customUrl} maxLength={1000} placeholder="https://" onChange={(e) => setCustomUrl(e.target.value)} />}</Field> : null}
      </div>
      ) : null}

      <fieldset className="flex flex-col gap-2">
        <div className="flex items-center gap-2">
          <Segmented
            label="How it's recorded"
            value={mode}
            onChange={setMode}
            options={[
              { value: "in_person", label: "In person", title: "This device's microphone" },
              { value: "online", label: "Online", title: "The meeting tab and your microphone", disabled: !online },
            ]}
          />
          {mode === "online" ? <InfoTip text={CAPTURE_HELP} /> : null}
        </div>
        {!online ? <p className="text-sm text-ink-3">{ONLINE_NEEDS_CHROME}</p> : null}
      </fieldset>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Type">{(f) => <TemplateSelect {...f} templates={templates} value={templateId} onChange={pickTemplate} />}</Field>
        <Field label="Language">{(f) => <LanguageSelect {...f} value={language} onChange={setLanguage} />}</Field>
      </div>
      <div className="flex flex-col gap-1.5">
        <span className="text-sm font-medium text-ink-2">Attendees</span>
        <AttendeePicker people={people} value={attendees} onChange={setAttendees} />
      </div>
      <ClientPicker value={clients} onChange={setClients} />
      <Field label={<span className="inline-flex items-center gap-1">Where it lives <InfoTip text={contextHint(context)} /></span>}>{(f) => <ContextPicker id={f.id} value={context} onChange={setContext} teamspaces={teamspaces} />}</Field>
      {mode === "online" && ["zoom", "teams", "webex"].includes(platform) ? (
        <label className="flex items-start gap-2 text-sm text-ink-2">
          <input type="checkbox" className={checkboxClass} checked={waitingRoom} onChange={(e) => setWaitingRoom(e.target.checked)} />
          Waiting room: people wait until the host lets them in
        </label>
      ) : null}
      {mode === "online" ? (
        <Button
          size="sm"
          variant="secondary"
          className="self-start"
          icon={copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
          onClick={() => void navigator.clipboard.writeText(RECORDING_MESSAGE).then(() => (setCopied(true), setTimeout(() => setCopied(false), 2000)))}
        >
          {copied ? "Copied" : "Copy recording notice for the call chat"}
        </Button>
      ) : null}

      <label title={consentText} className="flex cursor-pointer items-start gap-2.5 text-sm font-medium text-ink">
        <input type="checkbox" required className={checkboxClass} checked={consent} onChange={(e) => setConsent(e.target.checked)} />
        Everyone knows this is recorded
      </label>

      {error || noMic ? (
        <div role="alert" className="flex items-start gap-2 rounded-md bg-danger-soft p-3 text-sm text-danger-ink">
          <IconAtRisk size={16} className="mt-px shrink-0" />
          <div className="flex flex-col items-start gap-2">
            <span>{error ?? NO_MIC}</span>
            {noMic || micFailed ? (
              <Button size="sm" onClick={() => void notesOnly()} disabled={Boolean(busy)}>
                Take notes without recording
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      <div className={stickyFooter}>
        <button type="button" onClick={() => void notesOnly()} disabled={busy === "notes"} className="text-sm font-medium text-ink-2 underline-offset-4 hover:text-ink hover:underline disabled:opacity-50">
          {busy === "notes" ? "Opening…" : "Notes only"}
        </button>
        <span className="flex-1" />
        <DialogClose asChild>
          <Button variant="ghost">Cancel</Button>
        </DialogClose>
        <Button type="submit" variant="primary" disabled={!consent || Boolean(busy) || (context.type === "page" && !context.id)}>
          {busy === "start" ? "Starting…" : "Start meeting"}
        </Button>
      </div>
    </form>
  );
}
