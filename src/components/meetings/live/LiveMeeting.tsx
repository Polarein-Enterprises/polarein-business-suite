"use client";
/*
 * 7.3 live meeting (MT-2, MT-6, MT-7, MT-16, MT-17): the recording bar (timer, level meters, connection, Pause/Resume,
 * Stop) over two panes side by side, the live transcript on the left and the person's notepad on the right; narrow screens show one pane at a time.
 * - The owner who came from the Start dialog takes the capture handle and records (LiveRecorder). After a reload
 *   there's no handle: "Resume recording on this device" asks for the microphone again.
 * - Everyone else (and the owner before resuming) watches the transcript through the gateway's watch role.
 * - After a socket comes back, lines since the last one are fetched with getTranscript, so none is missing.
 */
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState, type ComponentType, type RefAttributes } from "react";
import { getTranscript, pauseMeeting, recoverInterruptedMeeting, resumeMeeting, stopMeeting, updateMeetingDetails } from "@/server/meeting-actions";
import { clock, recordedMs } from "@/lib/meetings/transcript";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { cx } from "@/components/ui/cx";
import { EditorSkeleton, SkeletonGroup } from "@/components/ui/Skeleton";
import { Transcript, type LivePartial } from "../meeting/Transcript";
import { Notetaker } from "../meeting/Notetaker";
import { useWide } from "../meeting/Panel";
import { RecoverRecording } from "./RecoverRecording";
import { ControlBar, RecordingBadge, type Mics } from "./RecordingPill";
import type { HeaderRender } from "../meeting/MeetingPage";
import { needsStopConfirm } from "@/lib/meetings/capture-rules";
import type { NotesHandle } from "../meeting/Notes";
import { act, LANGUAGES, speakerNamer, type Gap, type Pause, type Segment, type View } from "../meeting/shared";
import { useCaptureText } from "./captureText";
import { acquireCallAudio, acquireCapture, takePendingCapture, type CaptureMode } from "./capture";
import { ServiceLogo, SERVICE_FOR } from "@/components/ui/ServiceLogo";
import type { PlatformId } from "@/lib/integrations";
import { connectGateway, LiveRecorder, type Channel, type GatewayMessage, type SocketState } from "./recorder";
import { useErrorText } from "@/components/ui/useErrorText";

type MyNotesProps = { meetingId: string; version: number; content: Record<string, unknown>[]; sections: string[]; live?: boolean; fail: (m: string) => void };
const MyNotes = dynamic(() => import("../meeting/Notes").then((m) => m.MyNotes), { ssr: false, loading: () => <SkeletonGroup><EditorSkeleton /></SkeletonGroup> }) as ComponentType<MyNotesProps & RefAttributes<NotesHandle>>;

