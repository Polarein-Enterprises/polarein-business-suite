"use client";
/*
 * 7.3 MT-16 "Recover recording": shown to the owner when this device still holds pieces of this meeting's audio that
 * never reached the server (the tab closed or crashed). Sends them oldest first through the chunks route, deletes each
 * local piece once the server confirms it, marks any missing stretch as a gap, then closes the meeting.
 */
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/Button";
import { inSendOrder, pieceHoles } from "@/lib/meetings/capture-rules";
import { recoverInterruptedMeeting, reportGap } from "@/server/meeting-actions";
import { sendPiece } from "./chunk-upload";
import { deletePiece, listPieces } from "./safety-store";

export function RecoverRecording({ meetingId, recordingIds }: { meetingId: string; recordingIds: string[] }) {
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
        else {
          await deletePiece(p); // confirmed (or refused for good): the local copy goes
          if (v === "ack") sent++;
          else late++; // refused for good: the recording was already finished
        }
      }
      for (const h of pieceHoles(pieces)) await reportGap(id, { ...h, reason: "browser_closed" }).catch(() => undefined);
    }
    const closed = failed === 0 ? await recoverInterruptedMeeting(meetingId).catch(() => null) : null;
    const rest = (await Promise.all(recordingIds.map(listPieces))).flat().length;
    setLeft(rest);
    setBusy(false);
    if (failed) setMsg({ ok: false, text: `${sent} sent, ${failed} couldn't be sent. Check your connection and try again; the rest is still saved here.` });
    else if (closed && !closed.ok) setMsg({ ok: false, text: "The audio was sent, but the meeting couldn't be closed. Try again." });
    else setMsg({ ok: !late, text: `Recovered ${sent} piece${sent === 1 ? "" : "s"} of audio.${late ? ` ${late} arrived after the recording was finished and were not kept.` : ""}` });
    router.refresh();
  };

  if (!left && !msg) return null;
  return (
    <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md bg-warning-soft px-3 py-2 text-sm text-warning-ink">
      <span className="min-w-0 flex-1 basis-60">{msg?.text ?? "Audio from this meeting is still saved on this device. Recover it to add it to the transcript."}</span>
      {left ? <Button size="sm" variant="primary" disabled={busy} onClick={() => void recover()}>{busy ? "Recovering…" : "Recover recording"}</Button> : null}
    </div>
  );
}
