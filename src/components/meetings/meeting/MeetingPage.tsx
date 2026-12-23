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
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useRef, useState, type ComponentType, type RefAttributes } from "react";
import { cancelMeeting, completeUpload, copySummaryToPage, deleteMeeting, enhanceNotes, getTranscript, requestSummary, sendInvitation, setNotesView, takeOverMeeting, updateMeetingDetails } from "@/server/meeting-actions";
import type { NoteBlock } from "@/lib/meetings/enhance";
import { Button, IconButton } from "@/components/ui/Button";
import { Segmented } from "@/components/ui/Segmented";
import { Input, Textarea } from "@/components/ui/Input";
import { Dialog } from "@/components/ui/Dialog";
import { Popover } from "@/components/ui/Popover";
import { UndoStatus, useUndo } from "@/components/ui/UndoStatus";
import { EditorSkeleton, SkeletonGroup } from "@/components/ui/Skeleton";
import { chevTrigger, cx } from "@/components/ui/cx";
import { AvatarStack } from "@/components/ui/AvatarStack";
import { IconCheck, IconChevronDown, IconChevronLeft, IconClock, IconMeetings, IconMore, IconPencil, IconPhone, IconPin, IconVideo, IconWarning } from "@/components/ui/icons";
import { ServiceLogo, SERVICE_FOR } from "@/components/ui/ServiceLogo";
import { useUserLocale } from "@/i18n/user-locale";
import { PLATFORM_LABEL, type PlatformId } from "@/lib/integrations";
import { useWords } from "../words";
import { ContextChip } from "../list/MeetingRow";
import { statusChip, timeText, type Tone } from "../list/sections";
import { BeginDialog, RescheduleDialog, SinceLastTime } from "./Planned";
import { MoveDialog } from "./MoveDialog";
import { HistoryPanel } from "@/components/page-tools/HistoryPanel";
import { AskBox } from "@/components/meetings/list/AskBox";
import { LiveMeeting } from "../live/LiveMeeting";
import { RecoverRecording } from "../live/RecoverRecording";
import { ActionItems } from "./ActionItems";
import { AudioPlayer, Retention, type AudioHandle } from "./Audio";
import { AttendeeSection, RsvpBar, TransferOwner } from "./Attendees";
import { Details, HeldAt } from "./Details";
import { useExports } from "./Export";
import { MeetingShare } from "./MeetingShare";
import { JoinLink } from "./JoinLink";
import { Notetaker } from "./Notetaker";
import { useWide } from "./Panel";
import type { NotesHandle } from "./Notes";
import { Summary } from "./Summary";
import { notesProps } from "./NotesFont";
import { Transcript } from "./Transcript";
import { act, fmtDate, fmtTime, OFFLINE, speakerNamer, type Gap, type Me, type Pause, type Person, type Segment, type View } from "./shared";
import { useCopy } from "@/lib/use-copy";

const loading = () => <SkeletonGroup><EditorSkeleton /></SkeletonGroup>;
const MyNotes = dynamic(() => import("./Notes").then((m) => m.MyNotes), { ssr: false, loading }) as ComponentType<{ meetingId: string; version: number; content: Record<string, unknown>[]; sections: string[]; onSaved?: (v: number) => void; fail: (m: string) => void } & RefAttributes<NotesHandle>>;
const EnhancedNotes = dynamic(() => import("./Notes").then((m) => m.EnhancedNotes), { ssr: false, loading });
const ReadOnlyNotes = dynamic(() => import("./Notes").then((m) => m.ReadOnlyNotes), { ssr: false, loading });

type Tab = "notes" | "transcript" | "actions" | "details";
/** Links from before the tabs were merged still land on the right one. */
const TAB_ALIAS: Record<string, Tab> = { summary: "notes", decisions: "notes", agenda: "details" };

