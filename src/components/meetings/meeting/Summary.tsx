"use client";
/*
 * 7.3 summary (MT-4): overview, key points, decisions, each point with clock chips that open the transcript at the
 * cited line (and play it when there's audio). Edit in place, Versions, Regenerate (confirm when edited by hand),
 * Try again when it failed, Add to project page. The banner offers Regenerate when the transcript changed since.
 */
import { useState } from "react";
import { addManualPoint, copySummaryToPage, listSummaryVersions, requestSummary, setCurrentSummary, updateSummary } from "@/server/meeting-actions";
import { NOTE_KINDS, NOTE_KIND_LABEL, type NoteKind } from "@/lib/meetings/notes";
import { clock } from "@/lib/meetings/transcript";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Popover } from "@/components/ui/Popover";
import { Textarea } from "@/components/ui/Input";
import { IconClose, IconPlus, IconRefresh } from "@/components/ui/icons";
import { act, fmtDate, type View } from "./shared";

type Point = { id: string; text: string; segment_ids: string[]; manual?: boolean };
type Item = Point & { by?: string | null; when?: string | null };
type Topic = { id: string; title: string; points: Point[] };
type Draft = { overview: string; tldr: string; keyPoints: Point[]; decisions: Point[]; topics: Topic[]; openQuestions: Item[]; followUps: Item[] };
type Version = { id: string; versionNo: number; isCurrent: boolean; status: string; edited: boolean; createdAt: Date | string; finishedAt: Date | string | null };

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

