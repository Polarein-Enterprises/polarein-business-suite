"use client";
/*
 * 7.3 /meetings/[id]: one page that follows the meeting's status.
 * - recording / paused: the live view (../live/LiveMeeting).
 * - processing: the steps (finishing audio, transcript, notes, summary) with Try again when one failed, over the
 *   finished layout, which fills in as each part lands (the page refreshes every 3 s while anything is pending).
 * - ready: one document (summary, then notes, then action items, each only when the person's scope has it); the
 *   transcript with the audio player, and the details, open in the side panel (Panel.tsx).
 * ?seg=<segment id>&q=<words> (search hits) opens the Transcript at that line with the words highlighted.
 */
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type ComponentType, type RefAttributes } from "react";
import { deleteMeeting, enhanceNotes, getTranscript, requestSummary, setNotesView, takeOverMeeting, updateMeetingDetails } from "@/server/meeting-actions";
import type { NoteBlock } from "@/lib/meetings/enhance";
import { Button, IconButton } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Popover } from "@/components/ui/Popover";
import { UndoStatus, useUndo } from "@/components/ui/UndoStatus";
import { EditorSkeleton, SkeletonGroup } from "@/components/ui/Skeleton";
import { cx } from "@/components/ui/cx";
import { IconCheck, IconChevronLeft, IconMore, IconWarning } from "@/components/ui/icons";
import { LiveMeeting } from "../live/LiveMeeting";
import { ActionItems } from "./ActionItems";
import { AudioPlayer, Retention, type AudioHandle } from "./Audio";
import { AttendeeChips, RsvpBar, TransferOwner } from "./Attendees";
import { Details } from "./Details";
import { MeetingShare } from "./MeetingShare";
import { JoinLink } from "./JoinLink";
import type { NotesHandle } from "./Notes";
import { Summary } from "./Summary";
import { Transcript } from "./Transcript";
import { Page, SidePanel, useWide } from "./Panel";
import { act, fmtDate, speakerNamer, type Gap, type Me, type Pause, type Person, type Segment, type View } from "./shared";

const loading = () => <SkeletonGroup><EditorSkeleton /></SkeletonGroup>;
const MyNotes = dynamic(() => import("./Notes").then((m) => m.MyNotes), { ssr: false, loading }) as ComponentType<{ meetingId: string; version: number; content: Record<string, unknown>[]; sections: string[]; onSaved?: (v: number) => void; fail: (m: string) => void } & RefAttributes<NotesHandle>>;
const EnhancedNotes = dynamic(() => import("./Notes").then((m) => m.EnhancedNotes), { ssr: false, loading });
const ReadOnlyNotes = dynamic(() => import("./Notes").then((m) => m.ReadOnlyNotes), { ssr: false, loading });

type Tab = "notes" | "summary" | "actions" | "transcript";
type Panel = "transcript" | "details" | "none";

export function MeetingPage({ view, people, me, initial }: { view: View; people: Person[]; me: Me; initial: { seg: string | null; q: string } }) {
  const router = useRouter();
  const { status: toast, show } = useUndo(6000);
  const fail = (m: string) => show(m);
  const live = view.meeting.status === "recording" || view.meeting.status === "paused";
  const header = <Header view={view} me={me} fail={fail} onChanged={() => router.refresh()} />;
  return (
    <div className="mx-auto w-full max-w-[1200px]">
      {live ? <LiveMeeting view={view} header={header} fail={fail} /> : <Finished view={view} header={header} people={people} me={me} initial={initial} notify={show} fail={fail} />}
      <UndoStatus status={toast} toast />
    </div>
  );
}

