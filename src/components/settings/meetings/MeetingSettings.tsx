"use client";

/*
 * Settings ▸ Organisation ▸ Meetings (docs/spec/7.3.md: Starting a meeting and consent, MT-5, MT-11, MT-14).
 * The firm-wide rules save field by field like the other organisation pages (owners and admins; members read them).
 * Templates and action-item destinations are shaped by every member (spec MT-5 logic 1, MT-11).
 * Server: src/server/meeting-actions.ts.
 */
import { useTranslations } from "next-intl";
import { useUserLocale } from "@/i18n/user-locale";
import { formatDate, formatDateTime } from "@/lib/format";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { consentFor, DEFAULT_MODEL, LANGUAGE_LABEL, type MeetingSettings, type SttProviderId } from "@/lib/meetings/settings";
import type { TaskFieldMap, TemplateSection } from "@/server/db/schema";
import { ServiceLogo, SERVICE_FOR } from "@/components/ui/ServiceLogo";
import { confirmAudioDeletion, getNotetakerStack, testSpeechEngine, updateMeetingSettings } from "@/server/meeting-actions";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Input, Textarea } from "@/components/ui/Input";
import { Switch } from "@/components/ui/Switch";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconNotetaker } from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";
import { AutoField, Section, saveOn, selectClass, useAutosave, useReadOnlyNote } from "../org/autosave";
import { MeetingTemplates } from "./MeetingTemplates";
import { YourNotes, type NotesPrefs } from "./YourNotes";
import { TaskTargets } from "./TaskTargets";

export type TemplateRow = {
  id: string;
  name: string;
  description: string | null;
  iconEmoji: string | null;
  sections: TemplateSection[];
  summaryInstructions: string | null;
  titlePattern: string;
  defaultMode: "in_person" | "online" | null;
  defaultLanguage: keyof typeof LANGUAGE_LABEL | null;
  defaultTaskTargetId: string | null;
  defaultAttendeeIds: string[];
  useCount: number;
};
export type TargetRow = { id: string; name: string; tableId: string; tableTitle: string; fieldMap: TaskFieldMap; isDefault: boolean; canAdd: boolean; canManage: boolean; canSetDefault: boolean; problems: string[] };
type AudioDue = {
  due: { id: string; meetingId: string; title: string; owner: string; heldAt: string | null; deleteAfter: string | null; bytes: number; error: string | null; confirmed: boolean }[];
  totalBytes: number;
  recordings: number;
};

function WhisperTest() {
  const t = useTranslations("settings.meetings");
  const router = useRouter();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  return (
    <div className="flex items-center gap-3 text-sm">
      <Button type="button" variant="secondary" disabled={pending} onClick={() => start(async () => {
        const r = await testSpeechEngine();
        setMsg(r.ok ? { ok: r.data.ok, text: r.data.message } : { ok: false, text: r.error });
        router.refresh(); // the status list above reflects a server the test just started
      })}>
        {pending ? t("testing") : t("test")}
      </Button>
      {msg ? <span role="status" className={msg.ok ? "text-success-ink" : "text-danger-ink"}>{msg.text}</span> : null}
    </div>
  );
}

/** Current Claude models; a stored id that isn't listed still shows. */
const MODELS = ["claude-sonnet-5-5", "claude-opus-5-5", "claude-haiku-5-5", "claude-fable-5-2"];

export const bytes = (n: number) => (n < 1e6 ? `${Math.max(0, Math.round(n / 1e3))} KB` : n < 1e9 ? `${(n / 1e6).toFixed(1)} MB` : `${(n / 1e9).toFixed(2)} GB`);
/** The browser's own zone: what these dates were printed in before. */
const here = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