export function Summary({ view, startOf, onJump, onChanged, notify, fail }: { view: View; startOf: (id: string) => number | undefined; onJump: (id: string) => void; onChanged: () => void; notify: (m: string) => void; fail: (m: string) => void }) {
  const s = view.summary;
  const canEdit = view.level === "edit" || view.level === "full";
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [versions, setVersions] = useState<Version[] | null>(null);
  const [confirmRegen, setConfirmRegen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [needKey, setNeedKey] = useState(false);
  const [manual, setManual] = useState<{ kind: "decision" | "point" | "question"; text: string }>({ kind: "decision", text: "" });
  const status = view.meeting.summaryStatus;
  const latest = view.latestSummary;
  const aiNotes = s && s.trigger !== "manual";
  const keyLink = <a href="/settings/organisation/keys" className="font-medium text-accent-text underline-offset-4 hover:underline">Settings ▸ Keys &amp; connections</a>;

  const regenerate = async (trigger: "regenerate" | "retry") => {
    setConfirmRegen(false);
    if (!view.aiConfigured) return setNeedKey(true);
    setBusy(true);
    await act(requestSummary(view.id, trigger), fail);
    setBusy(false);
    onChanged();
  };
  const save = async () => {
    if (!s || !draft) return;
    const clean = <T extends Point>(ps: T[]) => ps.filter((p) => p.text.trim()).map((p) => ({ ...p, text: p.text.trim() }));
    const topics = draft.topics.map((t) => ({ ...t, points: clean(t.points) })).filter((t) => t.points.length);
    const keyPoints = draft.topics.length ? [...topics.flatMap((t) => t.points), ...clean(draft.keyPoints).filter((k) => k.manual)] : clean(draft.keyPoints);
    if ((await act(updateSummary(s.id, { overview: draft.overview, tldr: draft.tldr || null, keyPoints, decisions: clean(draft.decisions), topics, openQuestions: clean(draft.openQuestions), followUps: clean(draft.followUps) }), fail)) !== undefined) {
      setEditing(false);
      onChanged();
    }
  };
  const copy = async () => {
    const r = await act(copySummaryToPage(view.id, view.linkedPage?.id ?? null), fail);
    if (r) notify(`Summary added to ${view.linkedPage?.title ?? "the page"}`);
  };
  const addByHand = async () => {
    if (!manual.text.trim()) return;
    if ((await act(addManualPoint(view.id, manual), fail)) !== undefined) {
      setManual({ ...manual, text: "" });
      onChanged();
    }
  };

  const pending = status === "queued" || status === "running";
  const tooShort = latest?.status === "failed" && latest.error === "Not enough conversation to summarize." && !s;
  const failed = !tooShort && (status === "failed" || latest?.status === "failed");
  const canWrite = canEdit && view.meeting.status === "ready";
  const header = (
    <div className="flex flex-wrap items-center gap-2">
      <h2 className="mr-auto text-lg font-semibold text-ink">{aiNotes && s.title ? "Notes" : "Summary"}</h2>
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
          <Button size="sm" variant="ghost" onClick={() => (setDraft({ overview: s.overview ?? "", tldr: s.tldr ?? "", keyPoints: s.keyPoints as Point[], decisions: s.decisions as Point[], topics: s.topics as Topic[], openQuestions: s.openQuestions as Item[], followUps: s.followUps as Item[] }), setEditing(true))}>Edit</Button>
          {view.linkedPage?.id ? <Button size="sm" variant="ghost" onClick={() => void copy()}>Add to project page</Button> : null}
        </>
      ) : null}
    </div>
  );

  const list = (title: string, items: Point[]) =>
    items.length ? (
      <div key={title} className="flex flex-col gap-1.5">
        <h3 className="text-sm font-medium text-ink-3">{title}</h3>
        <ul className="flex list-disc flex-col gap-1.5 pl-5 marker:text-ink-4">
          {items.map((p) => (
            <li key={p.id} className="text-base text-ink">
              {p.text}
              {(p as Item).by ? <span className="text-ink-3"> ({(p as Item).by})</span> : null}
              {(p as Item).when ? <span className="text-ink-3"> · {(p as Item).when}</span> : null}
              <Chips ids={p.segment_ids} startOf={startOf} onJump={onJump} />
              {p.manual ? <span className="ml-1.5 text-xs text-ink-3">added by hand</span> : null}
            </li>
          ))}
        </ul>
      </div>
    ) : null;

  const topics = (s?.topics ?? []) as Topic[];
  const handKeys = ((s?.keyPoints ?? []) as Point[]).filter((k) => k.manual);
  const sections = (s?.sections ?? []) as { id: string; title: string; items: Item[] }[];

  const editList = (label: string, key: "decisions" | "openQuestions" | "followUps" | "keyPoints") => {
    if (!draft) return null;
    const items = draft[key] as Point[];
    const set = (v: Point[]) => setDraft({ ...draft, [key]: v });
    return (
      <fieldset key={key} className="flex flex-col gap-1.5">
        <legend className="pb-1.5 text-sm text-ink-3">{label}</legend>
        {items.map((p, i) => (
          <div key={p.id} className="flex items-start gap-1.5">
            <Textarea value={p.text} maxLength={500} rows={1} aria-label={`${label} ${i + 1}`} onChange={(e) => set(items.map((x) => (x.id === p.id ? { ...x, text: e.target.value } : x)))} className="min-h-8" />
            <Button size="sm" variant="ghost" aria-label="Remove" onClick={() => set(items.filter((x) => x.id !== p.id))}><IconClose size={14} /></Button>
          </div>
        ))}
        {items.length < 15 ? (
          <Button size="sm" variant="ghost" className="w-fit" icon={<IconPlus size={14} />} onClick={() => set([...items, { id: `${key[0]}${Date.now() % 1e6}`, text: "", segment_ids: [], manual: true }])}>Add</Button>
        ) : null}
      </fieldset>
    );
  };

  return (
    <section className="flex flex-col gap-4" aria-label="Summary">
      {header}
      {view.meeting.transcriptEditedSinceSummary && s && canEdit ? (
        <div role="status" className="flex flex-wrap items-center gap-3 rounded-sm bg-info-soft px-3 py-2 text-sm text-info-ink">
          <span className="min-w-0 flex-1">Transcript changed since the notes were written.</span>
          {view.aiConfigured ? <Button size="sm" variant="secondary" disabled={busy || pending} onClick={() => (s.edited ? setConfirmRegen(true) : void regenerate("regenerate"))}>Regenerate notes</Button> : null}
        </div>
      ) : null}
      {pending ? <p className="flex items-center gap-2 text-sm text-ink-3"><span className="size-2 animate-pulse rounded-full bg-accent" />Writing the notes…</p> : null}
      {tooShort ? <p className="text-sm text-ink-3">Too short to summarise.</p> : null}
      {failed && !pending ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-sm bg-danger-soft px-3 py-2 text-sm text-danger-ink">
          <span className="min-w-0 flex-1">{latest?.error ?? "The notes couldn't be written."}</span>
          {canEdit && view.aiConfigured ? <Button size="sm" variant="secondary" disabled={busy} onClick={() => void regenerate("retry")}>Try again</Button> : null}
        </div>
      ) : null}
      {canWrite && aiNotes && !pending && !editing ? (
        <div className="flex flex-wrap items-center gap-3">
          <Button size="sm" variant="ghost" icon={<IconRefresh size={14} />} disabled={busy} onClick={() => (s.edited ? setConfirmRegen(true) : void regenerate("regenerate"))}>
            Regenerate notes
          </Button>
        </div>
      ) : null}
      {needKey || (!view.aiConfigured && !aiNotes && !pending) ? (
        <p role={needKey ? "status" : undefined} className="rounded-sm bg-surface-sunken px-3 py-2 text-sm text-ink-2">
          AI notes need an Anthropic key — add it in {keyLink} (an admin can). Your own notes, decisions and action items work without it.
        </p>
      ) : null}
      {s && !editing ? (
        <div className="flex flex-col gap-5">
          {aiNotes && s.title ? <h3 className="text-md font-semibold text-ink">{s.title}</h3> : null}
          {s.tldr ? <p className="rounded-sm bg-surface-sunken px-3 py-2 text-base text-ink"><span className="mr-1.5 font-medium text-ink-3">TL;DR</span>{s.tldr}</p> : null}
          {s.overview ? <p className="text-md leading-relaxed text-ink">{s.overview}</p> : null}
          {topics.length ? topics.map((t) => list(t.title, t.points)) : list("Key points", (s.keyPoints as Point[]).filter((k) => !k.manual))}
          {list("Added by hand", handKeys)}
          {list("Decisions", s.decisions as Point[])}
          {sections.map((x) => list(x.title, x.items))}
          {list("Open questions", s.openQuestions as Point[])}
          {list("Follow-ups", s.followUps as Point[])}
          {s.edited ? <p className="text-xs text-ink-3">Edited by hand</p> : null}
        </div>
      ) : null}
      {s && editing && draft ? (
        <div className="flex flex-col gap-4">
          <label className="flex flex-col gap-1.5 text-sm text-ink-3">
            TL;DR
            <Textarea value={draft.tldr} maxLength={280} rows={2} onChange={(e) => setDraft({ ...draft, tldr: e.target.value })} />
          </label>
          <label className="flex flex-col gap-1.5 text-sm text-ink-3">
            Overview
            <Textarea value={draft.overview} maxLength={1200} rows={4} onChange={(e) => setDraft({ ...draft, overview: e.target.value })} />
          </label>
          {draft.topics.map((t) => (
            <fieldset key={t.id} className="flex flex-col gap-1.5">
              <legend className="pb-1.5 text-sm text-ink-3">{t.title}</legend>
              {t.points.map((p, i) => (
                <div key={p.id} className="flex items-start gap-1.5">
                  <Textarea value={p.text} maxLength={500} rows={1} aria-label={`${t.title} point ${i + 1}`} onChange={(e) => setDraft({ ...draft, topics: draft.topics.map((x) => (x.id === t.id ? { ...x, points: x.points.map((y) => (y.id === p.id ? { ...y, text: e.target.value } : y)) } : x)) })} className="min-h-8" />
                  <Button size="sm" variant="ghost" aria-label="Remove" onClick={() => setDraft({ ...draft, topics: draft.topics.map((x) => (x.id === t.id ? { ...x, points: x.points.filter((y) => y.id !== p.id) } : x)) })}><IconClose size={14} /></Button>
                </div>
              ))}
            </fieldset>
          ))}
          {editList(draft.topics.length ? "Added by hand" : "Key points", "keyPoints")}
          {editList("Decisions", "decisions")}
          {editList("Open questions", "openQuestions")}
          {editList("Follow-ups", "followUps")}
          <span className="flex gap-2">
            <Button variant="primary" onClick={() => void save()}>Save notes</Button>
            <Button variant="ghost" onClick={() => setEditing(false)}>Cancel</Button>
          </span>
        </div>
      ) : null}
      {canEdit && !editing ? (
        <form
          className="flex flex-wrap items-center gap-2 border-t border-line-faint pt-3"
          onSubmit={(e) => {
            e.preventDefault();
            void addByHand();
          }}
        >
          <select aria-label="Kind" value={manual.kind} onChange={(e) => setManual({ ...manual, kind: e.target.value as typeof manual.kind })} className="h-8 rounded-sm border border-line-input bg-field px-2 text-sm text-ink">
            <option value="decision">Decision</option>
            <option value="point">Key point</option>
            <option value="question">Open question</option>
          </select>
          <input value={manual.text} maxLength={500} onChange={(e) => setManual({ ...manual, text: e.target.value })} placeholder="Add a decision or point by hand" aria-label="Text to add" className="h-8 min-w-0 flex-1 basis-56 rounded-sm border border-line-input bg-field px-2 text-sm text-ink" />
          <Button size="sm" variant="secondary" type="submit" disabled={!manual.text.trim()}>Add</Button>
        </form>
      ) : null}
      <Dialog
        open={confirmRegen}
        onOpenChange={setConfirmRegen}
        title="Regenerate the notes?"
        description="These notes were edited by hand. A new version replaces them; your own decisions and points stay, and your edits to the AI text stay in the old version under Versions."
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

/** "Notes format…" in the meeting's ••• menu: the format is chosen from the meeting type (Auto); this writes the notes once in another one. */
export function NotesFormatDialog({ view, open, onOpenChange, onChanged, fail }: { view: View; open: boolean; onOpenChange: (o: boolean) => void; onChanged: () => void; fail: (m: string) => void }) {
  const [kind, setKind] = useState<NoteKind | "auto">("auto");
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    const r = await act(requestSummary(view.id, "regenerate", kind === "auto" ? null : kind), fail);
    setBusy(false);
    if (r !== undefined) (onOpenChange(false), onChanged());
  };
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Notes format"
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button variant="primary" onClick={() => void go()} disabled={busy}>{busy ? "Writing…" : "Write notes"}</Button>
        </>
      }
    >
      <select aria-label="Notes format" value={kind} onChange={(e) => setKind(e.target.value as NoteKind | "auto")} className="h-9 w-full rounded-sm border border-line-input bg-field px-2 text-base text-ink">
        <option value="auto">Auto</option>
        {NOTE_KINDS.map((k) => <option key={k} value={k}>{NOTE_KIND_LABEL[k]}</option>)}
      </select>
    </Dialog>
  );
}
