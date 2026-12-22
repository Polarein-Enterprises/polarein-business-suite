"use client";

/*
 * 7.5 GW-3 / GW-14: "Where should this go?" Save to app or Save to Drive, once for a whole drop. Drive shows the folder the page
 * resolves to (change it with the picker, or take a recent one). With saving off Drive is greyed and "Allow saving to Drive" starts
 * the same connect step as Connected apps. Mounted on demand by askUploadDestination (src/lib/upload-client.ts), so no layout and
 * no table file carries it. A bottom sheet on phones (the shared Dialog), 44 px targets there.
 */
import { useTranslations } from "next-intl";
import { DetachedText } from "@/components/drive/app-text";
import { useState } from "react";
import { audienceLine, useAudience } from "@/components/share/AudienceBanner";
import { createRoot } from "react-dom/client";
import { DrivePicker } from "@/components/drive/DrivePicker";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { googleConnectUrl } from "@/lib/drive";
import { ServiceLogo } from "@/components/ui/ServiceLogo";
import { cx } from "@/components/ui/cx";
import type { UploadOptions } from "@/server/google/drive-upload-dest";

export type Destination = { kind: "app" } | { kind: "drive"; folderId: string; folderName: string };
type Folder = { id: string; name: string; path: string };

const row = "flex min-h-11 w-full items-center gap-3 rounded-sm border px-3 py-2 text-left text-sm";

function Chooser({ options, pageId, onDone }: { options: UploadOptions; pageId?: string; onDone: (d: Destination | null) => void }) {
  const t = useTranslations("drive.upload");
  const usable = options.folder && options.folder.access === "open" ? options.folder : null;
  const [to, setTo] = useState<"app" | "drive">(options.default);
  const [folder, setFolder] = useState<Folder | null>(usable);
  const [picking, setPicking] = useState(false);
  const [open, setOpen] = useState(true);
  const close = (d: Destination | null) => (setOpen(false), onDone(d));
  const go = () => (window.location.href = googleConnectUrl({ set: "drive_save", returnTo: window.location.pathname + window.location.search }));
  const ready = to === "app" || !!folder;
  const tAudience = useTranslations("drive.audience");
  const line = audienceLine(tAudience, useAudience(pageId ?? ""), "drive");
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && close(null)}
      title={t("title")}
      footer={
        <>
          <Button variant="ghost" className="max-[767px]:h-11" onClick={() => close(null)}>{t("cancel")}</Button>
          <Button variant="primary" className="max-[767px]:h-11" disabled={!ready} onClick={() => close(to === "app" ? { kind: "app" } : { kind: "drive", folderId: folder!.id, folderName: folder!.name })}>{t("save")}</Button>
        </>
      }
    >
      <div role="radiogroup" aria-label={t("title")} className="flex flex-col gap-2">
        <button type="button" role="radio" aria-checked={to === "app"} className={cx(row, to === "app" ? "border-accent bg-active" : "border-line hover:bg-hover")} onClick={() => setTo("app")}>
          {t("toApp")}
        </button>
        <button type="button" role="radio" aria-checked={to === "drive"} disabled={!options.saveOn} title={options.saveOn ? undefined : t("allowSaving")} className={cx(row, to === "drive" ? "border-accent bg-active" : "border-line hover:bg-hover", "disabled:pointer-events-none disabled:opacity-50")} onClick={() => setTo("drive")}>
          <ServiceLogo id="google_drive" size={16} decorative /> {t("toDrive")}
        </button>
        {!options.saveOn ? (
          <Button variant="secondary" className="max-[767px]:h-11" onClick={go}>{t("allowSaving")}</Button>
        ) : null}
      </div>
      {to === "drive" && options.saveOn ? (
        <div className="flex flex-col gap-2">
          <div className={cx(row, "border-line")}>
            <span className="min-w-0 flex-1 truncate" title={folder?.path ?? undefined}>{folder ? folder.path || folder.name : options.folder ? t("cannotOpen") : t("chooseFolder")}</span>
            <Button size="sm" variant="ghost" className="max-[767px]:h-11" onClick={() => setPicking(true)}>{folder ? t("change") : t("choose")}</Button>
          </div>
          {options.recent.length ? (
            <div className="flex flex-wrap gap-1.5" aria-label={t("recent")}>
              {options.recent.map((r) => (
                <button key={r.id} type="button" title={r.path} className={cx("max-w-full truncate rounded-sm border px-2 text-sm max-[767px]:min-h-11 sm:h-7", folder?.id === r.id ? "border-accent bg-active" : "border-line hover:bg-hover")} onClick={() => setFolder(r)}>
                  {r.name}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
      {to === "drive" && pageId && line ? <p role="note" className="rounded-sm bg-info-soft px-3 py-2 text-sm text-info-ink">{line}</p> : null}
      <DrivePicker open={picking} onOpenChange={setPicking} mode="folder" title={t("pickerTitle")} onPick={(p) => setFolder({ id: p.id, name: p.name, path: p.path || p.name })} />
    </Dialog>
  );
}

/** Opens the dialog and resolves with the choice; null when it is closed without one. */
export function askUploadDestination(options: UploadOptions, pageId?: string): Promise<Destination | null> {
  return new Promise((resolve) => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    root.render(
      <DetachedText>
        <Chooser options={options} pageId={pageId} onDone={(d) => (resolve(d), setTimeout(() => (root.unmount(), host.remove()), 400))} />
      </DetachedText>,
    );
  });
}
