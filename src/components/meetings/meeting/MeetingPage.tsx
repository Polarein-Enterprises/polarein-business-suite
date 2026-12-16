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
import { addManualPoint, cancelMeeting, deleteMeeting, enhanceNotes, getTranscript, requestSummary, setNotesView, takeOverMeeting, updateMeetingDetails } from "@/server/meeting-actions";
import type { NoteBlock } from "@/lib/meetings/enhance";
import { Button, IconButton } from "@/components/ui/Button";
import { Input, Textarea } from "@/components/ui/Input";
import { Dialog } from "@/components/ui/Dialog";
import { Popover } from "@/components/ui/Popover";
import { UndoStatus, useUndo } from "@/components/ui/UndoStatus";
import { EditorSkeleton, SkeletonGroup } from "@/components/ui/Skeleton";
import { cx } from "@/components/ui/cx";
import { IconCalendar, IconCheck, IconChevronDown, IconChevronLeft, IconCopy, IconMeetings, IconMore, IconVideo, IconWarning } from "@/components/ui/icons";
import { PLATFORM_LABEL, type PlatformId } from "@/lib/integrations";
import { ContextChip } from "../list/MeetingRow";
import { statusChip, timeText, type Tone } from "../list/sections";
import { BeginDialog, RescheduleDialog } from "./Planned";
import { MoveDialog } from "./MoveDialog";
import { LiveMeeting } from "../live/LiveMeeting";
import { ActionItems } from "./ActionItems";
import { AudioPlayer, Retention, type AudioHandle } from "./Audio";
import { AttendeeChips, RsvpBar, TransferOwner } from "./Attendees";
import { Details } from "./Details";
import { MeetingShare } from "./MeetingShare";
import { JoinLink } from "./JoinLink";
import type { NotesHandle } from "./Notes";
import { Chips, Summary } from "./Summary";
import { Transcript } from "./Transcript";
import { act, fmtDate, speakerNamer, type Gap, type Me, type Pause, type Person, type Segment, type View } from "./shared";

const loading = () => <SkeletonGroup><EditorSkeleton /></SkeletonGroup>;
const MyNotes = dynamic(() => import("./Notes").then((m) => m.MyNotes), { ssr: false, loading }) as ComponentType<{ meetingId: string; version: number; content: Record<string, unknown>[]; sections: string[]; onSaved?: (v: number) => void; fail: (m: string) => void } & RefAttributes<NotesHandle>>;
const EnhancedNotes = dynamic(() => import("./Notes").then((m) => m.EnhancedNotes), { ssr: false, loading });
const ReadOnlyNotes = dynamic(() => import("./Notes").then((m) => m.ReadOnlyNotes), { ssr: false, loading });

type Tab = "agenda" | "summary" | "notes" | "actions" | "decisions" | "transcript" | "details";

export function MeetingPage({ view, people, me, initial, teamspaces, consentText }: { view: View; people: Person[]; me: Me; initial: { seg: string | null; q: string; tab: string | null }; teamspaces: Teamspaces; consentText: string }) {
  const router = useRouter();
  const { status: toast, show } = useUndo(6000);
  const fail = (m: string) => show(m);
  const live = view.meeting.status === "recording" || view.meeting.status === "paused";
  const header = <Header view={view} me={me} teamspaces={teamspaces} consentText={consentText} fail={fail} onChanged={() => router.refresh()} />;
  return (
    <div className="mx-auto w-full max-w-[1200px]">
      {live ? <LiveMeeting view={view} header={header} fail={fail} /> : <Finished view={view} header={header} people={people} me={me} initial={initial} notify={show} fail={fail} />}
      <UndoStatus status={toast} toast />
    </div>
  );
}

type Teamspaces = { id: string; name: string; canAdd: boolean }[];
const menuItem = "flex min-h-8 w-full items-center rounded-sm px-2 text-left text-sm hover:bg-hover pointer-coarse:min-h-11";
const chip = "inline-flex h-7 max-w-full min-w-0 items-center gap-1.5 rounded-sm border border-line bg-surface px-2 text-sm text-ink-2";