export function MeetingSettingsPage({
  canManage,
  settings,
  server,
  templates,
  people,
  targets,
  canSetDefaultTarget,
  audio,
  prefs,
}: {
  /** The person's own choices for their notes. */
  prefs: NotesPrefs;
  canManage: boolean;
  settings: MeetingSettings;
  server: { configured: SttProviderId[]; fake: boolean; ai: boolean; groq: boolean; speech: { ok: boolean; hint: string | null; checks: { id: string; label: string; ok: boolean; detail: string }[] } };
  templates: TemplateRow[];
  people: { id: string; name: string; email?: string }[];
  targets: TargetRow[];
  /** Owners and admins: may set the default destination (the first one added becomes it). */
  canSetDefaultTarget: boolean;
  audio: AudioDue | null;
}) {
  const t = useTranslations("settings.meetings");
  const tc = useTranslations("settings");
  const readOnlyNote = useReadOnlyNote();
  const loc = useUserLocale();
  const [v, setV] = useState(settings);
  const [stack, setStack] = useState<{ auto: boolean; state: string; next: string | null } | null>(null);
  useEffect(() => void getNotetakerStack().then((r) => r.ok && setStack(r.data)), []);
  const { status, commit } = useAutosave(settings, (patch) => updateMeetingSettings(patch as Partial<MeetingSettings>), !canManage);
  const put = <K extends keyof MeetingSettings>(k: K, value: MeetingSettings[K], send = true) => {
    setV((s) => ({ ...s, [k]: value }));
    if (send) commit(k, { [k]: value });
  };
  const num = (k: "maxMeetingMinutes" | "maxUploadMb", label: string, min: number, max: number, hint: string) => (
    <AutoField label={label} hint={hint} status={status(k)}>
      {(p) => (
        <Input
          {...p}
          type="number"
          inputMode="numeric"
          min={min}
          max={max}
          value={v[k]}
          className="num w-32"
          onChange={(e) => put(k, Number(e.target.value), false)}
          {...saveOn((x) => {
            const n = Number(x);
            commit(k, { [k]: n }, Number.isInteger(n) && n >= min && n <= max ? null : t("wholeNumber", { min: String(min), max: String(max) }));
          })}
        />
      )}
    </AutoField>
  );

  const ready = server.configured.length > 0;
  const modelListed = MODELS.includes(v.summaryModel);

  return (
    <div className="flex flex-col gap-8">
      <div className="[&>section]:border-t-0 [&>section]:pt-0"><YourNotes prefs={prefs} /></div>
      <p className="text-sm text-ink-3">
        {t("howMeetingsAreRecorded")}{canManage ? null : ` ${t("anyoneCanShape", { note: readOnlyNote })}`}
      </p>

      <fieldset disabled={!canManage} className="contents">
        <Section title={t("speechService")} hint={server.groq ? t("turnsTheAudioIntoGroq") : t("turnsTheAudioInto")}>
          <div className="flex flex-col gap-2 text-sm">
            <div className="flex items-center gap-2">
              <span aria-hidden className={cx("size-2 shrink-0 rounded-full", ready ? "bg-success" : "bg-danger")} />
              <ServiceLogo id={SERVICE_FOR.whisper} size={16} label={t("whisper")} />
              <span className="font-medium text-ink">{t("localWhisperSherpa")}</span>
              <span className="text-ink-3">{ready ? t("setUpOnThisServer") : t("notSetUp")}</span>
            </div>
            <ul className="flex flex-col gap-1 border-l border-line pl-3 text-ink-2" aria-label={t("speechServiceStatus")}>
              {server.speech.checks.map((c) => (
                <li key={c.id} className="flex items-baseline gap-2">
                  <span aria-hidden className={cx("size-1.5 shrink-0 translate-y-[-1px] rounded-full", c.ok ? "bg-success" : "bg-warning")} />
                  <span>
                    {c.label}: <span className="text-ink-3">{c.detail}</span>
                  </span>
                </li>
              ))}
            </ul>
            <WhisperTest />
            {!ready ? (
              <p role="alert" className="text-danger-ink">
                {t("recordingAndUploadsOff")} {server.speech.hint ?? t("askWhoeverRuns")}
              </p>
            ) : null}
          </div>
          <AutoField label={t("defaultLanguage")} status={status("defaultLanguage")} hint={t("whatPeopleSpeakIn")} className="max-w-sm">
            {(p) => (
              <select {...p} value={v.defaultLanguage} className={selectClass} onChange={(e) => put("defaultLanguage", e.target.value as MeetingSettings["defaultLanguage"])}>
                {Object.keys(LANGUAGE_LABEL).map((k) => (
                  <option key={k} value={k}>
                    {tc(`languages.${k}`)}
                  </option>
                ))}
              </select>
            )}
          </AutoField>
        </Section>

        <Section title={t("aiSummaries")} hint={t("claudeWritesTheSummary")}>
          <AutoField label={t("model")} status={status("summaryModel")} className="max-w-sm">
            {(p) => (
              <select {...p} value={v.summaryModel} className={selectClass} onChange={(e) => put("summaryModel", e.target.value)}>
                {modelListed ? null : <option value={v.summaryModel}>{v.summaryModel}</option>}
                {MODELS.map((id) => (
                  <option key={id} value={id}>
                    {tc(`models.${id}`)}
                  </option>
                ))}
              </select>
            )}
          </AutoField>
          {server.ai ? (
            <p className="text-sm text-ink-3">{t("claudeKeyIsSetUp")}{v.summaryModel === DEFAULT_MODEL ? null : ` ${t("theDefaultIs", { model: DEFAULT_MODEL })}`}</p>
          ) : (
            <p role="alert" className="text-sm text-danger-ink">
              {t.rich("noClaudeKey", { code: () => <code className="num">{t("anthropicApiKey")}</code> })}
            </p>
          )}
          <AutoField label={t("summaryLanguage")} status={status("summaryLanguage")} className="max-w-sm">
            {(p) => (
              <select {...p} value={v.summaryLanguage} className={selectClass} onChange={(e) => put("summaryLanguage", e.target.value as MeetingSettings["summaryLanguage"])}>
                <option value="english">{t("alwaysEnglish")}</option>
                <option value="spoken">{t("theLanguagePeopleSpoke")}</option>
              </select>
            )}
          </AutoField>
        </Section>

        <Section title={t("consentNotice")} hint={t("shownInTheStart")}>
          <AutoField label={t("notice")} status={status("consentText")} hint={t("noticeHint")}>
            {(p) => <Textarea {...p} rows={4} value={v.consentText} maxLength={1000} onChange={(e) => put("consentText", e.target.value, false)} {...saveOn((x) => commit("consentText", { consentText: x.trim() }, x.trim().length < 20 ? t("noticeTooShort") : null))} />}
          </AutoField>
          <div className="flex flex-col gap-1.5">
            <span className="text-sm font-medium text-ink-2">{t("preview")}</span>
            <div className="rounded-sm border border-line bg-surface-sunken p-3 text-sm text-ink">
              <p>{consentFor(v)}</p>
              <label className="mt-2 flex items-center gap-2 text-ink-2">
                <input type="checkbox" disabled /> {t("iHaveToldEveryone")}
              </label>
            </div>
          </div>
        </Section>

        <Section title={t("notetaker")} hint={t("aBotThatJoins")}>
          <label className="flex items-center gap-2 text-base text-ink">
            <Switch checked={v.notetakerEnabled} onChange={(e) => put("notetakerEnabled", e.target.checked)} />
            <IconNotetaker size={18} className="text-ink-3" />
            {t("notetakerJoins")}
            {stack && stack.state !== "off" && (
              <Tooltip content={stack.auto ? t("startsAbout", { next: stack.next ? ` ${t("next", { when: formatDateTime(stack.next, loc, Intl.DateTimeFormat().resolvedOptions(), { year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit" }) })}` : "" }) : t("runsUntil")}>
                <span className="text-sm text-ink-3">{["running", "starting", "stopped"].includes(stack.state) ? t(`service.${stack.state}`) : null}{stack.auto ? ` · ${t("auto")}` : ""}</span>
              </Tooltip>
            )}
          </label>
          <AutoField label={t("nameInTheCall")} status={status("notetakerName")} hint={t("n2To60Characters")} className="max-w-sm">
            {(p) => (
              <Input
                {...p}
                value={v.notetakerName}
                maxLength={60}
                onChange={(e) => put("notetakerName", e.target.value, false)}
                {...saveOn((x) => commit("notetakerName", { notetakerName: x.trim() }, x.trim().length < 2 ? t("nameTooShort") : null))}
              />
            )}
          </AutoField>
        </Section>

        <Section title={t("askAcrossMeetings")} hint={t("aSearchBoxOn")}>
          <label className="flex items-center gap-2 text-base text-ink">
            <input type="checkbox" checked={v.askEnabled} onChange={(e) => put("askEnabled", e.target.checked)} className="size-4 accent-(--accent)" />
            {t("letMembersAskQuestions")}
          </label>
        </Section>

        <Section title={t("limits")}>
          <div className="grid gap-4 min-[640px]:grid-cols-2">
            {num("maxMeetingMinutes", t("longestRecording"), 30, 360, t("recordingStops"))}
            {num("maxUploadMb", t("largestUpload"), 50, 2000, t("forUploaded"))}
          </div>
        </Section>
      </fieldset>

      {audio ? <AudioDueList audio={audio} /> : null}
      <MeetingTemplates templates={templates} people={people} targets={targets} />
      <TaskTargets targets={targets} canSetDefault={canSetDefaultTarget} />
    </div>
  );
}

