"use client";

/*
 * 7.5 GW-13 UI: "Move to Drive" (app file or image block), "Copy to app" (Drive file card), and the progress toasts. The toasts
 * and the Move dialog live in <FileMoveHost/> in the app layout, so they stay across page changes; each toast polls pollFileMove
 * every 2 s, shows the percentage with Cancel, and ends with "Moved to <folder>" / "Copied to the app" or the plain reason with
 * Try again. `onDone` gets the finished move so the caller can switch the block (to_drive: view.driveLinkId; to_app: view.fileId,
 * whose bytes are now at /api/files/<fileId>). Nothing here edits the page itself.
 */
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { bytes } from "@/components/drive/DriveCards";
import { DrivePicker } from "@/components/drive/DrivePicker";
import { audienceLine } from "@/components/share/audience";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { getFileAudience } from "@/server/access-summary-actions";
import { uploadDestinationOptions } from "@/server/drive-upload-actions";
import { pollFileMove, startCopyToApp, startMoveToDrive, stopFileMove } from "@/server/file-move-actions";
import type { FileMoveView } from "@/server/google/drive-moves";

type Job = { moveId: string; label: string; onDone?: (v: FileMoveView) => void; onRetry: () => void };
type MoveAsk = { fileId: string; pageId: string | null; onDone?: (v: FileMoveView) => void };

let store: { jobs: Job[]; ask: MoveAsk | null } = { jobs: [], ask: null };
const subscribers = new Set<() => void>();
const set = (next: Partial<typeof store>) => ((store = { ...store, ...next }), subscribers.forEach((f) => f()));
const subscribe = (f: () => void) => (subscribers.add(f), () => void subscribers.delete(f));
const addJob = (j: Job) => set({ jobs: [...store.jobs, j] });

/** Opens the "Move to Drive" dialog for an app file. */
export const openMoveToDrive = (ask: MoveAsk) => set({ ask });

/** Mounted once, in the app layout. */
export function FileMoveHost() {
  const { jobs, ask } = useSyncExternalStore(subscribe, () => store, () => store);
  return (
    <>
      {ask ? <MoveDialog key={ask.fileId} ask={ask} onClose={() => set({ ask: null })} /> : null}
      {jobs.length ? (
        <div className="fixed bottom-6 left-1/2 z-50 flex -translate-x-1/2 flex-col items-center gap-2">
          {jobs.map((j) => (
            <FileMoveToast key={j.moveId} job={j} onClose={() => set({ jobs: store.jobs.filter((x) => x !== j) })} />
          ))}
        </div>
      ) : null}
    </>
  );
}

function FileMoveToast({ job, onClose }: { job: Job; onClose: () => void }) {
  const { moveId, label, onDone, onRetry } = job;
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
        try {
          onDone?.(r.data);
        } catch {
          /* the editor that asked is gone (page changed) */
        }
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
    <p role="status" aria-live="polite" className="toast-in flex min-h-9 w-max max-w-[calc(100vw-2rem)] items-center gap-3 rounded-md bg-tooltip px-3 py-1.5 text-sm font-medium text-tooltip-ink shadow-lg">
      <span>{text}</span>
      {active ? <button type="button" className="underline" onClick={() => void stopFileMove(moveId).then(onClose)}>{t("cancel")}</button> : null}
      {failed ? <button type="button" className="underline" onClick={() => (onClose(), onRetry())}>{t("tryAgain")}</button> : null}
      {!active ? <button type="button" className="opacity-70" aria-label={t("close")} onClick={onClose}>×</button> : null}
    </p>
  );
}

const touch = "max-[767px]:h-11";