export function LiveMeeting({ view, header, fail }: { view: View; header: HeaderRender; fail: (m: string) => void }) {
  const errText = useErrorText();
  const t = useTranslations("meetings.live");
  const tl = useTranslations("meetings.language");
  const captureText = useCaptureText();
  const router = useRouter();
  const rec = view.recordings.find((r) => r.kind !== "upload") ?? null;
  const owner = view.isOwner;
  const [status, setStatus] = useState(view.meeting.status as "recording" | "paused");
  const [segments, setSegments] = useState<Segment[]>([]);
  const [gaps, setGaps] = useState<Gap[]>([]);
  const [pauses, setPauses] = useState<Pause[]>(rec?.pauses ?? []);
  const [partials, setPartials] = useState<Record<string, LivePartial>>({});
  const [sock, setSock] = useState<{ state: SocketState; message?: string }>({ state: "connecting" });
  const [speech, setSpeech] = useState<string | null>(null);
  const [levels, setLevels] = useState<Partial<Record<Channel, number>>>({});
  const [backlog, setBacklog] = useState(0);
  const [lost, setLost] = useState<Channel | null>(null);
  const [capturing, setCapturing] = useState(false);
  const [resumeError, setResumeError] = useState<string | null>(null);
  const [callOn, setCallOn] = useState(false); // the call's audio is being recorded
  const [callMsg, setCallMsg] = useState<string | null>(null);
  const [confirmStop, setConfirmStop] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [wakeHeld, setWakeHeld] = useState(true);
  const [micList, setMicList] = useState<Mics["devices"]>([]);
  const [micId, setMicId] = useState("");
  const wide = useWide();
  const [pane, setPane] = useState<"notes" | "transcript">("notes"); // narrow screens show one pane at a time
  const [noSpace, setNoSpace] = useState(false);
  const [now, setNow] = useState(0); // set after mount, so the server and the browser render the same timer
  const recorder = useRef<LiveRecorder | null>(null);
  const notes = useRef<NotesHandle>(null);
  const lastMs = useRef(-1);
  const nameOf = speakerNamer(view);
  const bot = view.meeting.notetaker.captures; // the notetaker is recording: no browser is capturing, the lines arrive from the server
  const liveText = view.liveTranscript || bot; // off: recorded now, transcribed after Stop (MEETINGS_LIVE_TRANSCRIPT)
  const canWatch = view.scope.transcript && liveText;

  const startedAt = view.meeting.startedAt ? new Date(view.meeting.startedAt) : new Date();
  const elapsed = recordedMs(startedAt, new Date(now), pauses);

  const onMessage = useCallback((m: GatewayMessage) => {
    if (m.type === "partial") setPartials((p) => ({ ...p, [m.channel]: { channel: m.channel, text: m.text, startMs: m.startMs } }));
    else if (m.type === "final") {
      setPartials((p) => ({ ...p, [m.channel]: { channel: m.channel, text: "", startMs: 0 } }));
      setSegments((cur) => {
        const ids = new Set(cur.map((s) => s.id));
        const add = m.segments.filter((s) => !ids.has(s.id) && !s.isSuppressed);
        for (const s of add) lastMs.current = Math.max(lastMs.current, s.startMs);
        return add.length ? [...cur, ...add].sort((a, b) => a.startMs - b.startMs) : cur;
      });
    } else if (m.type === "speaker") router.refresh(); // a voice matched an invited person: their name replaces "Speaker N"
    else if (m.type === "status") {
      if (m.state === "stopped") router.refresh();
      else if (m.state === "paused") setStatus("paused");
      else setSpeech(m.state === "live" ? null : (m.message ?? null));
    }
  }, [router]);

  const catchUp = useCallback(async () => {
    const r = await getTranscript(view.id, lastMs.current >= 0 ? { afterMs: lastMs.current - 1 } : {}).catch(() => null);
    if (!r?.ok) return;
    setGaps(r.data.gaps as Gap[]);
    setSegments((cur) => {
      const byId = new Map(cur.map((s) => [s.id, s]));
      for (const s of r.data.segments as Segment[]) byId.set(s.id, s);
      const all = [...byId.values()].sort((a, b) => a.startMs - b.startMs);
      lastMs.current = all.at(-1)?.startMs ?? -1;
      return all;
    });
  }, [view.id]);

  const onSocket = useCallback((state: SocketState, message?: string) => {
    setSock({ state, message });
    if (state === "live") void catchUp();
  }, [catchUp]);

  const startCapture = useCallback(async (handle: Awaited<ReturnType<typeof acquireCapture>>) => {
    if (!rec || recorder.current) return handle.stop();
    const r = new LiveRecorder(view.id, rec.id, handle, { startedAt, pauses: rec.pauses }, {
      onLevel: (ch, l) => setLevels((x) => (Math.abs((x[ch] ?? 0) - l) < 0.02 ? x : { ...x, [ch]: l })),
      onMessage,
      onSocket,
      onBacklog: setBacklog,
      onNoSpace: () => setNoSpace(true),
      onTrackEnded: setLost,
      onWake: setWakeHeld,
    }, view.liveTranscript);
    recorder.current = r;
    setCapturing(true);
    try {
      await r.start(view.meeting.status === "paused");
    } catch (e) {
      console.error("[meetings] recorder start failed", e);
      fail(t("noStart"));
    }
  }, [rec, view.id, view.meeting.status, onMessage, onSocket, fail]); // eslint-disable-line react-hooks/exhaustive-deps

  // Owner with a handle from the Start dialog records at once; everyone else watches. React's development double
  // mount runs this effect twice: the handle is kept in a ref and the recorder is only disposed when the view is
  // really gone (a deferred check), or the first cleanup would stop the microphone the recorder just started.
  const taken = useRef<ReturnType<typeof takePendingCapture> | undefined>(undefined);
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    if (taken.current === undefined) taken.current = owner ? takePendingCapture(view.id) : null;
    const gone = () => void setTimeout(() => !alive.current && recorder.current?.dispose(), 0);
    if (taken.current) {
      if (!recorder.current) void startCapture(taken.current);
      return () => { alive.current = false; gone(); };
    }
    if (!canWatch) return;
    const w = connectGateway(view.id, "watch", { onMessage, onState: onSocket });
    const poll = setInterval(() => router.refresh(), 20_000); // pause/resume by the owner
    return () => { alive.current = false; w.close(); clearInterval(poll); gone(); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setNow(Date.now());
    if (status !== "recording") return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [status]);

  useEffect(() => {
    if (!bot || !canWatch) return;
    const i = setInterval(() => void catchUp(), 4000);
    return () => clearInterval(i);
  }, [bot, canWatch, catchUp]);

  useEffect(() => setStatus(view.meeting.status as "recording" | "paused"), [view.meeting.status]);

  /** "Add call audio": the picker opens only when asked; a cancel or a share without sound leaves the meeting running on the microphone. */
  const addCallAudio = async () => {
    setCallMsg(null);
    try {
      const s = await acquireCallAudio();
      await recorder.current?.reattach("tab", s);
      setLost(null);
      setCallOn(true);
    } catch (e) {
      setCallMsg(errText(e));
    }
  };

  // Microphone choices: listed while recording, refreshed when a device is plugged in or out.
  useEffect(() => {
    if (!capturing || !navigator.mediaDevices?.enumerateDevices) return;
    const list = async () => {
      const all = (await navigator.mediaDevices.enumerateDevices().catch(() => [])).filter((d) => d.kind === "audioinput" && d.deviceId);
      setMicList(all.map((d) => ({ id: d.deviceId, label: d.label })));
      setMicId(recorder.current?.micDeviceId() ?? "");
    };
    void list();
    navigator.mediaDevices.addEventListener("devicechange", list);
    return () => navigator.mediaDevices.removeEventListener("devicechange", list);
  }, [capturing]);

  /** The new microphone is opened first and swapped in, so nothing is lost; the old one is released after. */
  const switchMic = async (id: string) => {
    if (!recorder.current || id === micId) return;
    try {
      await recorder.current.reattach("mic", (await acquireCapture("in_person", id)).mic);
      setMicId(id);
      setLost((l) => (l === "mic" ? null : l));
      try {
        localStorage.setItem("pbs.mic", id);
      } catch {
        /* not remembered */
      }
    } catch (e) {
      fail(captureText(errText(e)));
    }
  };

  const resumeHere = async () => {
    setResumeError(null);
    try {
      await startCapture(await acquireCapture("in_person" as CaptureMode));
    } catch (e) {
      setResumeError(errText(e));
    }
  };

  const togglePause = async () => {
    if (status === "recording") {
      if ((await act(pauseMeeting(view.id), fail)) === undefined) return;
      recorder.current?.pause();
      setPauses((p) => [...p, { at_ms: elapsed, wall_start: new Date().toISOString() }]);
      setStatus("paused");
    } else {
      if ((await act(resumeMeeting(view.id), fail)) === undefined) return;
      recorder.current?.resume();
      setPauses((p) => p.map((x) => (x.wall_end ? x : { ...x, wall_end: new Date().toISOString() })));
      setStatus("recording");
    }
  };

  const stop = async () => {
    setStopping(true);
    const out = await recorder.current?.stop();
    recorder.current = null;
    const ok = await act(stopMeeting(view.id, Boolean(out?.unsent)), fail);
    // Slow upload: the meeting is finalized once the last pieces are in.
    if (out?.unsent && ok !== undefined) void out.allSent.then(() => recoverInterruptedMeeting(view.id)).catch(() => undefined);
    setStopping(false);
    setConfirmStop(false);
    if (ok === undefined) return;
    if (out?.unsent) fail(t("unsent", { count: out.unsent, saved: view.liveTranscript ? t("transcriptSaved") : "" }));
    router.refresh();
  };

  // R33-2: signed out while recording. Stop at once and keep what there is: the devices are released, the pieces stay on
  // this device and upload after the next sign-in, and the server's stale check ends the meeting if nobody comes back.
  const [signedOut, setSignedOut] = useState(false);
  useEffect(() => {
    const r = recorder.current;
    if (sock.state !== "signedOut" || !r) return;
    recorder.current = null;
    setSignedOut(true);
    setCapturing(false);
    void r.stop().then((out) => out?.allSent.then(() => recoverInterruptedMeeting(view.id))).catch(() => undefined);
  }, [sock.state, view.id]);

  const shareAgain = async () => {
    if (!lost || !recorder.current) return;
    try {
      if (lost === "tab") await recorder.current.reattach("tab", await acquireCallAudio());
      else await recorder.current.reattach("mic", (await acquireCapture("in_person")).mic);
      setLost(null);
    } catch (e) {
      fail(captureText(errText(e)));
    }
  };

  // Ctrl+Shift+P pauses and resumes; Ctrl+Shift+T inserts the time into the notepad.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || !e.shiftKey) return;
      if (e.key.toLowerCase() === "p" && capturing) (e.preventDefault(), void togglePause());
      if (e.key.toLowerCase() === "t") (e.preventDefault(), notes.current?.insertTime(elapsed));
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });

  const conn = signedOut
    ? { tone: "warn", text: t("signedOutRecording") }
    : sock.state === "signedOut"
      ? { tone: "warn", text: t("signedOut") }
      : sock.state === "refused"
      ? { tone: "warn", text: sock.message && sock.message !== "The live transcript isn't available." ? sock.message : t("noLive") }
      : sock.state === "reconnecting"
        ? { tone: "warn", text: capturing ? t("lostConnection", { waiting: backlog ? t("waiting", { count: backlog }) : "" }) : t("reconnecting") }
        : speech
          ? { tone: "warn", text: speech }
          : null;
  const paused = status === "paused";
  const sections = (view.meeting.templateSnapshot.sections ?? []).map((s) => s.title);
  const addToNotes = view.notepad ? (s: Segment) => notes.current?.addQuote(`${clock(s.startMs)} ${nameOf(s.speakerLabel)}: ${s.text}`) : undefined;
  const levelList = view.meeting.mode === "online" ? [{ label: t("us"), value: levels.mic ?? 0 }, { label: t("them"), value: levels.tab ?? 0 }] : [{ label: t("microphone"), value: levels.mic ?? 0 }];
  // The notepad is the page; the transcript is the main column only for people without a notepad (share recipients).
  const transcriptMain = !view.notepad;

  const transcript = canWatch ? (
    <Transcript
      meetingId={view.id}
      segments={segments}
      gaps={gaps}
      pauses={pauses}
      partials={Object.values(partials)}
      live
      nameOf={nameOf}
      attendees={view.attendees}
      timeZone={view.timeZone}
      canName={view.level === "edit" || view.level === "full"}
      onAddToNotes={addToNotes}
      onChanged={() => router.refresh()}
      fail={fail}
      className="flex-1"
    />
  ) : null;

  const notices = (
    <div className="flex flex-col gap-2 empty:hidden">
      {bot ? <Notetaker view={view} onChanged={() => router.refresh()} fail={fail} /> : null}
      {owner && !capturing && !bot ? (
        <Notice tone="warn" action={<Button size="sm" variant="primary" onClick={() => void resumeHere()}>{t("resumeHere")}</Button>}>
          {t("elsewhere")}{resumeError ? ` ${captureText(resumeError)}` : ""}
        </Notice>
      ) : null}
      {lost ? (
        <Notice tone="warn" action={<Button size="sm" variant="secondary" onClick={() => void shareAgain()}>{lost === "tab" ? t("shareAgain") : t("reconnectMic")}</Button>}>
          {lost === "tab" ? t("sharingStopped") : t("micLost")}
        </Notice>
      ) : null}
      {noSpace ? <Notice tone="warn">{t("outOfSpace")}</Notice> : null}
      {owner && !capturing && !bot ? <RecoverRecording meetingId={view.id} recordingIds={view.recordings.filter((r) => r.kind !== "upload").map((r) => r.id)} /> : null}
      {callMsg ? <Notice tone="warn">{captureText(callMsg)}</Notice> : null}
      {conn ? <Notice tone="quiet">{conn.text}</Notice> : null}
      {capturing && (!wakeHeld || (typeof matchMedia !== "undefined" && matchMedia("(pointer: coarse)").matches)) ? <Notice tone="quiet">{t("keepOn")}</Notice> : null}
    </div>
  );

  return (
    <>
      <div className="min-w-0 pb-28">
        <div className="flex flex-col gap-4">
          {header({
            badge: <RecordingBadge paused={paused} ms={now ? elapsed : null} />,
            extra:
              owner && view.level === "full" ? (
                <select aria-label={t("language")} defaultValue={view.meeting.language} onChange={(e) => void act(updateMeetingDetails(view.id, { language: e.target.value }), fail)} className="h-8 w-40 rounded-sm border border-line-input bg-transparent px-2 text-sm text-ink-2 hover:bg-hover pointer-coarse:h-11">
                  {LANGUAGES.map((id) => <option key={id} value={id}>{tl(id)}</option>)}
                </select>
              ) : null,
          })}
          {notices}
          {transcriptMain ? (
            <div className="flex h-[calc(100dvh-16rem)] flex-col">{transcript}</div>
          ) : (
            <>
              {!wide && canWatch ? (
                <div role="tablist" aria-label={t("panes")} className="flex gap-1">
                  {(["notes", "transcript"] as const).map((p) => (
                    <Button key={p} size="sm" variant={pane === p ? "secondary" : "ghost"} className="pointer-coarse:min-h-10" role="tab" aria-selected={pane === p} aria-pressed={pane === p} onClick={() => setPane(p)}>
                      {p === "notes" ? t("notepad") : t("transcript")}
                    </Button>
                  ))}
                </div>
              ) : null}
              {/* MT-2: Transcript on the left, Notepad on the right; one at a time under 1100 px. The notepad stays mounted so typing is never lost on a tab switch. */}
              <div className={cx("grid min-w-0 gap-8", wide && canWatch ? "grid-cols-2" : "grid-cols-1")}>
                {canWatch ? (
                  <section aria-label={t("transcript")} className={cx("min-w-0 flex-col", wide || pane === "transcript" ? "flex h-[calc(100dvh-16rem)]" : "hidden")}>
                    <h2 className="pb-2 text-sm font-medium text-ink-2">{t("transcript")}</h2>
                    {transcript}
                  </section>
                ) : null}
                <section aria-label={t("notepad")} className={cx("min-w-0", !wide && canWatch && pane !== "notes" && "hidden")}>
                  {wide && canWatch ? <h2 className="pb-2 text-sm font-medium text-ink-2">{t("notepad")}</h2> : null}
                  <MyNotes ref={notes} meetingId={view.id} version={view.notepad!.version} content={view.notepad!.content} sections={sections} live fail={fail} />
                </section>
              </div>
            </>
          )}
        </div>
      </div>

      {capturing || owner ? (
        <ControlBar
          paused={paused}
          levels={capturing ? levelList : []}
          canPause={capturing}
          onPause={() => void togglePause()}
          mics={capturing && micList.length > 1 ? { devices: micList.map((d, i) => ({ ...d, label: d.label || t("micNumber", { number: i + 1 }) })), current: micId, onPick: (id) => void switchMic(id) } : undefined}
          callAudio={capturing && owner && view.meeting.mode === "online" && !callOn ? { logo: view.meeting.platform !== "none" ? <ServiceLogo id={SERVICE_FOR[view.meeting.platform as PlatformId]} size={20} decorative /> : null, help: t("callHelp"), onClick: () => void addCallAudio() } : undefined}
          onTimestamp={view.notepad ? () => notes.current?.insertTime(elapsed) : undefined}
          onStop={() => (needsStopConfirm(elapsed) ? setConfirmStop(true) : void stop())}
        />
      ) : null}

      <Dialog
        open={confirmStop}
        onOpenChange={(o) => !stopping && setConfirmStop(o)}
        title={t("stopTitle")}
        description={t("stopBody")}
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmStop(false)} disabled={stopping}>{t("keepRecording")}</Button>
            <Button variant="danger" onClick={() => void stop()} disabled={stopping}>{stopping ? t("stopping") : t("stop")}</Button>
          </>
        }
      />
    </>
  );
}

function Notice({ tone, action, children }: { tone: "warn" | "quiet"; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div role="status" className={cx("flex flex-wrap items-center gap-x-3 gap-y-2 text-sm", tone === "warn" ? "rounded-md bg-warning-soft px-3 py-2 text-warning-ink" : "text-ink-3")}>
      <span className="min-w-0 flex-1 basis-60">{children}</span>
      {action}
    </div>
  );
}