/** Admins: audio past its date, waiting for a person to confirm (spec MT-14 logic 3–4). Metadata only. */
function AudioDueList({ audio }: { audio: AudioDue }) {
  const t = useTranslations("settings.meetings");
  const router = useRouter();
  const [pending, start] = useTransition();
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [confirming, setConfirming] = useState<string[] | null>(null);
  const [error, setError] = useState<string>();
  const open = audio.due.filter((d) => !d.confirmed);
  const run = (fn: () => Promise<{ ok: boolean; error?: string }>, after?: () => void) =>
    start(async () => {
      setError(undefined);
      const r = await fn();
      if (!r.ok) return setError(r.error);
      after?.();
      router.refresh();
    });
  const titleOf = (id: string) => audio.due.find((d) => d.id === id)?.title || t("untitledMeeting");
  const loc = useUserLocale();
  const fmtDay = (s: string | null) => (s ? formatDate(s, loc, { locale: "en-IN", timeZone: here() }, { day: "numeric", month: "short", year: "numeric" }) : "—");
  const th = "h-8 px-2 text-left text-xs font-medium text-ink-3";

  return (
    <Section title={t("audioWaitingForDeletion")} hint={t("audioHint", { size: bytes(audio.totalBytes), recordings: audio.recordings, due: audio.due.length })}>
      {error ? (
        <p role="alert" className="text-sm text-danger-ink">
          {error}
        </p>
      ) : null}
      {audio.due.length ? (
        <>
          <div className="relative overflow-x-auto">
            <table className="w-full min-w-[640px] border-collapse text-sm" aria-busy={pending || undefined}>
              <thead>
                <tr className="border-b border-line">
                  <th scope="col" className={cx(th, "w-8")}>
                    <input
                      type="checkbox"
                      aria-label={t("selectAll")}
                      checked={open.length > 0 && open.every((d) => picked.has(d.id))}
                      onChange={(e) => setPicked(new Set(e.target.checked ? open.map((d) => d.id) : []))}
                    />
                  </th>
                  <th scope="col" className={th}>{t("meeting")}</th>
                  <th scope="col" className={th}>{t("owner")}</th>
                  <th scope="col" className={th}>{t("held")}</th>
                  <th scope="col" className={th}>{t("due")}</th>
                  <th scope="col" className={cx(th, "text-right")}>{t("size")}</th>
                  <th scope="col" className={th}>
                    <span className="sr-only">{t("actions")}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {audio.due.map((d) => (
                  <tr key={d.id} className="h-10 border-b border-line-faint align-middle">
                    <td className="px-2">
                      <input
                        type="checkbox"
                        aria-label={t("selectTitle", { title: d.title || t("untitledMeeting") })}
                        disabled={d.confirmed}
                        checked={picked.has(d.id)}
                        onChange={(e) => setPicked((s) => (e.target.checked ? new Set(s).add(d.id) : new Set([...s].filter((x) => x !== d.id))))}
                      />
                    </td>
                    <td className="max-w-56 px-2">
                      <span className="block truncate font-medium text-ink">{d.title || t("untitledMeeting")}</span>
                      {d.error ? <span className="block text-xs text-danger-ink">{d.error}</span> : null}
                    </td>
                    <td className="max-w-32 truncate px-2 text-ink-2">{d.owner}</td>
                    <td className="num px-2 whitespace-nowrap text-ink-2">{fmtDay(d.heldAt)}</td>
                    <td className="num px-2 whitespace-nowrap text-ink-2">{fmtDay(d.deleteAfter)}</td>
                    <td className="num px-2 text-right text-ink-2">{bytes(d.bytes)}</td>
                    <td className="px-2">
                      {d.confirmed ? (
                        <span className="text-ink-3">{t("deleting")}</span>
                      ) : (
                        <span className="flex items-center justify-end gap-1">
                          <Button size="sm" variant="ghost" disabled={pending} onClick={() => setConfirming([d.id])}>
                            {t("deleteNow")}
                          </Button>
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div>
            <Button variant="danger" disabled={!picked.size || pending} onClick={() => setConfirming([...picked])}>
              {t("deleteSelectedAudio")}{picked.size ? ` (${picked.size})` : ""}
            </Button>
          </div>
        </>
      ) : (
        <p className="text-sm text-ink-3">{t("nothingIsWaitingAudio")}</p>
      )}
      {confirming ? (
        <Dialog
          open
          onOpenChange={(o) => !o && setConfirming(null)}
          title={confirming.length === 1 ? t("deleteAudioOf", { title: titleOf(confirming[0]!) }) : t("deleteAudioOfMany", { count: confirming.length })}
          description={t("thisCantBeUndone")}
          footer={
            <>
              <Button variant="ghost" onClick={() => setConfirming(null)}>
                {t("cancel")}
              </Button>
              <Button variant="danger" disabled={pending} onClick={() => run(() => confirmAudioDeletion(confirming), () => (setConfirming(null), setPicked(new Set())))}>
                {t("deleteAudio")}
              </Button>
            </>
          }
        />
      ) : null}
    </Section>
  );
}
