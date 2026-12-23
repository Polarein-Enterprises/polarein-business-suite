"use client";

/*
 * New Google file (7.5 GW-11): Doc, Sheet or Slides tiles, a name, a folder, how it shows on the page, and whether to open it in
 * Google afterwards. Opened from the slash menu (openNewGoogleFile) or the Drive folder block's New menu (the dialog itself). The
 * server decides everything that matters; this draws the choice. A phone gets Dialog's bottom sheet.
 */
import { useTranslations } from "next-intl";
import { DetachedText } from "./app-text";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Field, Input, checkClass } from "@/components/ui/Input";
import { Segmented } from "@/components/ui/Segmented";
import { ServiceLogo } from "@/components/ui/ServiceLogo";
import { DisabledReason, Tooltip, TooltipProvider } from "@/components/ui/Tooltip";
import { cx } from "@/components/ui/cx";
import type { DriveCard, DriveDisplay } from "@/lib/drive";
import { canSaveToDrive, createGoogleFileAction, getNewFileContext, type NewFileContext } from "@/server/drive-create-actions";
import type { DriveResult } from "@/server/google/drive-action";

const DrivePicker = lazy(() => import("./DrivePicker").then((m) => ({ default: m.DrivePicker })));

export type NewKind = "doc" | "sheet" | "slides";
export type Created = { linkId: string; card: DriveCard; display: DriveDisplay };
export type NewFileApi = {
  context: (pageId: string) => Promise<DriveResult<NewFileContext>>;
  create: (i: { pageId: string; kind: NewKind; name: string; folderId: string; folderName: string }) => Promise<DriveResult<{ linkId: string; card: DriveCard; inSharedDrive: boolean }>>;
};
const REAL: NewFileApi = { context: getNewFileContext, create: createGoogleFileAction };
type Folder = { id: string; name: string; shared: boolean | null };

export const KIND_LABEL: Record<NewKind, string> = { doc: "Doc", sheet: "Sheet", slides: "Slides" };
const SUFFIX: Record<NewKind, string> = { doc: "notes", sheet: "sheet", slides: "slides" };
const TAKING_LONG_MS = 15_000;
export const SAVE_OFF_HINT = "Allow saving to Drive";

