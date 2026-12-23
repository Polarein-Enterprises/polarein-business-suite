"use client";
/*
 * 7.3 meeting notes (MT-4). The notes are the meeting's own page body (Claude-style notes written by the AI), shown here in
 * the page editor: edit, comment, search and share like any page; History has the earlier versions. This holds the state
 * around it: writing, too short, failed, transcript changed, no key, and the one Regenerate button (asks first when
 * the page was edited by hand). Chips are the clock buttons the action items use to open the transcript.
 */
import dynamic from "next/dynamic";
import { unstable_isUnrecognizedActionError } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState, type ComponentType } from "react";
import { requestSummary } from "@/server/meeting-actions";
import { notesLanguage } from "@/lib/meetings/notes-page";
import { clock } from "@/lib/meetings/transcript";
import type { Level } from "@/lib/access";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { IconRefresh } from "@/components/ui/icons";
import { notesProps } from "./NotesFont";
import { act, type View } from "./shared";

const Editor = dynamic(() => import("@/components/page/Editor"), { ssr: false }) as ComponentType<{ pageId: string; userName: string; level?: Level }>;

export function Chips({ ids, startOf, onJump }: { ids: string[]; startOf: (id: string) => number | undefined; onJump: (id: string) => void }) {
  const t = useTranslations("meetings.summary");
  const known = ids.filter((id) => startOf(id) !== undefined).slice(0, 3);
  return (
    <>
      {known.map((id) => (
        <button key={id} type="button" onClick={() => onJump(id)} className="ml-1.5 inline-flex h-5 items-center rounded-full bg-surface-sunken px-1.5 align-[1px] text-xs text-ink-3 num transition-colors hover:bg-accent-soft hover:text-accent-text" aria-label={t("openAt", { time: clock(startOf(id)!) })}>
          {clock(startOf(id)!)}
        </button>
      ))}
    </>
  );
}

export function Summary({ view, userName, font, onChanged, fail }: { view: View; userName: string; font: string; onChanged: () => void; fail: (m: string) => void }) {
  const t = useTranslations("meetings.summary");
  const tl = useTranslations("meetings.language");
  const s = view.summary;
  const canEdit = view.level === "edit" || view.level === "full";
  const [confirmRegen, setConfirmRegen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [needKey, setNeedKey] = useState(false);
  const status = view.meeting.summaryStatus;
  const latest = view.latestSummary;

  /** The language the notes are in, and the one picked to write them again in. */
  const written = s ? notesLanguage([s.overview, ...s.topics.map((x) => x.title)].join(" ")) : undefined;
  const [language, setLanguage] = useState<"en" | "hi">();

  const regenerate = async (trigger: "regenerate" | "retry", lang = trigger === "retry" ? (["en", "hi"] as const).find((l) => l === latest?.language) : written) => {
    setConfirmRegen(false);
    if (!view.aiConfigured) return setNeedKey(true);
    setBusy(true);
    // A tab opened before an update calls an action the server no longer has: load the new page instead of failing.
    const asked = requestSummary(view.id, trigger, undefined, lang).catch((e) => {
      if (unstable_isUnrecognizedActionError(e)) location.reload();
      throw e;
    });
    const r = await act(asked, fail);
    if (r?.status === "unchanged") fail(t("unchanged"));
    setBusy(false);
    setLanguage(undefined);
    onChanged();
  };

  const pending = status === "queued" || status === "running";
  const tooShort = latest?.status === "failed" && latest.error === "Not enough conversation to summarize." && !s;
  const failed = !tooShort && (status === "failed" || latest?.status === "failed");
  const changed = view.meeting.transcriptEditedSinceSummary && Boolean(s);
  const canWrite = canEdit && view.meeting.status === "ready" && view.aiConfigured;
  // Level for the page editor: comments on a meeting page aren't supported, so a commenter reads.
  const level: Level = view.level === "full" ? "full" : view.level === "edit" ? "edit" : "view";

  return (
    <section className="flex flex-col gap-4" aria-label={t("section")}>
      {changed && canWrite ? <p role="status" className="rounded-sm bg-info-soft px-3 py-2 text-sm text-info-ink">{t("changed")}</p> : null}
      {pending ? <p className="flex items-center gap-2 text-sm text-ink-3"><span className="size-2 animate-pulse rounded-full bg-accent" />{t("writing")}</p> : null}
      {tooShort ? <p className="text-sm text-ink-3">{t("tooShort")}</p> : null}
      {s && view.transcript?.stalled ? <p className="text-sm text-warning-ink">{t("stalled")}</p> : null}
      {failed && !pending ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-sm bg-danger-soft px-3 py-2 text-sm text-danger-ink">
          <span className="min-w-0 flex-1">{latest?.error ?? t("couldNotWrite")}</span>
          {canWrite ? <Button size="sm" variant="secondary" disabled={busy} onClick={() => void regenerate("retry")}>{t("tryAgain")}</Button> : null}
        </div>
      ) : null}
      {needKey || (!view.aiConfigured && !s && !pending) ? (
        <p role={needKey ? "status" : undefined} className="rounded-sm bg-surface-sunken px-3 py-2 text-sm text-ink-2">
          {t.rich("needKey", { link: (c) => <a href="/settings/organisation/keys" className="font-medium text-accent-text underline-offset-4 hover:underline">{c}</a> })}
        </p>
      ) : null}
      {!s && !latest && canWrite && status === "none" ? (
        <Button size="sm" variant="secondary" className="self-start" disabled={busy} onClick={() => void regenerate("regenerate")}>{t("write")}</Button>
      ) : null}
      {s && canWrite && !pending ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant={changed ? "secondary" : "ghost"} className={changed ? undefined : "-ml-2.5"} icon={<IconRefresh size={14} />} disabled={busy} onClick={() => (view.notesEdited ? setConfirmRegen(true) : void regenerate("regenerate"))}>
            {t("regenerate")}
          </Button>
          <select
            aria-label={t("language")}
            title={t("languageTip")}
            value={language ?? written}
            disabled={busy}
            onChange={(e) => {
              const lang = e.target.value as "en" | "hi";
              setLanguage(lang);
              if (view.notesEdited) setConfirmRegen(true);
              else void regenerate("regenerate", lang);
            }}
            className="h-7 rounded-sm border border-line-input bg-field px-1.5 text-sm text-ink-2 transition-colors hover:text-ink focus-visible:border-accent pointer-coarse:h-11"
          >
            <option value="en">{tl("en")}</option>
            <option value="hi">{tl("hi")}</option>
          </select>
        </div>
      ) : null}
      {s ? (
        <div {...notesProps(font)}>
          {view.bodyOpen ? (
            <Editor key={s.id} pageId={view.id} userName={userName} level={level} />
          ) : (
            <div className="flex flex-col gap-3 text-ink" style={{ fontFamily: "var(--font-editor, inherit)" }}>
              {s.overview ? <p>{s.overview}</p> : null}
              {s.keyPoints.length ? <ul className="list-disc pl-5">{s.keyPoints.map((k, i) => <li key={i}>{k.text}</li>)}</ul> : null}
            </div>
          )}
        </div>
      ) : null}
      <Dialog
        open={confirmRegen}
        onOpenChange={(o) => (setConfirmRegen(o), o || setLanguage(undefined))}
        title={t("replaceTitle")}
        footer={
          <>
            <Button variant="ghost" onClick={() => (setConfirmRegen(false), setLanguage(undefined))}>{t("cancel")}</Button>
            <Button variant="primary" onClick={() => void regenerate("regenerate", language ?? written)}>{t("confirmRegenerate")}</Button>
          </>
        }
      />
    </section>
  );
}