function Header({ view, me, fail, onChanged }: { view: View; me: Me; fail: (m: string) => void; onChanged: () => void }) {
  const router = useRouter();
  const [title, setTitle] = useState(view.title);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [transfer, setTransfer] = useState(false);
  const canEdit = view.level === "edit" || view.level === "full";
  const saveTitle = () => title.trim() !== view.title && void act(updateMeetingDetails(view.id, { title }), fail).then((r) => r !== undefined && onChanged());
  const m = view.meeting;
  const badge = { scheduled: "Planned", recording: "Recording", paused: "Paused", processing: "Processing", ready: null, failed: "Failed", cancelled: "Cancelled" }[m.status];
  return (
    <header className="flex flex-col gap-1">
      <div className="flex items-center gap-1">
        <Link href="/meetings" className="-ml-1.5 flex items-center gap-1 rounded-xs px-1.5 py-0.5 text-sm text-ink-3 hover:bg-hover hover:text-ink">
          <IconChevronLeft size={14} /> Meetings
        </Link>
        <span className="ml-auto flex items-center gap-1">
          {canEdit ? null : <span className="text-sm text-ink-3">View only</span>}
          {view.level === "full" ? <MeetingShare view={view} fail={fail} /> : null}
          {view.level === "full" || (me.isAdmin && !view.isOwner) ? (
            <Popover align="end" className="w-56 p-1" trigger={<IconButton label="More" icon={<IconMore size={16} />} />}>
              {me.isAdmin && !view.isOwner ? (
                <button type="button" onClick={() => confirm("Take over this meeting? You become its owner; this is written to the admin log.") && void act(takeOverMeeting(view.id), fail).then((r) => r !== undefined && onChanged())} className="flex min-h-8 w-full items-center rounded-sm px-2 text-left text-sm hover:bg-hover">
                  Take over this meeting
                </button>
              ) : null}
              {view.isOwner ? (
                <button type="button" onClick={() => setTransfer(true)} className="flex min-h-8 w-full items-center rounded-sm px-2 text-left text-sm hover:bg-hover">
                  Transfer ownership…
                </button>
              ) : null}
              {view.level === "full" ? (
                <button type="button" onClick={() => setConfirmDelete(true)} className="flex min-h-8 w-full items-center rounded-sm px-2 text-left text-sm text-danger-ink hover:bg-hover">
                  Move to Trash
                </button>
              ) : null}
            </Popover>
          ) : null}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <input
          value={title}
          readOnly={!canEdit}
          maxLength={200}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={saveTitle}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
          placeholder="Untitled meeting"
          aria-label="Meeting title"
          className="min-w-0 flex-1 bg-transparent text-title font-bold text-ink outline-none placeholder:text-ink-4"
        />
        {badge ? <span className={cx("rounded-full px-2 py-0.5 text-xs font-medium", m.status === "failed" ? "bg-danger-soft text-danger-ink" : m.status === "recording" ? "bg-danger-soft text-danger-ink" : "bg-surface-sunken text-ink-2")}>{badge}</span> : null}
      </div>
      <p className="text-sm text-ink-3">
        {fmtDate(m.heldAt, view.timeZone, { weekday: "long", day: "numeric", month: "long" })}
        {m.templateSnapshot.name ? ` · ${m.templateSnapshot.name}` : ""}
        {view.attendees.length ? ` · ${view.attendees.length} attendee${view.attendees.length === 1 ? "" : "s"}` : ""}
      </p>
      <JoinLink view={view} isAdmin={me.isAdmin} onChanged={onChanged} fail={fail} />
      <AttendeeChips view={view} fail={fail} />
      <RsvpBar view={view} me={me} fail={fail} onChanged={onChanged} />
      <TransferOwner view={view} open={transfer} onOpenChange={setTransfer} fail={fail} onDone={() => (onChanged(), router.refresh())} />
      <Dialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title="Move this meeting to Trash?"
        description="Attendees lose it from their list. You can restore it from Trash."
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmDelete(false)}>Cancel</Button>
            <Button variant="danger" onClick={() => void act(deleteMeeting(view.id), fail).then((r) => r !== undefined && router.push("/meetings"))}>Move to Trash</Button>
          </>
        }
      />
    </header>
  );
}

/* Processing and ready ----------------------------------------------------------------------------------------- */