export function NewGoogleFileDialog({ open, onOpenChange, pageId, initialKind = "doc", fixedFolder, api = REAL, onCreated }: { open: boolean; onOpenChange: (o: boolean) => void; pageId: string; initialKind?: NewKind; /** a folder block's open folder: no Change button */ fixedFolder?: { id: string; name: string }; api?: NewFileApi; onCreated: (c: Created) => void | Promise<void> }) {
  const t = useTranslations("drive.newFile");
  const tKind = useTranslations("drive.kind");
  const [ctx, setCtx] = useState<NewFileContext | null>(null);
  const [kind, setKind] = useState<NewKind>(initialKind);
  const [name, setName] = useState("");
  const [edited, setEdited] = useState(false);
  const [folder, setFolder] = useState<Folder | null>(fixedFolder ? { ...fixedFolder, shared: null } : null);
  const [display, setDisplay] = useState<"card" | "preview">("card");
  const [openAfter, setOpenAfter] = useState(true);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [slow, setSlow] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => void (alive.current = false);
  }, []);

  useEffect(() => {
    if (!open) return;
    setKind(initialKind);
    setEdited(false);
    setError(null);
    setSlow(false);
    void api.context(pageId).then((r) => {
      if (!r.ok) return setError(r.error);
      setCtx(r.data);
      if (!fixedFolder && r.data.folder) setFolder({ id: r.data.folder.folderId, name: r.data.folder.name, shared: !!r.data.folder.driveId });
    });
  }, [open, pageId, initialKind, fixedFolder, api]);
  useEffect(() => {
    if (!edited && ctx) setName(`${ctx.pageTitle.trim() || "Untitled"}: ${SUFFIX[kind]}`);
  }, [kind, ctx, edited]);

  const off = ctx ? !ctx.canSave : false;
  const where = folder?.shared == null ? null : folder.shared ? "shared" : "mine";
  const mismatch = where && ctx?.teamspaceShared != null && (where === "shared") !== ctx.teamspaceShared;
  const ready = !!ctx && !off && !!folder && !!name.trim() && !busy;

  const create = async () => {
    if (!folder) return;
    setBusy(true);
    setError(null);
    const timer = setTimeout(() => setSlow(true), TAKING_LONG_MS);
    const r = await api.create({ pageId, kind, name, folderId: folder.id, folderName: folder.name });
    clearTimeout(timer);
    if (!alive.current) return;
    setBusy(false);
    setSlow(false);
    if (!r.ok) return setError(r.error);
    await onCreated({ linkId: r.data.linkId, card: r.data.card, display });
    if (openAfter && r.data.card.open?.openUrl) window.open(r.data.card.open.openUrl, "_blank", "noopener,noreferrer");
    onOpenChange(false);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("title")}
      footer={
        <>
          <Button variant="ghost" className="max-[767px]:h-11" onClick={() => onOpenChange(false)}>{t("cancel")}</Button>
          <Button variant="primary" className="max-[767px]:h-11" disabled={!ready} loading={busy} onClick={() => void create()}>{busy ? t("creating") : t("create")}</Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <div role="radiogroup" aria-label={t("type")} className="grid grid-cols-3 gap-2">
          {(Object.keys(KIND_LABEL) as NewKind[]).map((k) => {
            const tile = (
              <button key={k} type="button" role="radio" aria-checked={kind === k} disabled={off} onClick={() => setKind(k)} className={cx("btn flex min-h-11 flex-col items-center justify-center gap-1 rounded-md border px-2 py-3 text-sm disabled:cursor-not-allowed disabled:opacity-50", kind === k ? "border-accent bg-active text-ink" : "border-line text-ink-2 hover:bg-hover")}>
                <ServiceLogo id="google_drive" size={20} decorative />
                {tKind(k)}
              </button>
            );
            return off ? <DisabledReason key={k} reason={t("allowSaving")}>{tile}</DisabledReason> : tile;
          })}
        </div>
        <Field label={t("name")}>{(p) => <Input {...p} value={name} maxLength={255} onChange={(e) => (setEdited(true), setName(e.target.value))} />}</Field>
        <div className="flex flex-col gap-1.5">
          <span className="text-sm font-medium text-ink-2">{t("folder")}</span>
          <div className="flex min-h-11 items-center gap-2 rounded-sm border border-line py-1 pr-1.5 pl-3 min-[768px]:min-h-9">
            <ServiceLogo id="google_drive" size={16} decorative className="shrink-0" />
            <Tooltip content={t("sharingTip")}><span className="min-w-0 flex-1 truncate text-sm text-ink">{folder?.name ?? t("noFolder")}</span></Tooltip>
            {fixedFolder ? null : <Button size="sm" variant="ghost" className="max-[767px]:h-11" disabled={off} onClick={() => setPicking(true)}>{folder ? t("change") : t("choose")}</Button>}
          </div>
          {where ? (
            <Tooltip content={where === "mine" ? t("myDriveTip") : t("sharedTip")}>
              <span tabIndex={0} className={cx("w-fit text-xs", mismatch ? "text-danger-ink" : "text-ink-3")}>
                {where === "mine" ? (mismatch ? t("myDriveMismatch") : t("myDrive")) : mismatch ? t("sharedMismatch") : t("shared")}
              </span>
            </Tooltip>
          ) : null}
        </div>
        <div className="flex min-h-11 items-center justify-between gap-3 min-[768px]:min-h-8">
          <span className="text-sm font-medium text-ink-2">{t("showAs")}</span>
          <Segmented className="max-[767px]:*:h-9" label={t("showAs")} value={display} onChange={setDisplay} options={[{ value: "card", label: t("card") }, { value: "preview", label: t("preview") }]} />
        </div>
        <label className="flex min-h-11 items-center gap-2 text-sm text-ink min-[768px]:min-h-6">
          <input type="checkbox" className={checkClass} checked={openAfter} onChange={(e) => setOpenAfter(e.target.checked)} /> {t("openAfter")}
        </label>
        {slow ? <p role="status" className="text-sm text-ink-2">{t("slow")}</p> : null}
        {error ? <p role="alert" className="text-sm text-danger-ink">{error}</p> : null}
      </div>
      {picking ? (
        <Suspense fallback={null}>
          <DrivePicker open onOpenChange={setPicking} mode="folder" title={t("chooseFolder")} pageId={pageId} onPick={(p) => setFolder({ id: p.id, name: p.name, shared: !!p.driveId })} />
        </Suspense>
      ) : null}
    </Dialog>
  );
}

/** Opens the dialog from outside React (the slash menu): mounts its own root and removes it when closed. */
export function openNewGoogleFile(o: { pageId: string; kind: NewKind; onCreated: (c: Created) => void | Promise<void> }) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const close = () => setTimeout(() => (root.unmount(), host.remove()), 0);
  root.render(
    <DetachedText>
      <TooltipProvider>
        <NewGoogleFileDialog open onOpenChange={(v) => !v && close()} pageId={o.pageId} initialKind={o.kind} onCreated={o.onCreated} />
      </TooltipProvider>
    </DetachedText>,
  );
}

/** Whether saving to Drive is on, read once and cached for the slash menu (which is synchronous). Starts "on" until known. */
let saveOn: boolean | null = null;
export const driveSaveOn = () => saveOn !== false;
export function warmDriveSave() {
  if (saveOn === null) void canSaveToDrive().then((r) => { if (r.ok) saveOn = r.data; });
}
