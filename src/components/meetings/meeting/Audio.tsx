"use client";
/*
 * 7.3 audio (MT-14): the player for a recording's channels (Us / Them on calls), playback speed, seek from transcript
 * times and summary chips; and the retention line for the owner or an Admin: kept until a date, Keep longer
 * (30, 90 or 180 days), Delete audio (confirm, can't be undone). A due recording shows the banner instead.
 */
import { forwardRef, useImperativeHandle, useRef, useState } from "react";
import { deleteAudioNow, extendAudioRetention } from "@/server/meeting-actions";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Popover } from "@/components/ui/Popover";
import { cx } from "@/components/ui/cx";
import { act, fmtDate, type View } from "./shared";

export type AudioHandle = { seek(ms: number): void };
type Rec = View["recordings"][number];

const CHANNEL: Record<string, string> = { mic: "Us", tab: "Them", upload: "Recording" };

export const AudioPlayer = forwardRef<AudioHandle, { rec: Rec; mode: string; onTime: (ms: number | null) => void }>(function AudioPlayer({ rec, mode, onTime }, ref) {
  const el = useRef<HTMLAudioElement>(null);
  const [channel, setChannel] = useState(rec.audio.includes("tab") && mode === "online" ? "tab" : rec.audio[0]);
  const [rate, setRate] = useState(1);
  useImperativeHandle(ref, () => ({
    seek(ms) {
      const a = el.current;
      if (!a) return;
      a.currentTime = ms / 1000;
      void a.play().catch(() => undefined);
    },
  }));
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border border-line bg-surface-raised px-2 py-1.5 shadow-sm">
      <audio
        ref={el}
        key={channel}
        controls
        preload="metadata"
        src={`/api/meetings/recordings/${rec.id}/audio/${channel}`}
        onTimeUpdate={(e) => onTime(e.currentTarget.paused ? null : Math.round(e.currentTarget.currentTime * 1000))}
        onPause={() => onTime(null)}
        onLoadedMetadata={(e) => (e.currentTarget.playbackRate = rate)}
        className="h-9 min-w-0 flex-1"
      />
      {rec.audio.length > 1 ? (
        <span role="radiogroup" aria-label="Channel" className="flex rounded-sm bg-surface-sunken p-0.5">
          {rec.audio.map((c) => (
            <button key={c} type="button" role="radio" aria-checked={channel === c} onClick={() => setChannel(c)} className={cx("h-7 rounded-xs px-2 text-xs font-medium", channel === c ? "bg-surface-raised text-ink shadow-sm" : "text-ink-3 hover:text-ink")}>
              {CHANNEL[c] ?? c}
            </button>
          ))}
        </span>
      ) : null}
      <select
        aria-label="Playback speed"
        value={rate}
        onChange={(e) => {
          const r = Number(e.target.value);
          setRate(r);
          if (el.current) el.current.playbackRate = r;
        }}
        className="h-7 rounded-sm border border-line-input bg-field px-1 text-xs text-ink-2 num"
      >
        {[0.75, 1, 1.25, 1.5, 1.75, 2].map((r) => <option key={r} value={r}>{r}×</option>)}
      </select>
    </div>
  );
});

export function Retention({ view, rec, canManage, onChanged, fail }: { view: View; rec: Rec; canManage: boolean; onChanged: () => void; fail: (m: string) => void }) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  if (rec.audioDeletedAt) return <p className="text-xs text-ink-3">Audio deleted on {fmtDate(rec.audioDeletedAt, view.timeZone)}. The transcript, notes and summary are kept.</p>;
  if (!canManage || !rec.deleteAfter || !rec.audio.length) return null; // nothing on disk to keep or delete
  const due = rec.deleteStatus === "due";
  const extend = async (days: number) => {
    if ((await act(extendAudioRetention(rec.id, days), fail)) !== undefined) onChanged();
  };
  const remove = async () => {
    setBusy(true);
    const ok = await act(deleteAudioNow(rec.id), fail);
    setBusy(false);
    setConfirm(false);
    if (ok !== undefined) onChanged();
  };
  const keep = (
    <Popover align="end" className="w-44 p-1" trigger={<Button size="sm" variant={due ? "secondary" : "ghost"}>Keep longer</Button>}>
      {[30, 90, 180].map((d) => (
        <button key={d} type="button" onClick={() => void extend(d)} className="flex min-h-8 w-full items-center rounded-sm px-2 text-left text-sm hover:bg-hover pointer-coarse:min-h-11">
          Keep {d} more days
        </button>
      ))}
    </Popover>
  );
  return (
    <>
      <div role={due ? "alert" : undefined} className={cx("flex flex-wrap items-center gap-2 text-sm", due ? "rounded-sm bg-warning-soft px-3 py-2 text-warning-ink" : "text-ink-3")}>
        <span className="mr-auto min-w-0">{due ? "Audio is due for deletion. Nothing is deleted until you confirm." : `Audio kept until ${fmtDate(rec.deleteAfter, "UTC")}.`}</span>
        {keep}
        <Button size="sm" variant={due ? "danger" : "ghost"} onClick={() => setConfirm(true)}>{due ? "Delete audio" : "Delete audio now"}</Button>
      </div>
      <Dialog
        open={confirm}
        onOpenChange={(o) => !busy && setConfirm(o)}
        title="Delete the audio?"
        description={`The audio of ${view.title || "this meeting"} is deleted for everyone. This can't be undone. The transcript, notes and summary stay.`}
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirm(false)} disabled={busy}>Cancel</Button>
            <Button variant="danger" onClick={() => void remove()} disabled={busy}>{busy ? "Deleting…" : "Delete audio"}</Button>
          </>
        }
      />
    </>
  );
}