export function MeetingPage({ view, people, me, initial, teamspaces, consentText }: { view: View; people: Person[]; me: Me; initial: { seg: string | null; q: string; tab: string | null }; teamspaces: Teamspaces; consentText: string }) {
  const router = useRouter();
  const t = useTranslations("meetings.page");
  const { status: toast, show } = useUndo(6000);
  const fail = (m: string) => show(m === OFFLINE ? t("offline") : m);
  const live = view.meeting.status === "recording" || view.meeting.status === "paused";
  const header: HeaderRender = (o) => <Header view={view} me={me} teamspaces={teamspaces} consentText={consentText} notify={show} fail={fail} onChanged={() => router.refresh()} {...o} />;
  return (
    <div data-meeting-page className="mx-auto w-full max-w-[1200px]">
      {live ? <LiveMeeting view={view} header={header} fail={fail} /> : (<>{view.isOwner ? <RecoverRecording meetingId={view.id} recordingIds={view.recordings.filter((r) => r.kind !== "upload").map((r) => r.id)} /> : null}<Finished view={view} header={header} people={people} me={me} initial={initial} notify={show} fail={fail} /></>)}
      <UndoStatus status={toast} toast />
    </div>
  );
}

type Teamspaces = { id: string; name: string; canAdd: boolean }[];
/** The header is drawn by the page, or by the live screen (recording badge and language beside the facts). */
export type HeaderOpts = { badge?: React.ReactNode; extra?: React.ReactNode; onGuests?: () => void };
export type HeaderRender = (o: HeaderOpts) => React.ReactNode;
const exportRow = "flex min-h-9 items-center rounded-sm px-2 text-sm text-ink hover:bg-hover pointer-coarse:min-h-11";
const menuItem = "flex min-h-8 w-full items-center rounded-sm px-2 text-left text-sm hover:bg-hover pointer-coarse:min-h-11";

