"use client";
/*
 * 7.3 meeting notes (MT-4). The notes are the meeting's own page body (Claude-style notes written by the AI), shown here in
 * the page editor: edit, comment, search and share like any page; History has the earlier versions. This holds the state
 * around it: writing, too short, failed, transcript changed, no key, and the one Regenerate button (asks first when
 * the page was edited by hand). Chips are the clock buttons the action items use to open the transcript.
 */
import dynamic from "next/dynamic";
import { useState, type ComponentType } from "react";
import { requestSummary } from "@/server/meeting-actions";
import { clock } from "@/lib/meetings/transcript";
import type { Level } from "@/lib/access";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { IconRefresh } from "@/components/ui/icons";
import { act, type View } from "./shared";

const Editor = dynamic(() => import("@/components/page/Editor"), { ssr: false }) as ComponentType<{ pageId: string; userName: string; level?: Level }>;

export function Chips({ ids, startOf, onJump }: { ids: string[]; startOf: (id: string) => number | undefined; onJump: (id: string) => void }) {
  const known = ids.filter((id) => startOf(id) !== undefined).slice(0, 3);
  return (
    <>
      {known.map((id) => (
        <button key={id} type="button" onClick={() => onJump(id)} className="ml-1.5 inline-flex h-5 items-center rounded-full bg-surface-sunken px-1.5 align-[1px] text-xs text-ink-3 num transition-colors hover:bg-accent-soft hover:text-accent-text" aria-label={`Open the transcript at ${clock(startOf(id)!)}`}>
          {clock(startOf(id)!)}
        </button>
      ))}
    </>
  );
}

export function Summary({ view, userName, onChanged, fail }: { view: View; userName: string; onChanged: () => void; fail: (m: string) => void }) {
  const s = view.summary;
  const canEdit = view.level === "edit" || view.level === "full";
  const [confirmRegen, setConfirmRegen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [needKey, setNeedKey] = useState(false);
  const status = view.meeting.summaryStatus;
  const latest = view.latestSummary;
  const keyLink = <a href="/settings/organisation/keys" className="font-medium text-accent-text underline-offset-4 hover:underline">Settings ▸ Keys &amp; connections</a>;

  const regenerate = async (trigger: "regenerate" | "retry") => {
    setConfirmRegen(false);
    if (!view.aiConfigured) return setNeedKey(true);
    setBusy(true);
    await act(requestSummary(view.id, trigger), fail);
    setBusy(false);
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
    <section className="flex flex-col gap-4" aria-label="Meeting notes">
      {changed ? <p role="status" className="rounded-sm bg-info-soft px-3 py-2 text-sm text-info-ink">Transcript changed since the notes were written.</p> : null}
      {pending ? <p className="flex items-center gap-2 text-sm text-ink-3"><span className="size-2 animate-pulse rounded-full bg-accent" />Writing the notes…</p> : null}
      {tooShort ? <p className="text-sm text-ink-3">Too short to summarise.</p> : null}
      {failed && !pending ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-sm bg-danger-soft px-3 py-2 text-sm text-danger-ink">
          <span className="min-w-0 flex-1">{latest?.error ?? "The notes couldn't be written."}</span>
          {canWrite ? <Button size="sm" variant="secondary" disabled={busy} onClick={() => void regenerate("retry")}>Try again</Button> : null}
        </div>
      ) : null}
      {needKey || (!view.aiConfigured && !s && !pending) ? (
        <p role={needKey ? "status" : undefined} className="rounded-sm bg-surface-sunken px-3 py-2 text-sm text-ink-2">
          AI notes need an Anthropic key — add it in {keyLink} (an admin can). Your own notes and action items work without it.
        </p>
      ) : null}
      {s && canWrite && !pending ? (
        <div className="flex flex-wrap items-center gap-3">
          <Button size="sm" variant={changed ? "secondary" : "ghost"} icon={<IconRefresh size={14} />} disabled={busy} onClick={() => (view.notesEdited ? setConfirmRegen(true) : void regenerate("regenerate"))}>
            Regenerate notes
          </Button>
        </div>
      ) : null}
      {s ? <Editor key={s.id} pageId={view.id} userName={userName} level={level} /> : null}
      <Dialog
        open={confirmRegen}
        onOpenChange={setConfirmRegen}
        title="Replace the notes you edited?"
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmRegen(false)}>Cancel</Button>
            <Button variant="primary" onClick={() => void regenerate("regenerate")}>Regenerate</Button>
          </>
        }
      />
    </section>
  );
}
