"use client";
/*
 * 7.3 audio (MT-14): the player for a recording's channels (Us / Them on calls), playback speed, seek from transcript
 * times and summary chips; and, for the owner or an Admin, "Delete audio now" while audio still exists (confirm, can't
 * be undone). Audio is normally deleted as soon as the transcript is ready, so this shows only for a kept recording.
 * A recording past its old due date shows the banner instead. There is no "keep longer" (HANDOFF rule 15).
 */
import { forwardRef, useImperativeHandle, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { deleteAudioNow } from "@/server/meeting-actions";
import { Segmented } from "@/components/ui/Segmented";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { cx } from "@/components/ui/cx";
import { useUserLocale } from "@/i18n/user-locale";
import { act, fmtDate, type View } from "./shared";

export type AudioHandle = { seek(ms: number): void };
type Rec = View["recordings"][number];

const CHANNELS = ["mic", "tab", "upload"];

export const AudioPlayer = forwardRef<AudioHandle, { rec: Rec; mode: string; onTime: (ms: number | null) => void }>(function AudioPlayer({ rec, mode, onTime }, ref) {
  const t = useTranslations("meetings.audio");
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
        <Segmented label={t("channelLabel")} size="sm" value={channel} onChange={setChannel} options={rec.audio.map((c) => ({ value: c, label: CHANNELS.includes(c) ? t(`channel.${c}`) : c }))} />
      ) : null}
      <select
        aria-label={t("speed")}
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
  const t = useTranslations("meetings.audio");
  const loc = useUserLocale();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  if (rec.audioDeletedAt) return <p className="text-xs text-ink-3">{t("deletedOn", { date: fmtDate(rec.audioDeletedAt, view.timeZone, undefined, loc) })}</p>;
  if (!canManage || !rec.audio.length) return null; // nothing on disk to delete
  const due = rec.deleteStatus === "due";
  const remove = async () => {
    setBusy(true);
    const ok = await act(deleteAudioNow(rec.id), fail);
    setBusy(false);
    setConfirm(false);
    if (ok !== undefined) onChanged();
  };
  return (
    <section aria-label={t("title")} className="flex flex-col gap-2">
      {due ? null : <h3 className="text-md font-semibold text-ink">{t("title")}</h3>}
      <div role={due ? "alert" : undefined} className={cx("flex flex-wrap items-center gap-2 text-sm", due ? "rounded-sm bg-warning-soft px-3 py-2 text-warning-ink" : "text-ink-3")}>
        <span className="mr-auto min-w-0">{due ? t("due") : t("stored")}</span>
        <Button size="sm" variant={due ? "danger" : "ghost"} onClick={() => setConfirm(true)}>{due ? t("delete") : t("deleteNow")}</Button>
      </div>
      <Dialog
        open={confirm}
        onOpenChange={(o) => !busy && setConfirm(o)}
        title={t("confirmTitle")}
        description={t("confirmBody", { title: view.title || t("thisMeeting") })}
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirm(false)} disabled={busy}>{t("cancel")}</Button>
            <Button variant="danger" onClick={() => void remove()} disabled={busy}>{busy ? t("deleting") : t("delete")}</Button>
          </>
        }
      />
    </section>
  );
}
