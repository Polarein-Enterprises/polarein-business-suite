"use client";

/*
 * 7.5 GW-13 UI: "Move to Drive" (app file block) and "Copy to app" (Drive file card), and the progress toast. The toast polls
 * pollFileMove every 2 s, shows the percentage with Cancel, and ends with "Moved to <folder>" / "Copied to the app" or the plain
 * reason with Try again. `onDone` gets the finished move so the caller can switch the block (to_drive: view.driveLinkId; to_app:
 * view.fileId, whose bytes are now at /api/files/<fileId>). Nothing here edits the page itself.
 */
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { DrivePicker } from "@/components/drive/DrivePicker";
import { Dialog } from "@/components/ui/Dialog";
import { audienceLine } from "@/components/share/AudienceBanner";
import { getFileAudience } from "@/server/access-summary-actions";
import { Button } from "@/components/ui/Button";
import { pollFileMove, startCopyToApp, startMoveToDrive, stopFileMove } from "@/server/file-move-actions";
import type { FileMoveView } from "@/server/google/drive-moves";

type Started = { moveId: string; label: string };

/** The toast. Mount one per started move; it removes itself with onClose. */
export function FileMoveToast({ moveId, label, onDone, onClose, onRetry }: { moveId: string; label: string; onDone?: (v: FileMoveView) => void; onClose: () => void; onRetry?: () => void }) {
  const t = useTranslations("drive.move");
  const [v, setV] = useState<FileMoveView | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const done = useRef(false);
  useEffect(() => {
    let alive = true;
    const t = setInterval(async () => {
      const r = await pollFileMove(moveId);
      if (!alive) return;
      if (!r.ok) return void (setErr(r.error), clearInterval(t));
      setV(r.data);
      if (r.data.status === "done" && !done.current) {
        done.current = true;
        clearInterval(t);
        onDone?.(r.data);
        setTimeout(onClose, 4000);
      }
      if (r.data.status === "failed" || r.data.status === "cancelled") clearInterval(t);
    }, 2000);
    return () => (alive = false, clearInterval(t));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [moveId]);
  const failed = err ?? (v?.status === "failed" ? v.errorMessage ?? t("failed") : null);
  const text = failed ?? (v?.status === "done" ? (v.direction === "to_drive" ? t("movedTo", { folder: v.folderName ?? t("driveName") }) : t("copied")) : v?.status === "cancelled" ? t("cancelled") : t("progress", { label, percent: v?.percent ?? 0 }));
  const active = !failed && (!v || v.status === "queued" || v.status === "running");
  return (
    <p role="status" aria-live="polite" className="toast-in fixed bottom-6 left-1/2 z-50 flex min-h-9 -translate-x-1/2 items-center gap-3 rounded-md bg-tooltip px-3 py-1.5 text-sm font-medium text-tooltip-ink shadow-lg">
      <span>{text}</span>
      {active ? <button type="button" className="underline" onClick={() => void stopFileMove(moveId).then(onClose)}>{t("cancel")}</button> : null}
      {failed && onRetry ? <button type="button" className="underline" onClick={onRetry}>{t("tryAgain")}</button> : null}
      {!active ? <button type="button" className="opacity-70" aria-label={t("close")} onClick={onClose}>×</button> : null}
    </p>
  );
}

/** "Move to Drive": pick a folder, then the job runs. Put it in the menu of an app file block. */
export function MoveToDriveButton({ fileId, onDone, className }: { fileId: string; onDone?: (v: FileMoveView) => void; className?: string }) {
  const t = useTranslations("drive.move");
  const tAudience = useTranslations("drive.audience");
  const [picking, setPicking] = useState(false);
  const [job, setJob] = useState<Started | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const folder = useRef<{ id: string; name: string } | null>(null);
  // Who outside the firm sees the page is said once before the folder is chosen (AC-16); no audience, no extra step.
  const start = async () => {
    const r = await getFileAudience(fileId).catch(() => null);
    const line = r?.ok ? audienceLine(tAudience, r.data, "drive") : null;
    if (line) setNote(line);
    else setPicking(true);
  };
  const go = async (f: { id: string; name: string }) => {
    folder.current = f;
    setError(null);
    const r = await startMoveToDrive({ fileId, folder: f });
    if (r.ok) setJob({ moveId: r.data.moveId, label: t("moving") });
    else setError(r.error);
  };
  return (
    <>
      <Button size="sm" variant="ghost" className={className} onClick={() => void start()}>{t("moveToDrive")}</Button>
      <Dialog open={!!note} onOpenChange={(o) => !o && setNote(null)} title={t("moveToDrive")} footer={<><Button variant="ghost" className="max-[767px]:h-11" onClick={() => setNote(null)}>{t("cancel")}</Button><Button variant="primary" className="max-[767px]:h-11" onClick={() => (setNote(null), setPicking(true))}>{t("continue")}</Button></>}>
        <p className="text-sm text-ink-2">{note}</p>
      </Dialog>
      <DrivePicker open={picking} onOpenChange={setPicking} mode="folder" title={t("moveToDrive")} onPick={(p) => void go({ id: p.id, name: p.path || p.name })} />
      {job ? <FileMoveToast moveId={job.moveId} label={job.label} onDone={onDone} onClose={() => setJob(null)} onRetry={() => folder.current && void go(folder.current)} /> : null}
      {error ? <p role="alert" className="fixed bottom-6 left-1/2 z-50 -translate-x-1/2 rounded-md bg-tooltip px-3 py-1.5 text-sm text-tooltip-ink shadow-lg" onClick={() => setError(null)}>{error}</p> : null}
    </>
  );
}

/**
 * "Copy to app": for a Drive file card (`linkId` + `pageId`) or a file saved in Drive (`fileId`). `exportKind` is set for Google Docs,
 * Sheets and Slides, which adds the PDF / Office choice.
 */
export function CopyToAppButton({ fileId, linkId, pageId, exportKind, onDone, className }: { fileId?: string; linkId?: string; pageId?: string; exportKind?: "doc" | "sheet" | "slides"; onDone?: (v: FileMoveView) => void; className?: string }) {
  const t = useTranslations("drive.move");
  const [format, setFormat] = useState<"pdf" | "office">("pdf");
  const [job, setJob] = useState<Started | null>(null);
  const [error, setError] = useState<string | null>(null);
  const go = async () => {
    setError(null);
    const r = await startCopyToApp({ fileId, linkId, pageId, format: exportKind ? format : undefined });
    if (r.ok) setJob({ moveId: r.data.moveId, label: t("copying") });
    else setError(r.error);
  };
  const office = exportKind === "doc" ? "Word" : exportKind === "sheet" ? "Excel" : "PowerPoint";
  return (
    <>
      {exportKind ? (
        <select aria-label={t("format")} value={format} onChange={(e) => setFormat(e.target.value as "pdf" | "office")} className="h-8 rounded-sm border border-line bg-surface px-1 text-sm">
          <option value="pdf">PDF</option>
          <option value="office">{office}</option>
        </select>
      ) : null}
      <Button size="sm" variant="ghost" className={className} onClick={() => void go()}>{t("copyToApp")}</Button>
      {job ? <FileMoveToast moveId={job.moveId} label={job.label} onDone={onDone} onClose={() => setJob(null)} onRetry={() => void go()} /> : null}
      {error ? <p role="alert" className="fixed bottom-6 left-1/2 z-50 -translate-x-1/2 rounded-md bg-tooltip px-3 py-1.5 text-sm text-tooltip-ink shadow-lg" onClick={() => setError(null)}>{error}</p> : null}
    </>
  );
}
