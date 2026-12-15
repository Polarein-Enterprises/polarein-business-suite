"use client";
/*
 * 7.3 summary (MT-4): overview, key points, decisions, each point with clock chips that open the transcript at the
 * cited line (and play it when there's audio). Edit in place, Versions, Regenerate (confirm when edited by hand),
 * Try again when it failed, Add to project page. The banner offers Regenerate when the transcript changed since.
 */
import { useState } from "react";
import { copySummaryToPage, listSummaryVersions, requestSummary, setCurrentSummary, updateSummary } from "@/server/meeting-actions";
import { clock } from "@/lib/meetings/transcript";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Popover } from "@/components/ui/Popover";
import { Textarea } from "@/components/ui/Input";
import { IconClose, IconPlus, IconRefresh } from "@/components/ui/icons";
import { act, fmtDate, type View } from "./shared";

type Point = { id: string; text: string; segment_ids: string[] };
type Version = { id: string; versionNo: number; isCurrent: boolean; status: string; edited: boolean; createdAt: Date | string; finishedAt: Date | string | null };

export function Chips({ ids, startOf, onJump }: { ids: string[]; startOf: (id: string) => number | undefined; onJump: (id: string) => void }) {
  const known = ids.filter((id) => startOf(id) !== undefined).slice(0, 3);
  return (
    <>
      {known.map((id) => (
        <button key={id} type="button" onClick={() => onJump(id)} className="ml-1.5 inline-flex h-5 items-center rounded-full bg-surface-sunken px-1.5 align-[1px] text-xs text-ink-3 num transition-colors hover:bg-accent-soft hover:text-accent" aria-label={`Open the transcript at ${clock(startOf(id)!)}`}>
          {clock(startOf(id)!)}
        </button>
      ))}
    </>
  );
}

