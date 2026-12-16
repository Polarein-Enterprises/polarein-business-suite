"use client";

/*
 * Settings ▸ Organisation ▸ Meetings (docs/spec/7.3.md: Starting a meeting and consent, MT-5, MT-11, MT-14).
 * The firm-wide rules save field by field like the other organisation pages (owners and admins; members read them).
 * Templates and action-item destinations are shaped by every member (spec MT-5 logic 1, MT-11).
 * Server: src/server/meeting-actions.ts.
 */
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { consentFor, DEFAULT_MODEL, LANGUAGE_LABEL, RETENTION_DAYS, type MeetingSettings, type SttProviderId } from "@/lib/meetings/settings";
import type { TaskFieldMap, TemplateSection } from "@/server/db/schema";
import { ServiceLogo, SERVICE_FOR } from "@/components/ui/ServiceLogo";
import { Tooltip } from "@/components/ui/Tooltip";
import { confirmAudioDeletion, extendAudioRetention, testLocalWhisper, updateMeetingSettings } from "@/server/meeting-actions";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Input, Textarea } from "@/components/ui/Input";
import { cx } from "@/components/ui/cx";
import { AutoField, READ_ONLY_NOTE, Section, saveOn, selectClass, useAutosave } from "../org/autosave";
import { MeetingTemplates } from "./MeetingTemplates";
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
  useCount: number;
};
export type TargetRow = { id: string; name: string; tableId: string; tableTitle: string; fieldMap: TaskFieldMap; isDefault: boolean; canAdd: boolean; problems: string[] };
type AudioDue = {
  due: { id: string; meetingId: string; title: string; owner: string; heldAt: string | null; deleteAfter: string | null; bytes: number; error: string | null; confirmed: boolean }[];
  totalBytes: number;
  recordings: number;
};

function WhisperTest() {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  return (
    <div className="flex items-center gap-3 text-sm">
      <Button type="button" variant="secondary" disabled={pending} onClick={() => start(async () => {
        const r = await testLocalWhisper();
        setMsg(r.ok ? { ok: r.data.ok, text: r.data.message } : { ok: false, text: r.error });
      })}>
        {pending ? "Testing…" : "Test Local Whisper"}
      </Button>
      {msg ? <span role="status" className={msg.ok ? "text-success-ink" : "text-danger-ink"}>{msg.text}</span> : null}
    </div>
  );
}

const PROVIDERS: Record<SttProviderId, string> = { deepgram: "Deepgram", sarvam: "Sarvam", whisper: "Local Whisper (free, on this server)", "dev-fake": "Fake (development only)" };
const PROVIDER_KEY: Record<SttProviderId, string> = { deepgram: "DEEPGRAM_API_KEY", sarvam: "SARVAM_API_KEY", whisper: "WHISPER_BIN and WHISPER_MODEL", "dev-fake": "PBS_STT_FAKE=1" };
/** Current Claude models; a stored id that isn't listed still shows. */
const MODELS = [
  ["claude-sonnet-5-5", "Claude Sonnet 5.5 (recommended)"],
  ["claude-opus-5-5", "Claude Opus 5.5"],
  ["claude-haiku-5-5", "Claude Haiku 5.5 (fastest, cheapest)"],
  ["claude-fable-5-2", "Claude Fable 5.2 (most capable, costly)"],
] as const;

export const bytes = (n: number) => (n < 1e6 ? `${Math.max(0, Math.round(n / 1e3))} KB` : n < 1e9 ? `${(n / 1e6).toFixed(1)} MB` : `${(n / 1e9).toFixed(2)} GB`);
const day = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric" });
const fmtDay = (s: string | null) => (s ? day.format(new Date(s)) : "—");