type StepState = "none" | "queued" | "running" | "ready" | "failed";
function Steps({ view, fail, onChanged }: { view: View; fail: (m: string) => void; onChanged: () => void }) {
  const rec = view.recordings[0];
  const t = view.transcript?.status;
  const steps: { label: string; state: StepState; retry?: () => void }[] = [
    ...(rec ? [{ label: "Finishing audio", state: (rec.status === "ready" ? "ready" : rec.status === "failed" ? "failed" : "running") as StepState }] : []),
    ...(t ? [{ label: "Finishing transcript", state: (t === "ready" ? "ready" : t === "failed" ? "failed" : "running") as StepState }] : []),
    ...(view.notepad && view.aiConfigured ? [{ label: "Writing your notes", state: view.notepad.enhanceStatus as StepState, retry: () => void act(enhanceNotes(view.id), fail).then(onChanged) }] : []),
    ...(view.scope.summary && view.aiConfigured ? [{ label: "Writing the summary", state: view.meeting.summaryStatus as StepState, retry: () => void act(requestSummary(view.id, "retry"), fail).then(onChanged) }] : []),
  ].filter((s) => s.state !== "none");
  return (
    <ol className="flex flex-wrap gap-x-6 gap-y-2 text-ink-2" aria-label="Processing">
      {steps.map((s) => (
        <li key={s.label} className="flex items-center gap-2 text-sm">
          {s.state === "ready" ? (
            <IconCheck size={14} className="text-success" />
          ) : s.state === "failed" ? (
            <IconWarning size={14} className="text-danger" />
          ) : (
            <span className={cx("size-2 rounded-full", s.state === "running" ? "animate-pulse bg-accent" : "bg-ink-4")} />
          )}
          <span className={s.state === "ready" ? "text-ink-3" : "text-ink"}>{s.label}</span>
          {s.state === "failed" && s.retry ? <Button size="sm" variant="ghost" onClick={s.retry}>Try again</Button> : null}
        </li>
      ))}
    </ol>
  );
}