function Header({ view, me, teamspaces, consentText, fail, onChanged }: { view: View; me: Me; teamspaces: Teamspaces; consentText: string; fail: (m: string) => void; onChanged: () => void }) {
  const router = useRouter();
  const [title, setTitle] = useState(view.title);
  const [dialog, setDialog] = useState<"trash" | "transfer" | "move" | "reschedule" | "cancel" | "begin" | null>(null);
  const [copied, setCopied] = useState(false);
  // "?begin=1" (the Record this? pop-up) opens Begin recording; it still asks for the consent tick.
  useEffect(() => {
    if (view.meeting.status === "scheduled" && view.level === "full" && new URLSearchParams(window.location.search).get("begin") === "1") (setDialog("begin"), window.history.replaceState(null, "", window.location.pathname));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const canEdit = view.level === "edit" || view.level === "full";
  const saveTitle = () => title.trim() !== view.title && void act(updateMeetingDetails(view.id, { title }), fail).then((r) => r !== undefined && onChanged());
  const m = view.meeting;
  const planned = m.status === "scheduled";
  const chipState = statusChip({ id: view.id, status: m.status, heldAt: m.heldAt, scheduledEnd: m.scheduledEnd, summaryStatus: m.summaryStatus, joinUrl: m.joinUrl, recordedMs: m.recordedMs });
  const tz = m.timeZone ?? view.timeZone;
  const when = `${fmtDate(m.heldAt, tz, { weekday: "short", day: "numeric", month: "short" })}, ${timeText({ id: view.id, status: m.status, heldAt: m.heldAt, scheduledEnd: m.scheduledEnd, summaryStatus: m.summaryStatus, joinUrl: m.joinUrl, recordedMs: m.recordedMs }, tz)}`;
  const joinable = Boolean(m.joinUrl) && (m.status === "scheduled" || m.status === "recording" || m.status === "paused");
  const menu = true; // Export PDF is for everyone who can open the meeting; the rest of the menu checks level itself.
  const cancel = () => (setDialog(null), void act(cancelMeeting(view.id), fail).then((r) => r !== undefined && onChanged()));
  return (
    <header className="flex flex-col gap-3">
      <div className="flex items-center gap-1">
        <Link href="/meetings" className="-ml-1.5 flex items-center gap-1 rounded-xs px-1.5 py-0.5 text-sm text-ink-3 hover:bg-hover hover:text-ink">
          <IconChevronLeft size={14} /> Meetings
        </Link>
        <span className="ml-auto flex items-center gap-1">
          {canEdit ? null : <span className="text-sm text-ink-3">View only</span>}
          {view.level === "full" ? <MeetingShare view={view} fail={fail} /> : null}
          {menu ? (
            <Popover align="end" className="w-60 p-1" trigger={<IconButton label="More" icon={<IconMore size={16} />} />}>
              <a href={`/meetings/${view.id}/export`} target="_blank" rel="noopener" className={menuItem}>Export PDF…</a>
              {planned ? <a href={`/api/meetings/${view.id}/ics`} className={menuItem}>Add to calendar (.ics)</a> : null}
              {planned && view.level === "full" ? (
                <>
                  <button type="button" onClick={() => setDialog("begin")} className={menuItem}>Begin recording…</button>
                  <button type="button" onClick={() => setDialog("reschedule")} className={menuItem}>Reschedule…</button>
                </>
              ) : null}
              {view.isOwner && m.status !== "recording" && m.status !== "paused" ? <button type="button" onClick={() => setDialog("move")} className={menuItem}>Move to another place…</button> : null}
              {view.isOwner ? <button type="button" onClick={() => setDialog("transfer")} className={menuItem}>Transfer ownership…</button> : null}
              {me.isAdmin && !view.isOwner ? (
                <button type="button" onClick={() => confirm("Take over this meeting? You become its owner; this is written to the admin log.") && void act(takeOverMeeting(view.id), fail).then((r) => r !== undefined && onChanged())} className={menuItem}>
                  Take over this meeting
                </button>
              ) : null}
              {planned && view.level === "full" ? <button type="button" onClick={() => setDialog("cancel")} className={menuItem}>Cancel meeting…</button> : null}
              {view.level === "full" ? <button type="button" onClick={() => setDialog("trash")} className={cx(menuItem, "text-danger-ink")}>Move to Trash</button> : null}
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
          className="min-w-0 flex-1 basis-64 bg-transparent text-title font-bold text-ink outline-none placeholder:text-ink-4"
        />
        <StatusPill label={chipState.label} tone={chipState.tone} />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <span className={cx(chip, "num")}>
          <IconCalendar size={14} className="shrink-0 text-ink-3" />
          <span className="truncate">{when}</span>
        </span>
        {view.isOwner && m.status !== "recording" && m.status !== "paused" ? (
          <button type="button" onClick={() => setDialog("move")} title="Move to another place" aria-label={`Where it lives: ${view.context.name ?? view.context.type}. Move to another place`} className={cx(chip, "hover:bg-hover")}>
            <ContextChip type={view.context.type} name={view.context.name} className="h-auto bg-transparent px-0" />
            <IconChevronDown size={12} className="shrink-0 text-ink-3" />
          </button>
        ) : (
          <span className={chip}>
            <ContextChip type={view.context.type} name={view.context.name} className="h-auto bg-transparent px-0" />
          </span>
        )}
        {joinable ? (
          <>
            <Button asChild size="sm" variant={planned ? "secondary" : "primary"}>
              <a href={m.joinUrl!} target="_blank" rel="noopener noreferrer">
                <IconVideo size={14} /> Join {PLATFORM_LABEL[m.platform as PlatformId] ?? "call"}
              </a>
            </Button>
            <IconButton label={copied ? "Copied" : "Copy join link"} size="sm" icon={copied ? <IconCheck size={14} /> : <IconCopy size={14} />} onClick={() => void navigator.clipboard.writeText(m.joinUrl!).then(() => (setCopied(true), setTimeout(() => setCopied(false), 2000)))} />
          </>
        ) : null}
        {planned && view.level === "full" ? (
          <Button size="sm" variant="primary" icon={<IconMeetings size={14} />} onClick={() => setDialog("begin")}>
            Begin recording
          </Button>
        ) : null}
      </div>
      <AttendeeChips view={view} fail={fail} />
      <RsvpBar view={view} me={me} fail={fail} onChanged={onChanged} />

      <TransferOwner view={view} open={dialog === "transfer"} onOpenChange={(o) => setDialog(o ? "transfer" : null)} fail={fail} onDone={() => (onChanged(), router.refresh())} />
      <MoveDialog view={view} teamspaces={teamspaces} open={dialog === "move"} onOpenChange={(o) => setDialog(o ? "move" : null)} fail={fail} onDone={onChanged} />
      <RescheduleDialog view={view} open={dialog === "reschedule"} onOpenChange={(o) => setDialog(o ? "reschedule" : null)} fail={fail} onDone={onChanged} />
      <BeginDialog view={view} consentText={consentText} open={dialog === "begin"} onOpenChange={(o) => setDialog(o ? "begin" : null)} />
      <Dialog
        open={dialog === "cancel"}
        onOpenChange={(o) => setDialog(o ? "cancel" : null)}
        title="Cancel this meeting?"
        description="Attendees with accounts get a note in their Inbox. The meeting stays in the list, marked Cancelled."
        footer={
          <>
            <Button variant="ghost" onClick={() => setDialog(null)}>Keep it</Button>
            <Button variant="danger" onClick={cancel}>Cancel meeting</Button>
          </>
        }
      />
      <Dialog
        open={dialog === "trash"}
        onOpenChange={(o) => setDialog(o ? "trash" : null)}
        title="Move this meeting to Trash?"
        description="Attendees lose it from their list. You can restore it from Trash on the Meetings page."
        footer={
          <>
            <Button variant="ghost" onClick={() => setDialog(null)}>Cancel</Button>
            <Button variant="danger" onClick={() => void act(deleteMeeting(view.id), fail).then((r) => r !== undefined && router.push("/meetings"))}>Move to Trash</Button>
          </>
        }
      />
    </header>
  );
}

const PILL: Record<Tone, string> = { live: "bg-danger-soft text-danger-ink", info: "bg-info-soft text-info-ink", success: "bg-success-soft text-success-ink", warning: "bg-warning-soft text-warning-ink", danger: "bg-danger-soft text-danger-ink", neutral: "bg-hover text-ink-2" };
function StatusPill({ label, tone }: { label: string; tone: Tone }) {
  return <span className={cx("inline-flex h-6 shrink-0 items-center rounded-full px-2.5 text-xs font-medium", PILL[tone])}>{label}</span>;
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

function Finished({ view, header, people, me, initial, notify, fail }: { view: View; header: React.ReactNode; people: Person[]; me: Me; initial: { seg: string | null; q: string; tab: string | null }; notify: (m: string) => void; fail: (m: string) => void }) {
  const router = useRouter();
  const refresh = () => router.refresh();
  const canEdit = view.level === "edit" || view.level === "full";
  const tabs = useMemo(() => {
    const t: { id: Tab; label: string }[] = [];
    if (view.meeting.agenda || view.meeting.location || (canEdit && (view.meeting.status === "scheduled" || view.meeting.status === "cancelled"))) t.push({ id: "agenda", label: "Agenda" });
    if (view.scope.summary) t.push({ id: "summary", label: "Summary" });
    if (view.notepad || view.ownerNotes) t.push({ id: "notes", label: "Notes" });
    if (view.scope.action_items) t.push({ id: "actions", label: "Action items" });
    if (view.scope.summary) t.push({ id: "decisions", label: "Decisions" });
    if (view.scope.transcript && view.transcript) t.push({ id: "transcript", label: "Transcript" });
    t.push({ id: "details", label: "Details" });
    return t;
  }, [view, canEdit]);
  const [tabPick, setTabPick] = useState<Tab | null>((initial.seg ? "transcript" : (initial.tab as Tab | null)) ?? null);
  const tab: Tab = tabs.find((x) => x.id === tabPick)?.id ?? (view.meeting.status === "scheduled" ? tabs[0].id : (["summary", "notes", "actions"] as Tab[]).find((id) => tabs.some((x) => x.id === id)) ?? tabs[0].id);
  const pickTab = (id: Tab) => (setTabPick(id), window.history.replaceState(null, "", `?tab=${id}`));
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
  const hasTranscript = tabs.some((x) => x.id === "transcript");
  const jumpTo = (segmentId: string) => {
    if (hasTranscript) setTabPick("transcript");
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
    <div className="mx-auto flex w-full max-w-[860px] flex-col gap-6 pb-28">
      <div className="flex flex-col gap-3">
        {header}
        {m.status === "failed" ? (
          <p role="alert" className="flex items-center gap-2 rounded-md bg-danger-soft px-3 py-2 text-sm text-danger-ink">
            <IconWarning size={16} /> {m.failureReason ?? "This meeting couldn't be processed."}
          </p>
        ) : null}
        {showSteps ? <Steps view={view} fail={fail} onChanged={refresh} /> : null}
        {due ? <Retention view={view} rec={due} canManage onChanged={refresh} fail={fail} /> : null}
      </div>
      <TabBar tabs={tabs} value={tab} onChange={pickTab} />
      <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} tabIndex={-1} className="min-w-0 outline-none">
        {tab === "agenda" ? <Agenda view={view} canEdit={canEdit} onChanged={refresh} fail={fail} /> : null}
        {tab === "summary" ? <Summary view={view} startOf={startOf} onJump={jumpTo} onChanged={refresh} notify={notify} fail={fail} /> : null}
        {tab === "notes" ? <NotesTab view={view} onJump={jumpTo} onChanged={refresh} fail={fail} /> : null}
        {tab === "actions" ? <ActionItems view={view} people={people} startOf={startOf} onJump={jumpTo} notify={notify} fail={fail} /> : null}
        {tab === "decisions" ? <Decisions view={view} canEdit={canEdit} startOf={startOf} onJump={jumpTo} onChanged={refresh} fail={fail} /> : null}
        {tab === "transcript" ? <div className="flex h-[70dvh] min-h-[420px] flex-col">{transcriptPanel}</div> : null}
        {tab === "details" ? (
          <div className="flex max-w-xl flex-col gap-6">
            {m.status !== "cancelled" ? <JoinLink view={view} isAdmin={me.isAdmin} onChanged={refresh} fail={fail} /> : null}
            {detailsPanel}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function TabBar({ tabs, value, onChange }: { tabs: { id: Tab; label: string }[]; value: Tab; onChange: (t: Tab) => void }) {
  const onKey = (e: React.KeyboardEvent) => {
    const i = tabs.findIndex((t) => t.id === value);
    const next = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : null;
    if (next === null) return;
    e.preventDefault();
    const t = tabs[(next + tabs.length) % tabs.length];
    onChange(t.id);
    document.getElementById(`tab-${t.id}`)?.focus();
  };
  return (
    <div role="tablist" aria-label="Meeting sections" onKeyDown={onKey} className="-mx-4 flex gap-1 overflow-x-auto border-b border-line px-4 sm:mx-0 sm:px-0">
      {tabs.map((t) => (
        <button
          key={t.id}
          id={`tab-${t.id}`}
          role="tab"
          type="button"
          aria-selected={value === t.id}
          aria-controls={`panel-${t.id}`}
          tabIndex={value === t.id ? 0 : -1}
          onClick={() => onChange(t.id)}
          className={cx("relative h-10 shrink-0 px-3 text-sm font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-(--accent-mark)", value === t.id ? "text-ink after:absolute after:inset-x-2 after:bottom-[-1px] after:h-0.5 after:bg-accent" : "text-ink-3 hover:text-ink")}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

/** Dial-in number and the schedule options set when the meeting was planned. */
function Extras({ m }: { m: View["meeting"] }) {
  const o = m.options;
  const bits = [o.waitingRoom ? "Waiting room on" : null, o.autoTranscribe ? "Asks to start transcribing" : null, o.reminderMinutes ? `Reminder ${o.reminderMinutes >= 1440 ? "1 day" : `${o.reminderMinutes} min`} before` : null, o.seriesId ? "Part of a repeating series" : null].filter(Boolean);
  return (
    <>
      {m.dialIn ? <p className="text-base text-ink">Dial-in: {m.dialIn}</p> : null}
      {bits.length ? <p className="text-sm text-ink-3">{bits.join(" · ")}</p> : null}
    </>
  );
}

function Agenda({ view, canEdit, onChanged, fail }: { view: View; canEdit: boolean; onChanged: () => void; fail: (m: string) => void }) {
  const m = view.meeting;
  const [agenda, setAgenda] = useState(m.agenda ?? "");
  const [place, setPlace] = useState(m.location ?? "");
  const save = (patch: Record<string, unknown>) => void act(updateMeetingDetails(view.id, patch), fail).then((r) => r !== undefined && onChanged());
  const editable = canEdit && (m.status === "scheduled" || m.status === "cancelled" || m.status === "ready");
  if (!editable)
    return (
      <div className="flex flex-col gap-4">
        {m.location ? <p className="text-base text-ink">Place: {m.location}</p> : null}
        <Extras m={m} />
        {m.agenda ? <p className="text-base whitespace-pre-line text-ink">{m.agenda}</p> : <p className="text-base text-ink-3">No agenda.</p>}
      </div>
    );
  return (
    <div className="flex max-w-2xl flex-col gap-4">
      <Extras m={m} />
      <label className="flex flex-col gap-1.5 text-sm font-medium text-ink-2">
        Agenda
        <Textarea value={agenda} rows={8} maxLength={5000} placeholder="What to cover" onChange={(e) => setAgenda(e.target.value)} onBlur={() => agenda !== (m.agenda ?? "") && save({ agenda: agenda.trim() || null })} className="font-normal" />
      </label>
      <label className="flex flex-col gap-1.5 text-sm font-medium text-ink-2">
        Place
        <Input value={place} maxLength={300} placeholder="Room, address or phone" onChange={(e) => setPlace(e.target.value)} onBlur={() => place !== (m.location ?? "") && save({ location: place.trim() || null })} className="font-normal" />
      </label>
    </div>
  );
}

type Decision = { id: string; text: string; segment_ids: string[]; manual?: boolean };
function Decisions({ view, canEdit, startOf, onJump, onChanged, fail }: { view: View; canEdit: boolean; startOf: (id: string) => number | undefined; onJump: (id: string) => void; onChanged: () => void; fail: (m: string) => void }) {
  const [text, setText] = useState("");
  const items = (view.summary?.decisions ?? []) as Decision[];
  const add = async () => {
    if (!text.trim()) return;
    if ((await act(addManualPoint(view.id, { kind: "decision", text }), fail)) !== undefined) (setText(""), onChanged());
  };
  return (
    <section aria-label="Decisions" className="flex max-w-2xl flex-col gap-4">
      {items.length ? (
        <ul className="flex flex-col divide-y divide-line-faint">
          {items.map((d) => (
            <li key={d.id} className="py-2.5 text-base text-ink">
              {d.text}
              <Chips ids={d.segment_ids} startOf={startOf} onJump={onJump} />
              {d.manual ? <span className="ml-1.5 text-xs text-ink-3">added by hand</span> : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-base text-ink-3">No decisions recorded yet.</p>
      )}
      {canEdit && view.meeting.status === "ready" ? (
        <form className="flex gap-2" onSubmit={(e) => (e.preventDefault(), void add())}>
          <Input value={text} maxLength={500} aria-label="Add a decision" placeholder="Add a decision" onChange={(e) => setText(e.target.value)} />
          <Button type="submit" variant="secondary" disabled={!text.trim()}>Add</Button>
        </form>
      ) : null}
    </section>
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
