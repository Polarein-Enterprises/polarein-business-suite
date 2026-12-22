"use client";
/*
 * 7.3 MT-16 "Recover recording": shown to the owner when this device still holds pieces of this meeting's audio that
 * never reached the server (the tab closed or crashed). Sends them oldest first through the chunks route, deletes each
 * local piece once the server confirms it, marks any missing stretch as a gap, then closes the meeting.
 */
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/Button";
import { inSendOrder, mayDeleteLocal, pieceHoles } from "@/lib/meetings/capture-rules";
import { recoverInterruptedMeeting, reportGap } from "@/server/meeting-actions";
import { sendPiece } from "./chunk-upload";
import { deletePiece, listPieces } from "./safety-store";

export function RecoverRecording({ meetingId, recordingIds }: { meetingId: string; recordingIds: string[] }) {
  const t = useTranslations("meetings.recover");
  const router = useRouter();
  const [left, setLeft] = useState(0);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const key = recordingIds.join(",");

  useEffect(() => {
    let live = true;
    void Promise.all(recordingIds.map(listPieces)).then((l) => live && setLeft(l.flat().length));
    return () => { live = false; };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  const recover = async () => {
    setBusy(true);
    setMsg(null);
    let sent = 0;
    let failed = 0;
    let late = 0;
    for (const id of recordingIds) {
      const pieces = inSendOrder(await listPieces(id));
      for (const p of pieces) {
        const v = await sendPiece(id, p);
        if (v === "retry") failed++;
        else if (mayDeleteLocal(v)) {
          await deletePiece(p); // confirmed: the local copy goes
          sent++;
        } else late++; // refused (the recording was already finished): kept here, never thrown away
      }
      for (const h of pieceHoles(pieces)) await reportGap(id, { ...h, reason: "browser_closed" }).catch(() => undefined);
    }
    const closed = failed === 0 ? await recoverInterruptedMeeting(meetingId).catch(() => null) : null;
    const rest = (await Promise.all(recordingIds.map(listPieces))).flat().length;
    setLeft(rest);
    setBusy(false);
    if (failed) setMsg({ ok: false, text: t("partly", { sent, failed }) });
    else if (closed && !closed.ok) setMsg({ ok: false, text: t("notClosed") });
    else setMsg({ ok: !late, text: t("done", { count: sent, late: late ? t("late", { count: late }) : "" }) });
    router.refresh();
  };

  if (!left && !msg) return null;
  return (
    <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md bg-warning-soft px-3 py-2 text-sm text-warning-ink">
      <span className="min-w-0 flex-1 basis-60">{msg?.text ?? t("saved")}</span>
      {left ? <Button size="sm" variant="primary" disabled={busy} onClick={() => void recover()}>{busy ? t("recovering") : t("recover")}</Button> : null}
    </div>
  );
}