function Finished({ view, header, people, me, initial, notify, fail }: { view: View; header: React.ReactNode; people: Person[]; me: Me; initial: { seg: string | null; q: string }; notify: (m: string) => void; fail: (m: string) => void }) {
  const router = useRouter();
  const refresh = () => router.refresh();
  const tabs = useMemo(() => {
    const t: { id: Tab; label: string }[] = [];
    if (view.notepad || view.ownerNotes) t.push({ id: "notes", label: "Notes" });
    if (view.scope.summary) t.push({ id: "summary", label: "Summary" });
    if (view.scope.action_items) t.push({ id: "actions", label: "Action items" });
    if (view.scope.transcript && view.transcript) t.push({ id: "transcript", label: "Transcript" });
    return t;
  }, [view]);
  const [segments, setSegments] = useState<Segment[]>([]);
  const [gaps, setGaps] = useState<Gap[]>([]);
  const [pauses, setPauses] = useState<Pause[]>([]);
  const [canEditT, setCanEditT] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [reload, setReload] = useState(0);
  const [focus, setFocus] = useState<{ id: string; n: number } | null>(initial.seg ? { id: initial.seg, n: 0 } : null);
  const [playing, setPlaying] = useState<number | null>(null);
  const audio = useRef<AudioHandle>(null);
  const nameOf = speakerNamer(view);
  const m = view.meeting;

  const t = view.transcript;
  useEffect(() => {
    if (!t) return;
    void getTranscript(view.id, { hidden }).then((r) => {
      if (!r.ok) return;
      setSegments(r.data.segments as Segment[]);
      setGaps(r.data.gaps as Gap[]);
      setPauses(r.data.pauses as Pause[]);
      setCanEditT(Boolean(r.data.canEdit) && r.data.transcript?.status === "ready");
    });
  }, [view.id, t?.status, t?.segmentCount, t?.editedSegmentCount, hidden, view.attendees, reload]); // eslint-disable-line react-hooks/exhaustive-deps

  const pending = m.status === "processing" || [m.summaryStatus, view.notepad?.enhanceStatus].some((s) => s === "queued" || s === "running") || view.recordings.some((r) => r.status === "finalizing");
  useEffect(() => {
    if (!pending) return;
    const i = setInterval(() => router.refresh(), 3000);
    return () => clearInterval(i);
  }, [pending, router]);

  const starts = useMemo(() => new Map(segments.map((s) => [s.id, s.startMs])), [segments]);
  const startOf = (id: string) => starts.get(id);
  const withAudio = view.recordings.find((r) => r.audio.length && !r.audioDeletedAt);
  const jump = (segmentId: string) => {
    setFocus((f) => ({ id: segmentId, n: (f?.n ?? 0) + 1 }));
    const ms = starts.get(segmentId);
    if (ms !== undefined && withAudio) audio.current?.seek(ms);
  };
  const showSteps = m.status === "processing" || pending;
  const wide = useWide();
  const [panelPick, setPanel] = useState<Panel | null>(initial.seg ? "transcript" : null);
  const hasTranscript = tabs.some((x) => x.id === "transcript");
  const panel: Panel | null = panelPick ?? (wide && hasTranscript ? "transcript" : null);
  const openPanel = (p: Panel) => setPanel(panel === p ? "none" : p);
  const jumpTo = (segmentId: string) => {
    if (hasTranscript) setPanel("transcript");
    jump(segmentId);
  };

  const transcriptPanel = (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      {withAudio ? <AudioPlayer ref={audio} rec={withAudio} mode={m.mode} onTime={setPlaying} /> : null}
      <Transcript
        meetingId={view.id}
        segments={segments}
        gaps={gaps}
        pauses={pauses}
        nameOf={nameOf}
        attendees={view.attendees}
        timeZone={view.timeZone}
        canName={view.level === "edit" || view.level === "full"}
        canEdit={canEditT}
        playingMs={playing}
        onSeek={withAudio ? (ms) => audio.current?.seek(ms) : undefined}
        onSegmentsChange={setSegments}
        onChanged={() => (setReload((n) => n + 1), refresh())}
        focus={focus}
        initialQuery={initial.q}
        showHidden={hidden}
        onShowHidden={canEditT ? setHidden : undefined}
        fail={fail}
        className="flex-1"
      />
    </div>
  );
  const detailsPanel = (
    <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto">
      <Details view={view} onChanged={refresh} fail={fail} />
      {view.recordings.map((r) => <Retention key={r.id} view={view} rec={r} canManage={view.isOwner || me.isAdmin} onChanged={refresh} fail={fail} />)}
    </div>
  );
  const due = view.recordings.find((r) => r.deleteStatus === "due" && r.audio.length && (view.isOwner || me.isAdmin));

  return (
    <Page
      panel={
        <SidePanel open={panel === "transcript" || panel === "details"} onClose={() => setPanel("none")} title={panel === "details" ? "Details" : "Transcript"}>
          {panel === "details" ? detailsPanel : transcriptPanel}
        </SidePanel>
      }
    >
      <div className="flex flex-col gap-10">
        <div className="flex flex-col gap-3">
          {header}
          <div className="flex flex-wrap items-center justify-end gap-1">
            {hasTranscript ? <Button size="sm" variant="ghost" aria-pressed={panel === "transcript"} onClick={() => openPanel("transcript")}>Transcript</Button> : null}
            <Button size="sm" variant="ghost" aria-pressed={panel === "details"} onClick={() => openPanel("details")}>Details</Button>
          </div>
          {m.status === "failed" ? (
            <p role="alert" className="flex items-center gap-2 rounded-md bg-danger-soft px-3 py-2 text-sm text-danger-ink">
              <IconWarning size={16} /> {m.failureReason ?? "This meeting couldn't be processed."}
            </p>
          ) : null}
          {showSteps ? <Steps view={view} fail={fail} onChanged={refresh} /> : null}
          {due ? <Retention view={view} rec={due} canManage onChanged={refresh} fail={fail} /> : null}
        </div>
        {view.scope.summary ? <Summary view={view} startOf={startOf} onJump={jumpTo} onChanged={refresh} notify={notify} fail={fail} /> : null}
        {view.notepad || view.ownerNotes ? <NotesTab view={view} onJump={jumpTo} onChanged={refresh} fail={fail} /> : null}
        {view.scope.action_items ? <ActionItems view={view} people={people} startOf={startOf} onJump={jumpTo} notify={notify} fail={fail} /> : null}
      </div>
    </Page>
  );
}