function Header({ view, me, teamspaces, consentText, notify, fail, onChanged, badge, extra, onGuests }: HeaderOpts & { view: View; me: Me; teamspaces: Teamspaces; consentText: string; notify: (m: string) => void; fail: (m: string) => void; onChanged: () => void }) {
  const copy = useCopy();
  const t = useTranslations("meetings.page");
  const words = useWords();
  const loc = useUserLocale();
  const router = useRouter();
  const [title, setTitle] = useState(view.title);
  const [dialog, setDialog] = useState<"trash" | "transfer" | "move" | "reschedule" | "cancel" | "begin" | "history" | "ask" | null>(null);
  // "?begin=1" (the Record this? pop-up) opens Begin recording; it still asks for the consent tick.
  useEffect(() => {
    if (view.meeting.status === "scheduled" && view.level === "full" && new URLSearchParams(window.location.search).get("begin") === "1") (setDialog("begin"), window.history.replaceState(null, "", window.location.pathname));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const canEdit = view.level === "edit" || view.level === "full";
  const saveTitle = () => title.trim() !== view.title && void act(updateMeetingDetails(view.id, { title }), fail).then((r) => r !== undefined && onChanged());
  const m = view.meeting;
  const planned = m.status === "scheduled";
  const chipState = statusChip({ id: view.id, status: m.status, heldAt: m.heldAt, scheduledEnd: m.scheduledEnd, summaryStatus: m.summaryStatus, joinUrl: m.joinUrl, recordedMs: m.recordedMs }, undefined, words);
  const tz = m.timeZone ?? view.timeZone;
  const zone = new Intl.DateTimeFormat("en-IN", { timeZone: loc.timeZone ?? tz, timeZoneName: "short" }).formatToParts(new Date(m.heldAt)).find((p) => p.type === "timeZoneName")?.value ?? tz;
  const range = timeText({ id: view.id, status: m.status, heldAt: m.heldAt, scheduledEnd: m.scheduledEnd, summaryStatus: m.summaryStatus, joinUrl: m.joinUrl, recordedMs: m.recordedMs }, tz, words).replace(/ · \d.*$/, "");
  const day = fmtDate(m.heldAt, tz, { weekday: "short", day: "numeric", month: "short" }, loc);
  const whenLive = `${day}, ${fmtTime(m.heldAt, tz, loc)}`;
  const whenText = `${day}, ${range}`;
  const joinable = Boolean(m.joinUrl) && m.status !== "cancelled"; // the link shows in every state except Cancelled (docs/meetings/LIFECYCLE.md)
  const startable = (planned || m.status === "not_recorded") && view.level === "full";
  const live = m.status === "recording" || m.status === "paused";
  const exports = useExports(view, me, fail);
  const menu = true; // Export PDF is for everyone who can open the meeting; the rest of the menu checks level itself.
  const cancel = () => (setDialog(null), void act(cancelMeeting(view.id), fail).then((r) => r !== undefined && onChanged()));
  return (
    <header className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-1">
        <Link href="/meetings" className="-ml-1.5 flex items-center gap-1 rounded-xs px-1.5 py-0.5 text-sm text-ink-3 hover:bg-hover hover:text-ink">
          <IconChevronLeft size={14} /> <span className={badge ? "max-[430px]:sr-only" : undefined}>{t("meetings")}</span>
        </Link>
        <span className="ml-auto flex items-center gap-1">
          {badge}
          {live ? null : <span className="mr-1 flex"><StatusPill label={chipState.label} tone={chipState.tone} /></span>}
          {canEdit ? null : <span className="text-sm text-ink-3">{t("viewOnly")}</span>}
          {view.level === "full" ? <MeetingShare view={view} font={me.notesFont} exports={exports.links(exportRow)} fail={fail} /> : null}
          {menu ? (
            <Popover align="end" className="w-60 p-1" trigger={<IconButton label={t("more")} icon={<IconMore size={16} />} />}>
              {view.summary && view.bodyOpen ? (
                <button type="button" onClick={() => void fetch(`/api/meetings/${view.id}/notes?format=md`).then((r) => (r.ok ? r.text() : Promise.reject())).then((md) => copy(md)).then((ok) => (ok ? notify(t("copied")) : fail(t("copyFailed"))), () => fail(t("copyFailed")))} className={menuItem}>{t("copyMarkdown")}</button>
              ) : null}
              {exports.links(menuItem)}
              <div role="separator" className="mx-2 my-1 h-px bg-line-faint" />
              {view.summary && view.scope.summary && (view.level === "full" || view.level === "edit") ? <button type="button" onClick={() => setDialog("history")} className={menuItem}>{t("history")}</button> : null}
              {view.summary && view.scope.summary && canEdit && view.linkedPage?.id ? <button type="button" onClick={() => void act(copySummaryToPage(view.id), fail).then((r) => r !== undefined && notify(t("addedTo", { title: view.linkedPage?.title || t("theProjectPage") })))} className={menuItem}>{t("addToProject")}</button> : null}
              {view.summary && view.scope.summary ? <button type="button" onClick={() => setDialog("ask")} className={menuItem}>{t("askMenu")}</button> : null}
              {m.platform !== "none" && m.status !== "cancelled" ? <button type="button" onClick={() => void copy(t("recordingNotice"))} className={menuItem}>{t("copyNotice")}</button> : null}
              {planned ? <a href={`/api/meetings/${view.id}/ics`} className={menuItem}>{t("addIcs")}</a> : null}
              {planned && view.level === "full" ? (
                <>
                  {m.platform === "google_meet" && m.platformStatus === "ready" ? <button type="button" onClick={() => void act(sendInvitation(view.id), fail).then((r) => (r ? notify(t("invitationSent", { count: r.sent, who: t("person", { count: r.sent }) })) : onChanged()))} className={menuItem}>{t("sendInvitation")}</button> : null}
                </>
              ) : null}
              {me.guest ? null : <Link href="/settings/organisation/meetings" className={menuItem}>{t("meetingSettings")}</Link>}
              {view.isOwner ? <button type="button" onClick={() => setDialog("transfer")} className={menuItem}>{t("transferMenu")}</button> : null}
              {me.isAdmin && !view.isOwner ? (
                <button type="button" onClick={() => confirm(t("takeOverConfirm")) && void act(takeOverMeeting(view.id), fail).then((r) => r !== undefined && onChanged())} className={menuItem}>
                  {t("takeOver")}
                </button>
              ) : null}
              {view.level === "full" ? <div role="separator" className="mx-2 my-1 h-px bg-line-faint" /> : null}
              {planned && view.level === "full" ? <button type="button" onClick={() => setDialog("cancel")} className={menuItem}>{t("cancelMenu")}</button> : null}
              {view.level === "full" ? <button type="button" onClick={() => setDialog("trash")} className={cx(menuItem, "text-danger-ink")}>{t("moveToTrash")}</button> : null}
            </Popover>
          ) : null}
          {exports.dialog}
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
          placeholder={t("titlePlaceholder")}
          aria-label={t("titleLabel")}
          className={cx("min-w-0 flex-1 basis-64 bg-transparent text-title font-semibold text-ink outline-none placeholder:text-ink-4", m.status === "cancelled" && "line-through decoration-ink-3")}
        />
      </div>

      {live ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-base text-ink-2">
          <span className="num flex items-center gap-2"><IconClock size={16} className="shrink-0 text-ink-3" />{whenLive}</span>
          <ContextChip type={view.context.type} name={view.context.name} className="h-auto! gap-2! bg-transparent! px-0! text-base! font-normal! text-inherit! [&_svg]:size-4" />
          <AvatarStack people={view.attendees.slice(0, 4)} total={view.attendees.length} />
          {extra}
        </div>
      ) : (
        <div className="flex flex-col gap-2 text-base text-ink-2">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <IconClock size={18} className="shrink-0 text-ink-3" />
            <span className={cx("num font-medium text-ink", m.status === "cancelled" && "line-through")}>{whenText}</span>
            <span className="text-ink-3">· {zone}</span>
            {canEdit && planned && view.level === "full" ? (
              <IconButton label={t("reschedule")} size="sm" icon={<IconPencil size={14} />} onClick={() => setDialog("reschedule")} />
            ) : canEdit && m.status === "ready" ? (
              <Popover align="start" className="w-auto p-3" trigger={<IconButton label={t("editDate")} size="sm" icon={<IconPencil size={14} />} />}>
                <HeldAt iso={m.heldAt} timeZone={view.timeZone} onSave={(iso) => void act(updateMeetingDetails(view.id, { heldAt: iso }), fail).then((r) => r !== undefined && onChanged())} />
              </Popover>
            ) : null}
            {view.attendees.length ? (
              <button type="button" onClick={onGuests} aria-label={t("guests")} className="ml-auto rounded-sm min-[1100px]:hidden focus-visible:outline-2 focus-visible:outline-(--accent-mark)">
                <AvatarStack people={view.attendees.slice(0, 4)} total={view.attendees.length} />
              </button>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {/* 7.9: an unknown caller: the number stands where the client would, until the call is linked. */}
            {m.mode === "phone_call" && m.phoneNumber && view.context.type !== "client" && view.context.type !== "page" ? (
              <span className="num flex items-center gap-2 font-medium text-ink">
                <IconPhone size={18} className="shrink-0 text-ink-3" />
                <span aria-label={t("callerNumber", { number: m.phoneNumber })}>{m.phoneNumber}</span>
              </span>
            ) : null}
            {view.isOwner ? (
              <button type="button" onClick={() => setDialog("move")} title={t("moveTitle")} aria-label={t("whereLives", { name: view.context.name ?? view.context.type })} className="-mx-1 flex min-w-0 items-center gap-1 rounded-sm px-1 py-0.5 hover:bg-hover">
                <ContextChip type={view.context.type} name={view.context.name} className="h-auto! max-w-72! gap-2! bg-transparent! px-0! text-base! font-normal! text-inherit! [&_svg]:size-[18px]" />
                <IconChevronDown size={14} className="shrink-0 text-ink-3" />
              </button>
            ) : (
              <ContextChip type={view.context.type} name={view.context.name} className="h-auto! max-w-72! gap-2! bg-transparent! px-0! text-base! font-normal! text-inherit! [&_svg]:size-[18px]" />
            )}
          </div>
          {m.location ? (
            <div className="flex items-center gap-2">
              <IconPin size={18} className="shrink-0 text-ink-3" />
              <span className="min-w-0 truncate">{m.location}</span>
            </div>
          ) : null}
        </div>
      )}

      {!live && (joinable || startable || view.attendees.some((a) => a.userId === me.id)) ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-1 empty:hidden">
          {joinable ? (
            <Button asChild size="lg" variant="primary">
              <a href={m.joinUrl!} target="_blank" rel="noopener noreferrer" aria-label={t("joinNamed", { name: m.platform === "other" ? t("otherLink") : (PLATFORM_LABEL[m.platform as PlatformId] ?? t("call")) })}>
                {m.platform !== "none" ? <ServiceLogo id={SERVICE_FOR[m.platform]} size={20} decorative /> : <IconVideo size={16} />} {t("join")}
              </a>
            </Button>
          ) : null}
          {startable ? (
            <Button size="lg" variant={joinable ? "secondary" : "primary"} icon={<IconMeetings size={16} />} onClick={() => setDialog("begin")}>
              {t("startRecording")}
            </Button>
          ) : null}
          <RsvpBar view={view} me={me} fail={fail} onChanged={onChanged} />
        </div>
      ) : null}

      <TransferOwner view={view} open={dialog === "transfer"} onOpenChange={(o) => setDialog(o ? "transfer" : null)} fail={fail} onDone={() => (onChanged(), router.refresh())} />
      <MoveDialog view={view} teamspaces={teamspaces} open={dialog === "move"} onOpenChange={(o) => setDialog(o ? "move" : null)} fail={fail} onDone={onChanged} />
      <RescheduleDialog view={view} open={dialog === "reschedule"} onOpenChange={(o) => setDialog(o ? "reschedule" : null)} fail={fail} onDone={onChanged} />
      <HistoryPanel pageId={view.id} open={dialog === "history"} onOpenChange={(o) => setDialog(o ? "history" : null)} locked={false} />
      <Dialog open={dialog === "ask"} onOpenChange={(o) => setDialog(o ? "ask" : null)} title={t("askTitle")}><AskBox meetingId={view.id} /></Dialog>
      <BeginDialog view={view} consentText={consentText} open={dialog === "begin"} onOpenChange={(o) => setDialog(o ? "begin" : null)} />
      <Dialog
        open={dialog === "cancel"}
        onOpenChange={(o) => setDialog(o ? "cancel" : null)}
        title={t("cancelTitle")}
        description={t("cancelBody")}
        footer={
          <>
            <Button variant="ghost" onClick={() => setDialog(null)}>{t("keepIt")}</Button>
            <Button variant="danger" onClick={cancel}>{t("cancelMeeting")}</Button>
          </>
        }
      />
      <Dialog
        open={dialog === "trash"}
        onOpenChange={(o) => setDialog(o ? "trash" : null)}
        title={t("trashTitle")}
        description={t("trashBody")}
        footer={
          <>
            <Button variant="ghost" onClick={() => setDialog(null)}>{t("cancel")}</Button>
            <Button variant="danger" onClick={() => void act(deleteMeeting(view.id), fail).then((r) => r !== undefined && router.push("/meetings"))}>{t("moveToTrash")}</Button>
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
  const t = useTranslations("meetings.page");
  const rec = view.recordings[0];
  const ts = view.transcript?.status;
  const steps: { label: string; state: StepState; retry?: () => void }[] = [
    ...(rec ? [{ label: t("step.audio"), state: (rec.status === "ready" ? "ready" : rec.status === "failed" ? "failed" : "running") as StepState }] : []),
    ...(ts ? [{ label: t("step.transcript", { progress: ts !== "ready" && view.transcript?.progress ? ` (${view.transcript.progress})` : "" }), state: (ts === "ready" ? "ready" : ts === "failed" ? "failed" : "running") as StepState }] : []),
    ...(view.notepad && view.aiConfigured ? [{ label: t("step.notes"), state: view.notepad.enhanceStatus as StepState, retry: () => void act(enhanceNotes(view.id), fail).then(onChanged) }] : []),
    ...(view.scope.summary && view.aiConfigured ? [{ label: t("step.summary", { progress: view.meeting.summaryProgress ? ` (${view.meeting.summaryProgress})` : "" }), state: view.meeting.summaryStatus as StepState, retry: () => void act(requestSummary(view.id, "retry"), fail).then(onChanged) }] : []),
  ].filter((s) => s.state !== "none");
  return (
    <ol className="flex flex-wrap gap-x-6 gap-y-2 text-ink-2" aria-label={t("processing")}>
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
          {s.state === "failed" && s.retry ? <Button size="sm" variant="ghost" onClick={s.retry}>{t("tryAgain")}</Button> : null}
        </li>
      ))}
    </ol>
  );
}

function Finished({ view, header, people, me, initial, notify, fail }: { view: View; header: HeaderRender; people: Person[]; me: Me; initial: { seg: string | null; q: string; tab: string | null }; notify: (m: string) => void; fail: (m: string) => void }) {
  const t = useTranslations("meetings.page");
  const router = useRouter();
  const refresh = () => router.refresh();
  const canEdit = view.level === "edit" || view.level === "full";
  const planned = view.meeting.status === "scheduled" || view.meeting.status === "cancelled";
  const notRecorded = view.meeting.status === "not_recorded";
  const tabs = useMemo(() => {
    const list: { id: Tab }[] = [];
    if (view.notepad || view.ownerNotes || (!planned && !notRecorded && view.scope.summary)) list.push({ id: "notes" });
    if (view.scope.transcript && view.transcript && !notRecorded) list.push({ id: "transcript" });
    if (view.scope.action_items) list.push({ id: "actions" });
    list.push({ id: "details" });
    return list;
  }, [view, planned, notRecorded]);
  const wanted = initial.seg ? "transcript" : initial.tab ? (TAB_ALIAS[initial.tab] ?? (initial.tab as Tab)) : null;
  const [tabPick, setTabPick] = useState<Tab | null>(wanted);
  const tab: Tab = tabs.find((x) => x.id === tabPick)?.id ?? (planned ? "details" : tabs[0].id);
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
  const wide = useWide(); // the Link, Guests and Notetaker cards: a side column when wide, inside Details otherwise (never both)

  const tx = view.transcript;
  useEffect(() => {
    if (!tx) return;
    void getTranscript(view.id, { hidden }).then((r) => {
      if (!r.ok) return;
      setSegments(r.data.segments as Segment[]);
      setGaps(r.data.gaps as Gap[]);
      setPauses(r.data.pauses as Pause[]);
      setCanEditT(Boolean(r.data.canEdit) && r.data.transcript?.status === "ready");
    });
  }, [view.id, tx?.status, tx?.segmentCount, tx?.editedSegmentCount, hidden, view.attendees, reload]); // eslint-disable-line react-hooks/exhaustive-deps

  const pending = m.status === "processing" || [m.summaryStatus, view.notepad?.enhanceStatus].some((s) => s === "queued" || s === "running") || view.recordings.some((r) => r.status === "finalizing");
  // While something is being worked on, ask only whether anything moved; the page is rendered again when it has.
  useEffect(() => {
    if (!pending) return;
    let asking = false;
    const i = setInterval(() => {
      if (asking) return;
      asking = true;
      fetch(`/api/meetings/${view.id}/state`, { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((r: { state: string } | null) => {
          if (r?.state !== view.state) router.refresh(); // gone or closed to me: the page says so
        })
        .catch(() => {})
        .finally(() => (asking = false));
    }, 3000);
    return () => clearInterval(i);
  }, [pending, view.id, view.state, router]);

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
  const failedRecording = view.recordings.find((r) => r.status === "failed");
  const due = view.recordings.find((r) => r.deleteStatus === "due" && r.audio.length && (view.isOwner || me.isAdmin));

  const side = (
    <>
      {m.status !== "cancelled" ? <JoinLink view={view} isAdmin={me.isAdmin} onChanged={refresh} fail={fail} /> : null}
      <AttendeeSection view={view} meId={me.id} onChanged={refresh} fail={fail} />
      {m.status !== "cancelled" ? <Notetaker view={view} onChanged={refresh} fail={fail} /> : null}
    </>
  );

  return (
    <div className={cx("mx-auto grid w-full gap-x-10 gap-y-6 pb-28", wide ? "max-w-[1080px] grid-cols-[minmax(0,720px)_320px]" : "max-w-[860px]")}>
      <div className="flex min-w-0 flex-col gap-6">
        <div className="flex flex-col gap-3">
          {header({ onGuests: () => pickTab("details") })}
          {m.status === "failed" || (failedRecording && m.failureReason) ? (
            <p role="alert" className="flex items-center gap-2 rounded-md bg-danger-soft px-3 py-2 text-sm text-danger-ink">
              <IconWarning size={16} /> {m.failureReason ?? t("notProcessed")}
              {failedRecording && view.level === "full" ? <Button size="sm" variant="ghost" className="ml-auto" onClick={() => void act(completeUpload(failedRecording.id), fail).then((r) => r !== undefined && refresh())}>{t("tryAgain")}</Button> : null}
            </p>
          ) : null}
          {showSteps ? <Steps view={view} fail={fail} onChanged={refresh} /> : null}
          {due ? <Retention view={view} rec={due} canManage onChanged={refresh} fail={fail} /> : null}
        </div>
        <TabBar tabs={tabs} value={tab} onChange={pickTab} />
        <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} tabIndex={-1} className="min-w-0 outline-none">
          {tab === "notes" ? (
            <div className="flex flex-col gap-8">
              {!planned && !notRecorded && view.scope.summary ? <Summary view={view} userName={me.name} font={me.notesFont} onChanged={refresh} fail={fail} /> : null}
              {view.notepad || view.ownerNotes ? (
                <div {...notesProps(me.notesFont)}>
                  <NotesTab view={view} onJump={jumpTo} onChanged={refresh} fail={fail} />
                </div>
              ) : null}
            </div>
          ) : null}
          {tab === "actions" ? <ActionItems view={view} isAdmin={me.isAdmin} people={people} startOf={startOf} onJump={jumpTo} notify={notify} fail={fail} /> : null}
          {tab === "transcript" ? <div className="flex h-[70dvh] min-h-[420px] flex-col">{transcriptPanel}</div> : null}
          {tab === "details" ? (
            <div className="flex flex-col gap-6">
              {m.agenda || m.location || (canEdit && planned) ? <Agenda view={view} canEdit={canEdit} onChanged={refresh} fail={fail} /> : null}
              {m.status === "scheduled" && !me.guest ? <SinceLastTime view={view} /> : null}
              {detailsPanel}
              {wide ? null : <div className="flex flex-col gap-4">{side}</div>}
            </div>
          ) : null}
        </div>
      </div>
      {wide ? <aside aria-label={t("sideLabel")} className="flex min-w-0 flex-col gap-4 self-start">{side}</aside> : null}
    </div>
  );
}

function TabBar({ tabs, value, onChange }: { tabs: { id: Tab }[]; value: Tab; onChange: (id: Tab) => void }) {
  const t = useTranslations("meetings.page");
  const onKey = (e: React.KeyboardEvent) => {
    const i = tabs.findIndex((x) => x.id === value);
    const next = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : null;
    if (next === null) return;
    e.preventDefault();
    const to = tabs[(next + tabs.length) % tabs.length];
    onChange(to.id);
    document.getElementById(`tab-${to.id}`)?.focus();
  };
  return (
    <div role="tablist" aria-label={t("sections")} onKeyDown={onKey} className="-mx-4 flex gap-1 overflow-x-auto border-b border-line px-4 sm:mx-0 sm:px-0">
      {tabs.map((x) => (
        <button
          key={x.id}
          id={`tab-${x.id}`}
          role="tab"
          type="button"
          aria-selected={value === x.id}
          aria-controls={`panel-${x.id}`}
          tabIndex={value === x.id ? 0 : -1}
          onClick={() => onChange(x.id)}
          className={cx("relative h-10 shrink-0 px-3 text-sm font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-(--accent-mark)", value === x.id ? "text-ink after:absolute after:inset-x-2 after:bottom-[-1px] after:h-0.5 after:bg-accent" : "text-ink-3 hover:text-ink")}
        >
          {t(`tab.${x.id}`)}
        </button>
      ))}
    </div>
  );
}

/** Dial-in number and the schedule options set when the meeting was planned. */
function Extras({ m }: { m: View["meeting"] }) {
  const t = useTranslations("meetings.page");
  const o = m.options;
  const bits = [o.waitingRoom ? t("waitingRoom") : null, o.autoTranscribe ? t("autoTranscribes") : null, o.reminderMinutes ? t("reminder", { when: o.reminderMinutes >= 1440 ? t("oneDay") : t("minutes", { min: o.reminderMinutes }) }) : null, o.seriesId ? t("repeating") : null].filter(Boolean);
  return (
    <>
      {m.dialIn ? <p className="text-base text-ink">{t("dialIn", { number: m.dialIn })}</p> : null}
      {bits.length ? <p className="text-sm text-ink-3">{bits.join(" · ")}</p> : null}
    </>
  );
}

function Agenda({ view, canEdit, onChanged, fail }: { view: View; canEdit: boolean; onChanged: () => void; fail: (m: string) => void }) {
  const t = useTranslations("meetings.page");
  const m = view.meeting;
  const [agenda, setAgenda] = useState(m.agenda ?? "");
  const [place, setPlace] = useState(m.location ?? "");
  const save = (patch: Record<string, unknown>) => void act(updateMeetingDetails(view.id, patch), fail).then((r) => r !== undefined && onChanged());
  const editable = canEdit && (m.status === "scheduled" || m.status === "cancelled" || m.status === "ready" || m.status === "not_recorded");
  if (!editable)
    return (
      <div className="flex flex-col gap-4">
        {m.location ? <p className="text-base text-ink">{t("place", { place: m.location })}</p> : null}
        <Extras m={m} />
        {m.agenda ? <p className="text-base whitespace-pre-line text-ink">{m.agenda}</p> : <p className="text-base text-ink-3">{t("noAgenda")}</p>}
      </div>
    );
  return (
    <div className="flex flex-col gap-4">
      <Extras m={m} />
      <label className="flex flex-col gap-1.5 text-sm font-medium text-ink-2">
        {t("agenda")}
        <Textarea value={agenda} rows={4} maxLength={5000} placeholder={t("agendaPlaceholder")} onChange={(e) => setAgenda(e.target.value)} onBlur={() => agenda !== (m.agenda ?? "") && save({ agenda: agenda.trim() || null })} className="field-sizing-content max-h-[60dvh] font-normal" />
      </label>
      <label className="flex flex-col gap-1.5 text-sm font-medium text-ink-2">
        {t("placeLabel")}
        <Input value={place} maxLength={300} placeholder={t("placePlaceholder")} onChange={(e) => setPlace(e.target.value)} onBlur={() => place !== (m.location ?? "") && save({ location: place.trim() || null })} className="font-normal" />
      </label>
    </div>
  );
}

function NotesTab({ view, onJump, onChanged, fail }: { view: View; onJump: (segId: string) => void; onChanged: () => void; fail: (m: string) => void }) {
  const t = useTranslations("meetings.page");
  const n = view.notepad;
  const [mode, setMode] = useState<"enhanced" | "original">(n?.enhancedContent && n.viewMode === "enhanced" ? "enhanced" : "original");
  const [version, setVersion] = useState(n?.version ?? 0);
  const [confirmAgain, setConfirmAgain] = useState(false);
  if (!n) return view.ownerNotes ? <ReadOnlyNotes content={view.ownerNotes as NoteBlock[]} /> : <p className="text-sm text-ink-3">{t("noNotesShared")}</p>;
  const pick = (v: "enhanced" | "original") => {
    setMode(v);
    void act(setNotesView(view.id, v), fail);
  };
  const enhance = async () => {
    setConfirmAgain(false);
    if ((await act(enhanceNotes(view.id), fail)) !== undefined) onChanged();
  };
  const busy = n.enhanceStatus === "queued" || n.enhanceStatus === "running";
  const notesOnly = view.meeting.status === "not_recorded";
  const hasText = JSON.stringify(n.content ?? []).includes('"text":"');
  const stale = Boolean(n.enhancedContent) && n.enhancedFromVersion !== null && version > n.enhancedFromVersion;
  return (
    <section aria-label={t("notes")} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        {n.enhancedContent ? (
          <Segmented label={t("notesView")} value={mode} onChange={pick} options={[{ value: "enhanced", label: t("enhanced") }, { value: "original", label: t("original") }]} />
        ) : (
          <h2 className="text-lg font-semibold text-ink">{t("myNotes")}</h2>
        )}
        <span className="ml-auto flex items-center gap-2 text-sm text-ink-3">
          {busy ? <><span className="size-2 animate-pulse rounded-full bg-accent" />{t("writingEnhanced")}</> : null}
          {!busy && view.aiConfigured && view.meeting.status !== "processing" && (n.enhanceStatus === "failed" || n.enhanceStatus === "none") ? <Button size="sm" variant="secondary" onClick={() => void enhance()}>{t("enhance")}</Button> : null}
          {!busy && notesOnly && view.aiConfigured && view.scope.summary && hasText && view.meeting.summaryStatus !== "queued" && view.meeting.summaryStatus !== "running" ? <Button size="sm" variant="secondary" onClick={() => void act(requestSummary(view.id, "regenerate"), fail).then((r) => r !== undefined && onChanged())}>{t("summarize")}</Button> : null}
          {!busy && stale && view.aiConfigured ? <Button size="sm" variant="ghost" onClick={() => setConfirmAgain(true)}>{t("enhanceAgain")}</Button> : null}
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
        title={t("enhanceAgainTitle")}
        description={t("enhanceAgainBody")}
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmAgain(false)}>{t("cancel")}</Button>
            <Button variant="primary" onClick={() => void enhance()}>{t("enhanceAgain")}</Button>
          </>
        }
      />
    </section>
  );
}