export function Summary({ view, startOf, onJump, onChanged, notify, fail }: { view: View; startOf: (id: string) => number | undefined; onJump: (id: string) => void; onChanged: () => void; notify: (m: string) => void; fail: (m: string) => void }) {
  const s = view.summary;
  const canEdit = view.level === "edit" || view.level === "full";
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<{ overview: string; keyPoints: Point[]; decisions: Point[] } | null>(null);
  const [versions, setVersions] = useState<Version[] | null>(null);
  const [confirmRegen, setConfirmRegen] = useState(false);
  const [busy, setBusy] = useState(false);
  const status = view.meeting.summaryStatus;
  const latest = view.latestSummary;

  const regenerate = async (trigger: "regenerate" | "retry") => {
    setConfirmRegen(false);
    setBusy(true);
    await act(requestSummary(view.id, trigger), fail);
    setBusy(false);
    onChanged();
  };
  const save = async () => {
    if (!s || !draft) return;
    const clean = (ps: Point[]) => ps.filter((p) => p.text.trim()).map((p) => ({ ...p, text: p.text.trim() }));
    if ((await act(updateSummary(s.id, { overview: draft.overview, keyPoints: clean(draft.keyPoints), decisions: clean(draft.decisions) }), fail)) !== undefined) {
      setEditing(false);
      onChanged();
    }
  };
  const copy = async () => {
    const r = await act(copySummaryToPage(view.id, view.linkedPage?.id ?? null), fail);
    if (r) notify(`Summary added to ${view.linkedPage?.title ?? "the page"}`);
  };

  const pending = status === "queued" || status === "running";
  const failed = status === "failed" || latest?.status === "failed";

  const header = (
    <div className="flex flex-wrap items-center gap-2">
      <h2 className="mr-auto text-lg font-semibold text-ink">Summary</h2>
      {s && canEdit && !editing ? (
        <>
          <Popover
            align="end"
            className="w-72 p-1"
            onOpenChange={(o) => o && void act(listSummaryVersions(view.id), fail).then((v) => v && setVersions(v as Version[]))}
            trigger={<Button size="sm" variant="ghost">Versions</Button>}
          >
            {!versions ? <p className="px-2 py-1.5 text-sm text-ink-3">Loading…</p> : null}
            {versions?.map((v) => (
              <div key={v.id} className="flex min-h-8 items-center gap-2 rounded-sm px-2 text-sm">
                <span className="min-w-0 flex-1 truncate">
                  Version {v.versionNo}
                  <span className="text-ink-3"> · {v.status === "ready" ? fmtDate(v.finishedAt ?? v.createdAt, view.timeZone, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : v.status}{v.edited ? " · edited" : ""}</span>
                </span>
                {v.isCurrent ? (
                  <span className="text-xs text-ink-3">Current</span>
                ) : v.status === "ready" ? (
                  <Button size="sm" variant="ghost" onClick={async () => ((await act(setCurrentSummary(v.id), fail)) !== undefined ? (setVersions(null), onChanged()) : null)}>Use this version</Button>
                ) : null}
              </div>
            ))}
          </Popover>
          <Button size="sm" variant="ghost" onClick={() => (setDraft({ overview: s.overview ?? "", keyPoints: s.keyPoints as Point[], decisions: s.decisions as Point[] }), setEditing(true))}>Edit</Button>
          {view.aiConfigured ? <Button size="sm" variant="ghost" icon={<IconRefresh size={14} />} disabled={busy || pending} onClick={() => (s.edited ? setConfirmRegen(true) : void regenerate("regenerate"))}>Regenerate</Button> : null}
          {view.linkedPage?.id ? <Button size="sm" variant="ghost" onClick={() => void copy()}>Add to project page</Button> : null}
        </>
      ) : null}
    </div>
  );

  return (
    <section className="flex flex-col gap-4" aria-label="Summary">
      {header}
      {view.meeting.transcriptEditedSinceSummary && s && canEdit ? (
        <div role="status" className="flex flex-wrap items-center gap-3 rounded-sm bg-info-soft px-3 py-2 text-sm text-info-ink">
          <span className="min-w-0 flex-1">Transcript changed since the summary was written.</span>
          {view.aiConfigured ? <Button size="sm" variant="secondary" disabled={busy || pending} onClick={() => (s.edited ? setConfirmRegen(true) : void regenerate("regenerate"))}>Regenerate summary</Button> : null}
        </div>
      ) : null}
      {pending ? <p className="flex items-center gap-2 text-sm text-ink-3"><span className="size-2 animate-pulse rounded-full bg-accent" />Writing the summary…</p> : null}
      {failed && !pending ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-sm bg-danger-soft px-3 py-2 text-sm text-danger-ink">
          <span className="min-w-0 flex-1">{latest?.error ?? "The summary couldn't be written."}</span>
          {canEdit && view.aiConfigured ? <Button size="sm" variant="secondary" disabled={busy} onClick={() => void regenerate("retry")}>Try again</Button> : null}
        </div>
      ) : null}
      {!s && !pending && !failed ? (
        <div className="text-sm text-ink-3">
          {!view.aiConfigured ? <>Summaries need an Anthropic key. <a href="/settings/organisation/keys" className="font-medium text-accent underline-offset-4 hover:underline">Add your Anthropic key in Settings ▸ Keys &amp; connections</a> (an admin can).</> : "No summary yet."}
          {view.aiConfigured && canEdit && view.meeting.status === "ready" ? (
            <div className="mt-3">
              <Button size="sm" variant="secondary" disabled={busy} onClick={() => void regenerate("regenerate")}>{view.transcript ? "Write a summary" : "Summarize my notes"}</Button>
            </div>
          ) : null}
        </div>
      ) : null}
      {s && !editing ? (
        <div className="flex flex-col gap-5">
          {s.overview ? <p className="text-md leading-relaxed text-ink">{s.overview}</p> : null}
          {(["keyPoints", "decisions"] as const).map((k) =>
            (s[k] as Point[]).length ? (
              <div key={k} className="flex flex-col gap-1.5">
                <h3 className="text-sm font-medium text-ink-3">{k === "keyPoints" ? "Key points" : "Decisions"}</h3>
                <ul className="flex list-disc flex-col gap-1.5 pl-5 marker:text-ink-4">
                  {(s[k] as Point[]).map((p) => (
                    <li key={p.id} className="text-base text-ink">
                      {p.text}
                      <Chips ids={p.segment_ids} startOf={startOf} onJump={onJump} />
                    </li>
                  ))}
                </ul>
              </div>
            ) : null,
          )}
          {s.edited ? <p className="text-xs text-ink-3">Edited by hand</p> : null}
        </div>
      ) : null}
      {s && editing && draft ? (
        <div className="flex flex-col gap-4">
          <label className="flex flex-col gap-1.5 text-sm text-ink-3">
            Overview
            <Textarea value={draft.overview} maxLength={1200} rows={4} onChange={(e) => setDraft({ ...draft, overview: e.target.value })} />
          </label>
          {(["keyPoints", "decisions"] as const).map((k) => (
            <fieldset key={k} className="flex flex-col gap-1.5">
              <legend className="pb-1.5 text-sm text-ink-3">{k === "keyPoints" ? "Key points" : "Decisions"}</legend>
              {draft[k].map((p, i) => (
                <div key={p.id} className="flex items-start gap-1.5">
                  <Textarea value={p.text} maxLength={500} rows={1} aria-label={`${k === "keyPoints" ? "Key point" : "Decision"} ${i + 1}`} onChange={(e) => setDraft({ ...draft, [k]: draft[k].map((x) => (x.id === p.id ? { ...x, text: e.target.value } : x)) })} className="min-h-8" />
                  <Button size="sm" variant="ghost" aria-label="Remove" onClick={() => setDraft({ ...draft, [k]: draft[k].filter((x) => x.id !== p.id) })}><IconClose size={14} /></Button>
                </div>
              ))}
              {draft[k].length < 15 ? (
                <Button size="sm" variant="ghost" className="w-fit" icon={<IconPlus size={14} />} onClick={() => setDraft({ ...draft, [k]: [...draft[k], { id: `${k[0]}${Date.now() % 1e6}`, text: "", segment_ids: [] }] })}>
                  Add
                </Button>
              ) : null}
            </fieldset>
          ))}
          <span className="flex gap-2">
            <Button variant="primary" onClick={() => void save()}>Save summary</Button>
            <Button variant="ghost" onClick={() => setEditing(false)}>Cancel</Button>
          </span>
        </div>
      ) : null}
      <Dialog
        open={confirmRegen}
        onOpenChange={setConfirmRegen}
        title="Regenerate the summary?"
        description="This summary was edited by hand. A new version replaces it; your edits stay in the old version under Versions."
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