export function MeetingSettingsPage({
  canManage,
  settings,
  server,
  templates,
  targets,
  audio,
}: {
  canManage: boolean;
  settings: MeetingSettings;
  server: { configured: SttProviderId[]; fake: boolean; ai: boolean };
  templates: TemplateRow[];
  targets: TargetRow[];
  audio: AudioDue | null;
}) {
  const [v, setV] = useState(settings);
  const { status, commit } = useAutosave(settings, (patch) => updateMeetingSettings(patch as Partial<MeetingSettings>), !canManage);
  const put = <K extends keyof MeetingSettings>(k: K, value: MeetingSettings[K], send = true) => {
    setV((s) => ({ ...s, [k]: value }));
    if (send) commit(k, { [k]: value });
  };
  const num = (k: "audioReminderDays" | "maxMeetingMinutes" | "maxUploadMb", label: string, min: number, max: number, hint: string) => (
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
            commit(k, { [k]: n }, Number.isInteger(n) && n >= min && n <= max ? null : `Enter a whole number from ${min} to ${max}.`);
          })}
        />
      )}
    </AutoField>
  );

  const providers = (Object.keys(PROVIDERS) as SttProviderId[]).filter((p) => p !== "dev-fake" || server.fake || v.sttProvider === "dev-fake");
  const chosen = v.sttProvider;
  const effective = chosen && server.configured.includes(chosen) ? chosen : (server.configured[0] ?? null);
  const modelListed = MODELS.some(([id]) => id === v.summaryModel);

  return (
    <div className="flex flex-col gap-8">
      <p className="text-sm text-ink-3">
        How meetings are recorded, transcribed and summarised in this organisation.{canManage ? null : ` ${READ_ONLY_NOTE} Anyone can shape the templates and destinations below.`}
      </p>

      <fieldset disabled={!canManage} className="contents">
        <Section title="Speech service" hint="Turns the audio into a transcript. API keys live on the server and are never shown here.">
          <AutoField label="Service" status={status("sttProvider")} className="max-w-sm">
            {(p) => (
              <div {...p} role="radiogroup" aria-label="Service" className="flex flex-wrap gap-1.5">
                {[null, ...providers].map((id) => {
                  const name = id ? PROVIDERS[id] : "Automatic (first one set up)";
                  const on = (chosen ?? null) === id;
                  return (
                    <Tooltip key={id ?? "auto"} content={name}>
                      <button type="button" role="radio" aria-checked={on} aria-label={name} onClick={() => put("sttProvider", id)} className={cx("inline-flex h-8 min-w-9 items-center justify-center rounded-sm border px-2.5 text-sm", on ? "border-(--accent-mark) bg-hover" : "border-line-input hover:bg-hover")}>
                        {id && id !== "dev-fake" ? <ServiceLogo id={SERVICE_FOR[id]} size={20} decorative /> : id ? "Fake" : "Automatic"}
                      </button>
                    </Tooltip>
                  );
                })}
              </div>
            )}
          </AutoField>
          <ul className="flex flex-col gap-1 text-sm">
            {providers.map((id) => {
              const ok = server.configured.includes(id);
              return (
                <li key={id} className="flex items-center gap-2">
                  <span aria-hidden className={cx("size-2 shrink-0 rounded-full", ok ? "bg-success" : "bg-line-strong")} />
                  {id !== "dev-fake" ? <ServiceLogo id={SERVICE_FOR[id]} size={16} label={PROVIDERS[id]} /> : null}
                  <span className="text-ink-2">
                    {id === "dev-fake" ? `${PROVIDERS[id]}: ` : ""}{ok ? (id === "dev-fake" ? "turned on (PBS_STT_FAKE=1)" : "key set up on the server") : <>not set up (the server needs <code className="num">{PROVIDER_KEY[id]}</code>)</>}
                  </span>
                </li>
              );
            })}
          </ul>
          {server.configured.includes("whisper") ? <WhisperTest /> : null}
          {!effective ? (
            <p role="alert" className="text-sm text-danger-ink">
              No speech service is set up on this server, so recording and uploads are off. Ask whoever runs the server to add a Deepgram or Sarvam key, or to install Local Whisper (free).
            </p>
          ) : chosen && chosen !== effective ? (
            <p className="text-sm text-warning-ink">
              {PROVIDERS[chosen]} isn’t set up on the server, so new meetings use {PROVIDERS[effective]}.
            </p>
          ) : (
            <p className="text-sm text-ink-3">New meetings use {PROVIDERS[effective]}.</p>
          )}
          <AutoField label="Default language" status={status("defaultLanguage")} hint="What people speak in most meetings. Templates and the meeting page can change it." className="max-w-sm">
            {(p) => (
              <select {...p} value={v.defaultLanguage} className={selectClass} onChange={(e) => put("defaultLanguage", e.target.value as MeetingSettings["defaultLanguage"])}>
                {Object.entries(LANGUAGE_LABEL).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>
            )}
          </AutoField>
        </Section>

        <Section title="AI summaries" hint="Claude writes the summary, decisions, action items and enhanced notes.">
          <AutoField label="Model" status={status("summaryModel")} className="max-w-sm">
            {(p) => (
              <select {...p} value={v.summaryModel} className={selectClass} onChange={(e) => put("summaryModel", e.target.value)}>
                {modelListed ? null : <option value={v.summaryModel}>{v.summaryModel}</option>}
                {MODELS.map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            )}
          </AutoField>
          {server.ai ? (
            <p className="text-sm text-ink-3">The Claude API key is set up on the server.{v.summaryModel === DEFAULT_MODEL ? null : ` The default is ${DEFAULT_MODEL}.`}</p>
          ) : (
            <p role="alert" className="text-sm text-danger-ink">
              No Claude API key is set up on this server (<code className="num">ANTHROPIC_API_KEY</code>), so summaries and enhanced notes are off. Transcripts still work.
            </p>
          )}
          <AutoField label="Summary language" status={status("summaryLanguage")} className="max-w-sm">
            {(p) => (
              <select {...p} value={v.summaryLanguage} className={selectClass} onChange={(e) => put("summaryLanguage", e.target.value as MeetingSettings["summaryLanguage"])}>
                <option value="english">Always English</option>
                <option value="spoken">The language people spoke</option>
              </select>
            )}
          </AutoField>
        </Section>

        <Section title="Consent notice" hint="Shown in the Start dialog. Whoever starts a meeting ticks it every time; it can’t be turned off.">
          <AutoField label="Notice" status={status("consentText")} hint={`20 to 1,000 characters. {days} becomes the retention period. Changing it doesn’t change meetings already recorded.`}>
            {(p) => <Textarea {...p} rows={4} value={v.consentText} maxLength={1000} onChange={(e) => put("consentText", e.target.value, false)} {...saveOn((x) => commit("consentText", { consentText: x.trim() }, x.trim().length < 20 ? "The notice needs at least 20 characters." : null))} />}
          </AutoField>
          <div className="flex flex-col gap-1.5">
            <span className="text-sm font-medium text-ink-2">Preview</span>
            <div className="rounded-sm border border-line bg-surface-sunken p-3 text-sm text-ink">
              <p>{consentFor(v)}</p>
              <label className="mt-2 flex items-center gap-2 text-ink-2">
                <input type="checkbox" disabled /> I have told everyone in this meeting that it is being recorded
              </label>
            </div>
          </div>
        </Section>

        <Section title="Audio retention" hint="Audio is deleted only after the meeting’s owner or an admin confirms. Transcripts, notes and summaries are kept.">
          <div className="grid gap-4 min-[640px]:grid-cols-2">
            <AutoField label="Keep audio for" status={status("audioRetentionDays")} hint="Applies to meetings stopped from now on.">
              {(p) => (
                <select {...p} value={v.audioRetentionDays} className={selectClass} onChange={(e) => put("audioRetentionDays", Number(e.target.value))}>
                  {RETENTION_DAYS.map((d) => (
                    <option key={d} value={d}>
                      {d} days
                    </option>
                  ))}
                </select>
              )}
            </AutoField>
            {num("audioReminderDays", "Remind again every (days)", 1, 30, "While audio waits for someone to confirm.")}
          </div>
          <p className="text-sm text-ink-3">Backups taken before audio is deleted keep it until they expire.</p>
        </Section>

        <Section title="Ask across meetings" hint="A search box on the Meetings page that answers questions from past meetings the person can open, with links to where it was said. Needs an Anthropic key to write the answer. Clients never see it.">
          <label className="flex items-center gap-2 text-base text-ink">
            <input type="checkbox" checked={v.askEnabled} onChange={(e) => put("askEnabled", e.target.checked)} className="size-4 accent-(--accent)" />
            Let members ask questions across meetings
          </label>
        </Section>

        <Section title="Limits">
          <div className="grid gap-4 min-[640px]:grid-cols-2">
            {num("maxMeetingMinutes", "Longest recording (minutes)", 30, 360, "Recording stops by itself after this.")}
            {num("maxUploadMb", "Largest upload (MB)", 50, 2000, "For uploaded recordings.")}
          </div>
        </Section>
      </fieldset>

      {audio ? <AudioDueList audio={audio} /> : null}
      <MeetingTemplates templates={templates} targets={targets} />
      <TaskTargets targets={targets} />
    </div>
  );
}

/** Admins: audio past its date, waiting for a person to confirm (spec MT-14 logic 3–4). Metadata only. */
function AudioDueList({ audio }: { audio: AudioDue }) {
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
  const titleOf = (id: string) => audio.due.find((d) => d.id === id)?.title || "Untitled meeting";
  const th = "h-8 px-2 text-left text-xs font-medium text-ink-3";

  return (
    <Section title="Audio waiting for deletion" hint={`${bytes(audio.totalBytes)} of audio in ${audio.recordings} recording${audio.recordings === 1 ? "" : "s"}; ${audio.due.length} waiting for deletion.`}>
      {error ? (
        <p role="alert" className="text-sm text-danger-ink">
          {error}
        </p>
      ) : null}
      {audio.due.length ? (
        <>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] border-collapse text-sm" aria-busy={pending || undefined}>
              <thead>
                <tr className="border-b border-line">
                  <th scope="col" className={cx(th, "w-8")}>
                    <input
                      type="checkbox"
                      aria-label="Select all"
                      checked={open.length > 0 && open.every((d) => picked.has(d.id))}
                      onChange={(e) => setPicked(new Set(e.target.checked ? open.map((d) => d.id) : []))}
                    />
                  </th>
                  <th scope="col" className={th}>Meeting</th>
                  <th scope="col" className={th}>Owner</th>
                  <th scope="col" className={th}>Held</th>
                  <th scope="col" className={th}>Due</th>
                  <th scope="col" className={cx(th, "text-right")}>Size</th>
                  <th scope="col" className={th}>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {audio.due.map((d) => (
                  <tr key={d.id} className="h-10 border-b border-line-faint align-middle">
                    <td className="px-2">
                      <input
                        type="checkbox"
                        aria-label={`Select ${d.title || "Untitled meeting"}`}
                        disabled={d.confirmed}
                        checked={picked.has(d.id)}
                        onChange={(e) => setPicked((s) => (e.target.checked ? new Set(s).add(d.id) : new Set([...s].filter((x) => x !== d.id))))}
                      />
                    </td>
                    <td className="max-w-56 px-2">
                      <span className="block truncate font-medium text-ink">{d.title || "Untitled meeting"}</span>
                      {d.error ? <span className="block text-xs text-danger-ink">{d.error}</span> : null}
                    </td>
                    <td className="max-w-32 truncate px-2 text-ink-2">{d.owner}</td>
                    <td className="num px-2 whitespace-nowrap text-ink-2">{fmtDay(d.heldAt)}</td>
                    <td className="num px-2 whitespace-nowrap text-ink-2">{fmtDay(d.deleteAfter)}</td>
                    <td className="num px-2 text-right text-ink-2">{bytes(d.bytes)}</td>
                    <td className="px-2">
                      {d.confirmed ? (
                        <span className="text-ink-3">Deleting…</span>
                      ) : (
                        <span className="flex items-center justify-end gap-1">
                          <select
                            aria-label={`Keep audio of ${d.title || "Untitled meeting"} longer`}
                            value=""
                            disabled={pending}
                            className={cx(selectClass, "w-auto")}
                            onChange={(e) => e.target.value && run(() => extendAudioRetention(d.id, Number(e.target.value)))}
                          >
                            <option value="">Keep longer…</option>
                            <option value="30">30 more days</option>
                            <option value="90">90 more days</option>
                            <option value="180">180 more days</option>
                          </select>
                          <Button size="sm" variant="ghost" disabled={pending} onClick={() => setConfirming([d.id])}>
                            Delete now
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
              Delete selected audio{picked.size ? ` (${picked.size})` : ""}
            </Button>
          </div>
        </>
      ) : (
        <p className="text-sm text-ink-3">Nothing is waiting. Audio shows here once its date passes.</p>
      )}
      {confirming ? (
        <Dialog
          open
          onOpenChange={(o) => !o && setConfirming(null)}
          title={confirming.length === 1 ? `Delete the audio of ${titleOf(confirming[0])}?` : `Delete the audio of ${confirming.length} meetings?`}
          description="This can’t be undone. The transcript, notes, summary and action items are kept."
          footer={
            <>
              <Button variant="ghost" onClick={() => setConfirming(null)}>
                Cancel
              </Button>
              <Button variant="danger" disabled={pending} onClick={() => run(() => confirmAudioDeletion(confirming), () => (setConfirming(null), setPicked(new Set())))}>
                Delete audio
              </Button>
            </>
          }
        />
      ) : null}
    </Section>
  );
}