/** Folder row, what changes, and (when clients can see the page) the tick box. The server checks the tick again. */
function MoveDialog({ ask, onClose }: { ask: MoveAsk; onClose: () => void }) {
  const t = useTranslations("drive.move");
  const tAudience = useTranslations("drive.audience");
  const [folder, setFolder] = useState<{ id: string; name: string } | null>(null);
  const [audience, setAudience] = useState<{ clients: number; publicLink: boolean } | null>(null);
  const [checked, setChecked] = useState(false); // the audience has been read
  const [confirmed, setConfirmed] = useState(false);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const readAudience = async () => {
    const r = await getFileAudience(ask.fileId);
    if (r.ok) (setAudience(r.data), setChecked(true));
    else setError(r.error);
  };
  useEffect(() => {
    void readAudience();
    if (ask.pageId)
      void uploadDestinationOptions(ask.pageId).then((r) => {
        const f = r.ok && r.data.folder?.access === "open" ? r.data.folder : null;
        if (f) setFolder((x) => x ?? { id: f.id, name: f.path || f.name });
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const clients = audience?.clients ?? 0;
  const link = audience?.publicLink ? audienceLine(tAudience, { clients: [], groups: 0, publicLink: true }, "drive") : null;
  const move = async () => {
    setBusy(true);
    setError(null);
    const r = await startMoveToDrive({ fileId: ask.fileId, folder: folder!, clientsConfirmed: confirmed });
    if (r.ok) {
      addJob({ moveId: r.data.moveId, label: t("moving"), onDone: ask.onDone, onRetry: () => openMoveToDrive(ask) });
      return onClose();
    }
    setBusy(false);
    setError(r.error);
    void readAudience(); // clients may have been added since the dialog opened
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={t("moveToDrive")}
      footer={
        <>
          <Button variant="ghost" className={touch} onClick={onClose}>{t("cancel")}</Button>
          <Button variant="primary" className={touch} disabled={!folder || !checked || busy || (clients > 0 && !confirmed)} onClick={() => void move()}>{t("moveToDrive")}</Button>
        </>
      }
    >
      <div className="flex min-h-11 items-center gap-3 rounded-sm border border-line px-3 py-2 text-sm">
        <span className="min-w-0 flex-1 truncate" title={folder?.name}>{folder ? folder.name : t("chooseFolder")}</span>
        <Button size="sm" variant="ghost" className={touch} onClick={() => setPicking(true)}>{folder ? t("change") : t("choose")}</Button>
      </div>
      <p className="text-sm text-ink-2">{t("effect")}</p>
      {link ? <p role="note" className="rounded-sm bg-info-soft px-3 py-2 text-sm text-info-ink">{link}</p> : null}
      {clients ? (
        <label className="flex min-h-11 items-start gap-3 rounded-sm bg-info-soft px-3 py-2 text-sm text-info-ink">
          <input type="checkbox" required className="mt-0.5 size-4 shrink-0" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
          {t("clients", { count: clients })}
        </label>
      ) : null}
      {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
      <DrivePicker open={picking} onOpenChange={setPicking} mode="folder" title={t("moveToDrive")} pageId={ask.pageId} onPick={(p) => setFolder({ id: p.id, name: p.path || p.name })} />
    </Dialog>
  );
}

/** "Move to Drive" under an app file block. */
export function MoveToDriveButton({ className, ...ask }: MoveAsk & { className?: string }) {
  const t = useTranslations("drive.move");
  return <Button size="sm" variant="ghost" className={className} onClick={() => openMoveToDrive(ask)}>{t("moveToDrive")}</Button>;
}

/**
 * "Copy to app": for a Drive file card (`linkId` + `pageId`) or a file saved in Drive (`fileId`). The dialog shows the size;
 * `exportKind` is set for Google Docs, Sheets and Slides, which adds the PDF / Office choice.
 */
export function CopyToAppButton({ fileId, linkId, pageId, size, exportKind, onDone, className }: { fileId?: string; linkId?: string; pageId?: string; size?: number | null; exportKind?: "doc" | "sheet" | "slides"; onDone?: (v: FileMoveView) => void; className?: string }) {
  const t = useTranslations("drive.move");
  const [open, setOpen] = useState(false);
  const [format, setFormat] = useState<"pdf" | "office">("pdf");
  const [error, setError] = useState<string | null>(null);
  const starting = useRef(false);
  const go = async () => {
    if (starting.current) return;
    starting.current = true;
    setError(null);
    const r = await startCopyToApp({ fileId, linkId, pageId, format: exportKind ? format : undefined });
    starting.current = false;
    if (!r.ok) return void (setError(r.error), setOpen(true));
    setOpen(false);
    addJob({ moveId: r.data.moveId, label: t("copying"), onDone, onRetry: () => setOpen(true) });
  };
  const office = exportKind === "doc" ? "Word" : exportKind === "sheet" ? "Excel" : "PowerPoint";
  return (
    <>
      <Button size="sm" variant="ghost" className={className} onClick={() => (setError(null), setOpen(true))}>{t("copyToApp")}</Button>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title={t("copyToApp")}
        footer={
          <>
            <Button variant="ghost" className={touch} onClick={() => setOpen(false)}>{t("cancel")}</Button>
            <Button variant="primary" className={touch} onClick={() => void go()}>{t("copyToApp")}</Button>
          </>
        }
      >
        {size != null ? <p className="text-sm text-ink">{t("size", { size: bytes(size) })}</p> : null}
        {exportKind ? (
          <label className="flex items-center justify-between gap-3 text-sm text-ink">
            {t("format")}
            <select value={format} onChange={(e) => setFormat(e.target.value as "pdf" | "office")} className="h-9 rounded-sm border border-line bg-surface px-2 text-sm max-[767px]:h-11">
              <option value="pdf">PDF</option>
              <option value="office">{office}</option>
            </select>
          </label>
        ) : null}
        <p className="text-sm text-ink-2">{t("googleComments")}</p>
        {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
      </Dialog>
    </>
  );
}