function NotesTab({ view, onJump, onChanged, fail }: { view: View; onJump: (segId: string) => void; onChanged: () => void; fail: (m: string) => void }) {
  const n = view.notepad;
  const [mode, setMode] = useState<"enhanced" | "original">(n?.enhancedContent && n.viewMode === "enhanced" ? "enhanced" : "original");
  const [version, setVersion] = useState(n?.version ?? 0);
  const [confirmAgain, setConfirmAgain] = useState(false);
  if (!n) return view.ownerNotes ? <ReadOnlyNotes content={view.ownerNotes as NoteBlock[]} /> : <p className="text-sm text-ink-3">No notes shared.</p>;
  const pick = (v: "enhanced" | "original") => {
    setMode(v);
    void act(setNotesView(view.id, v), fail);
  };
  const enhance = async () => {
    setConfirmAgain(false);
    if ((await act(enhanceNotes(view.id), fail)) !== undefined) onChanged();
  };
  const busy = n.enhanceStatus === "queued" || n.enhanceStatus === "running";
  const stale = Boolean(n.enhancedContent) && n.enhancedFromVersion !== null && version > n.enhancedFromVersion;
  return (
    <section aria-label="Notes" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        {n.enhancedContent ? (
          <span role="radiogroup" aria-label="Notes view" className="flex rounded-sm bg-surface-sunken p-0.5">
            {(["enhanced", "original"] as const).map((v) => (
              <button key={v} type="button" role="radio" aria-checked={mode === v} onClick={() => pick(v)} className={cx("h-7 rounded-xs px-3 text-sm font-medium", mode === v ? "bg-surface-raised text-ink shadow-sm" : "text-ink-3 hover:text-ink")}>
                {v === "enhanced" ? "Enhanced" : "Original"}
              </button>
            ))}
          </span>
        ) : (
          <h2 className="text-lg font-semibold text-ink">My notes</h2>
        )}
        <span className="ml-auto flex items-center gap-2 text-sm text-ink-3">
          {busy ? <><span className="size-2 animate-pulse rounded-full bg-accent" />Writing your enhanced notes…</> : null}
          {!busy && view.aiConfigured && view.meeting.status !== "processing" && (n.enhanceStatus === "failed" || n.enhanceStatus === "none") ? <Button size="sm" variant="secondary" onClick={() => void enhance()}>Enhance my notes</Button> : null}
          {!busy && stale && view.aiConfigured ? <Button size="sm" variant="ghost" onClick={() => setConfirmAgain(true)}>Enhance again</Button> : null}
        </span>
      </div>
      {n.enhanceError && !busy ? <p role="alert" className="rounded-sm bg-warning-soft px-3 py-2 text-sm text-warning-ink">{n.enhanceError}</p> : null}
      {mode === "enhanced" && n.enhancedContent ? (
        <EnhancedNotes key={JSON.stringify(n.enhancedContent).length + (n.enhancedFromVersion ?? 0)} meetingId={view.id} content={n.enhancedContent as NoteBlock[]} onJump={view.transcript ? onJump : undefined} fail={fail} />
      ) : (
        <MyNotes meetingId={view.id} version={n.version} content={n.content} sections={[]} onSaved={setVersion} fail={fail} />
      )}
      <Dialog
        open={confirmAgain}
        onOpenChange={setConfirmAgain}
        title="Enhance your notes again?"
        description="The Enhanced tab is replaced, including AI text you kept and anything you typed there."
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmAgain(false)}>Cancel</Button>
            <Button variant="primary" onClick={() => void enhance()}>Enhance again</Button>
          </>
        }
      />
    </section>
  );
}
