"use client";

/*
 * Drive folder block (7.5 GW-8): a live list of one Google Drive folder. The page stores the link id, the folder's name and the
 * view and sort everyone shares. What is listed is decided per viewer by the server (listFolderBlock); a viewer who can't open the
 * folder gets the name card from DriveCardView and no list. Subfolders open in place (the position is never saved).
 */
import { createReactBlockSpec } from "@blocknote/react";
import { useTranslations } from "next-intl";
import { lazy, Suspense, useCallback, useContext, useEffect, useRef, useState } from "react";
import { attachOnce, DriveApiContext, DriveCardView, HeightHandle, primeDriveCard } from "@/components/drive/DriveCards";
import { FileIcon, FolderIcon } from "@/components/drive/drive-icons";
import { EmptyDriveBlock } from "@/components/drive/EmptyDriveBlock";
import { KIND_LABEL, NewGoogleFileDialog, type Created, type NewKind } from "@/components/drive/NewGoogleFileDialog";
import { Button } from "@/components/ui/Button";
import { Popover } from "@/components/ui/Popover";
import { Segmented } from "@/components/ui/Segmented";
import { Skeleton, SkeletonGroup } from "@/components/ui/Skeleton";
import { ServiceLogo } from "@/components/ui/ServiceLogo";
import { DisabledReason, Tooltip } from "@/components/ui/Tooltip";
import { IconArrowUpRight, IconChevronRight, IconLink, IconMore, IconRefresh, IconUpload } from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";
import { CHANGE_FOLDER_EVENT, openInGoogle, type DriveItem, type DriveListing } from "@/lib/drive";
import { useUserLocale } from "@/i18n/user-locale";
import { formatDate } from "@/lib/format";
import { browserToday } from "@/components/drive/app-text";
import { uploadToDriveFolder } from "@/lib/upload-client";
import { linkDriveFile, listFolderBlock } from "@/server/drive-actions";
import { uploadDestinationOptions } from "@/server/drive-upload-actions";
import type { DriveResult } from "@/server/google/drive-action";
import type { FolderBlockResult, FolderCrumb } from "@/server/google/drive-folder-block";
import { HostPageContext } from "../components/ComponentBlock";
import { errorText } from "@/lib/refusal";
import { useCopy } from "@/lib/use-copy";

const DrivePicker = lazy(() => import("@/components/drive/DrivePicker").then((m) => ({ default: m.DrivePicker })));
type Sort = "name" | "modified";
type View = "list" | "grid";
type Query = { pageId: string; linkId: string; subfolderId?: string | null; cursor?: string | null; sort: Sort; fresh?: boolean };
export type FolderApi = (q: Query) => Promise<DriveResult<FolderBlockResult>>;
const REAL: FolderApi = (q) => listFolderBlock(q);

const STALE_MS = 60_000;
const small = "btn inline-flex size-8 items-center justify-center rounded-sm text-ink-2 hover:bg-hover hover:text-ink max-[767px]:size-11";
/** A folder that opens in place; a shortcut or a file opens in Google (a shortcut can't leave the linked tree). */
const inPlace = (i: DriveItem) => i.isFolder && !i.shortcut;

function RowMenu({ item, canAdd, onAdd }: { item: DriveItem; canAdd: boolean; onAdd: (i: DriveItem) => void }) {
  const copy = useCopy();
  const t = useTranslations("editor.driveFolder");
  const [open, setOpen] = useState(false);
  const url = openInGoogle(item.webViewLink, null);
  if (!url && !(canAdd && !item.isFolder)) return null;
  return (
    <Popover open={open} onOpenChange={setOpen} align="end" className="w-48 p-1" trigger={<button type="button" aria-label={t("more", { name: item.name })} className={small}><IconMore size={16} /></button>}>
      {canAdd && !item.isFolder && !item.unavailable ? (
        <button type="button" className="flex h-9 w-full items-center rounded-sm px-2 text-left text-sm hover:bg-hover max-[767px]:h-11" onClick={() => (setOpen(false), onAdd(item))}>{t("addToPage")}</button>
      ) : null}
      {url ? (
        <button type="button" className="flex h-9 w-full items-center gap-2 rounded-sm px-2 text-left text-sm hover:bg-hover max-[767px]:h-11" onClick={() => (setOpen(false), void copy(url))}>
          <IconLink size={14} /> {t("copyLink")}
        </button>
      ) : null}
    </Popover>
  );
}

function Rows({ items, view, canAdd, onOpen, onAdd }: { items: DriveItem[]; view: View; canAdd: boolean; onOpen: (i: DriveItem) => void; onAdd: (i: DriveItem) => void }) {
  const t = useTranslations("editor.driveFolder");
  const loc = useUserLocale();
  if (!items.length) return <p className="px-3 py-6 text-center text-sm text-ink-3">{t("empty")}</p>;
  return (
    <ul className={view === "grid" ? "grid grid-cols-2 gap-2 p-2 sm:grid-cols-3 lg:grid-cols-4" : "divide-y divide-line"}>
      {items.map((i) => {
        const url = openInGoogle(i.webViewLink, null);
        const body = (
          <>
            {i.isFolder ? <FolderIcon /> : <FileIcon />}
            <span className="min-w-0 flex-1 truncate text-sm text-ink">{i.name}</span>
            {i.shortcut ? <IconArrowUpRight size={12} className="shrink-0 text-ink-3" /> : null}
            {view === "list" && !i.isFolder ? <span className="num shrink-0 text-xs text-ink-3">{i.modifiedAt ? formatDate(i.modifiedAt, loc, browserToday()) : ""}</span> : null}
          </>
        );
        const cls = cx("flex min-h-11 min-w-0 flex-1 items-center gap-2.5 text-left", view === "grid" ? "px-2 py-1.5" : "px-3 py-1.5");
        return (
          <li key={`${i.id}:${i.name}`} className={cx("group/row flex min-w-0 items-center transition-colors hover:bg-hover", view === "grid" ? "rounded-sm border border-line" : "pr-1")}>
            {inPlace(i) ? (
              <button type="button" className={cls} onClick={() => onOpen(i)}>{body}</button>
            ) : url && !i.unavailable ? (
              <a className={cls} href={url} target="_blank" rel="noopener noreferrer">{body}</a>
            ) : (
              <span className={cx(cls, "opacity-55")}>{body}</span>
            )}
            <RowMenu item={i} canAdd={canAdd} onAdd={onAdd} />
          </li>
        );
      })}
    </ul>
  );
}

export function FolderBody({ linkId, view, sort, toolbar = true, height = 0, onHeight, pageId, canAdd, onView, onSort, onAdd, onPlace, api = REAL }: { linkId: string; view: View; sort: Sort; /** "Show toolbar" (GW-8): Upload here, New and Refresh. */ toolbar?: boolean; /** The dragged height; 0 follows the content. */ height?: number; /** Missing: this viewer can't resize. */ onHeight?: (h: number) => void; pageId: string | null; canAdd: boolean; onView: (v: View) => void; onSort: (s: Sort) => void; onAdd: (file: DriveItem) => Promise<string | null>; /** puts the new file on the page (GW-11) */ onPlace?: (c: Created) => void; api?: FolderApi }) {
  const t = useTranslations("editor.driveFolder");
  const tKind = useTranslations("drive.kind");
  const driveApi = useContext(DriveApiContext);
  const [trail, setTrail] = useState<FolderCrumb[]>([]);
  const [data, setData] = useState<FolderBlockResult | null>(null);
  const [items, setItems] = useState<DriveItem[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [making, setMaking] = useState<{ kind: NewKind; folder: { id: string; name: string } } | null>(null);
  const [menu, setMenu] = useState(false);
  const [up, setUp] = useState<{ canDrive: boolean; saveOn: boolean } | null>(null); // guests: canDrive false, so no Upload here
  const [uploading, setUploading] = useState(false);
  const pick = useRef<HTMLInputElement>(null);
  const seq = useRef(0);
  const at = useRef(0);
  const sub = trail.length ? trail[trail.length - 1].id : null;
  const box = useRef<HTMLDivElement>(null);
  const [drawn, setDrawn] = useState(height); // while dragging, and until the block prop comes back
  const [natural, setNatural] = useState(0);
  useEffect(() => setDrawn(height), [height]);
  useEffect(() => setNatural(box.current?.offsetHeight ?? 0), [data, items]);

  const load = useCallback(async (o: { cursor?: string | null; fresh?: boolean } = {}) => {
    const n = ++seq.current;
    setBusy(true);
    if (!pageId) return;
    const r = await api({ pageId, linkId, subfolderId: sub, cursor: o.cursor, sort, fresh: o.fresh });
    if (n !== seq.current) return; // a newer request replaced this one
    setBusy(false);
    if (!r.ok) {
      // a folder block pasted from another page: an editor re-links it once, then asks again
      if (r.code === "NOT_FOUND" && canAdd && (await attachOnce(driveApi, pageId, linkId))) return void load(o);
      return setError(r.error);
    }
    setError(null);
    setData(r.data);
    at.current = Date.now();
    const l: DriveListing | null = r.data.listing;
    setItems((cur) => (o.cursor ? [...cur, ...(l?.items ?? [])] : (l?.items ?? [])));
    setNext(l?.next ?? null);
  }, [api, driveApi, canAdd, pageId, linkId, sub, sort]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (canAdd && pageId) void uploadDestinationOptions(pageId).then((r) => r.ok && setUp(r.data)).catch(() => {});
  }, [canAdd, pageId]);
  useEffect(() => {
    const back = () => document.visibilityState === "visible" && Date.now() - at.current > STALE_MS && void load({ fresh: true });
    document.addEventListener("visibilitychange", back);
    return () => document.removeEventListener("visibilitychange", back);
  }, [load]);

  if (error && !data) return <div className="flex min-h-14 flex-wrap items-center justify-between gap-2 rounded-md border border-line px-3 py-2 text-sm text-ink-2" role="alert">{error}<Button size="sm" variant="ghost" className="max-[767px]:h-11" onClick={() => void load({ fresh: true })}>{t("retry")}</Button></div>;
  if (!data)
    return (
      <SkeletonGroup className="flex flex-col rounded-md border border-line" label={t("loading")}>
        {[0, 1, 2].map((k) => <div key={k} className="flex h-11 items-center gap-2.5 px-3"><Skeleton className="size-5 shrink-0" /><Skeleton className="h-3" w={`${55 - k * 12}%`} /></div>)}
      </SkeletonGroup>
    );
  if (data.card.state !== "open" || !data.listing) return <DriveCardView linkId={linkId} pageId={pageId} />;

  const uploadHere = async (list: FileList | null) => {
    const folder = { id: sub ?? open ?? "", name: trail.length ? trail[trail.length - 1].name : data.card.name };
    if (!list?.length || !pageId || !folder.id) return;
    setUploading(true);
    setError(null);
    try {
      for (const f of list) await uploadToDriveFolder(f, pageId, folder); // the helper shows the reason (25 MB cap, no access) itself
    } catch (e) {
      setError(errorText(e, t("uploadFailed")));
    } finally {
      setUploading(false);
      if (pick.current) pick.current.value = "";
      void load({ fresh: true });
    }
  };
  const root = data.card.name;
  const open = data.card.open?.driveFileId;
  const googleUrl = openInGoogle(`https://drive.google.com/drive/folders/${sub ?? open ?? ""}`, null);
  const crumbs = [{ id: "", name: root }, ...trail];
  return (
    <>
    <div ref={box} className={cx("overflow-hidden rounded-md border border-line bg-canvas", drawn && "flex flex-col")} style={drawn ? { height: drawn } : undefined}>
      {/* Wide: one row. Phone: the path with Refresh and Open in Google, then sort, view, New and Upload on a second row. */}
      <div className="flex flex-wrap items-center gap-x-1 gap-y-0.5 border-b border-line px-2 py-1">
        <nav aria-label={t("path")} className="pbs-scroll-fade flex min-h-8 min-w-0 flex-1 items-center gap-0.5 overflow-x-auto">
          <ServiceLogo id="google_drive" size={16} decorative className="mx-1 shrink-0" />
          {crumbs.map((c, i) => (
            <span key={c.id || "root"} className="flex shrink-0 items-center">
              {i > 0 ? <IconChevronRight size={12} className="text-ink-3" /> : null}
              <button type="button" aria-current={i === crumbs.length - 1 ? "page" : undefined} disabled={i === crumbs.length - 1} className="max-w-48 truncate rounded-sm px-1.5 py-1 text-sm text-ink-2 hover:bg-hover enabled:hover:text-ink disabled:font-medium disabled:text-ink max-[767px]:min-h-11" onClick={() => setTrail(trail.slice(0, i))}>{c.name}</button>
            </span>
          ))}
        </nav>
        <div className="flex items-center gap-1 max-[767px]:order-3 max-[767px]:basis-full max-[767px]:pb-1">
          <Segmented size="sm" className="max-[767px]:*:h-9" label={t("sort")} value={sort} onChange={onSort} options={[{ value: "name", label: t("name") }, { value: "modified", label: t("modified") }]} />
          <Segmented size="sm" className="max-[767px]:*:h-9" label={t("view")} value={view} onChange={onView} options={[{ value: "list", label: t("list") }, { value: "grid", label: t("grid") }]} />
          <span className="flex-1" />
          {toolbar && canAdd && pageId && open ? (
            <Popover open={menu} onOpenChange={setMenu} align="end" className="w-44 p-1" trigger={<Button size="sm" variant="ghost" className="max-[767px]:h-11">{t("new")}</Button>}>
              {(Object.keys(KIND_LABEL) as NewKind[]).map((k) => (
                <button key={k} type="button" className="flex h-9 w-full items-center gap-2 rounded-sm px-2 text-left text-sm hover:bg-hover max-[767px]:h-11" onClick={() => (setMenu(false), setMaking({ kind: k, folder: { id: sub ?? open, name: trail.length ? trail[trail.length - 1].name : root } }))}>
                  <ServiceLogo id="google_drive" size={16} decorative /> {t("googleKind", { kind: tKind(k) })}
                </button>
              ))}
            </Popover>
          ) : null}
          {toolbar && up?.canDrive && open ? (
            <>
              <input ref={pick} type="file" multiple hidden onChange={(e) => void uploadHere(e.target.files)} />
              {(() => {
                const b = <button type="button" aria-label={t("uploadHere")} className={cx(small, !up.saveOn && "opacity-50")} disabled={!up.saveOn || uploading} onClick={() => pick.current?.click()}><IconUpload size={16} /></button>;
                return up.saveOn ? <Tooltip content={t("uploadHere")}>{b}</Tooltip> : <DisabledReason reason={t("saveOff")}>{b}</DisabledReason>;
              })()}
            </>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center">
          {toolbar ? (
            <Tooltip content={t("refresh")}>
              <button type="button" aria-label={t("refresh")} className={small} onClick={() => void load({ fresh: true })}><IconRefresh size={16} className={busy ? "animate-spin motion-reduce:animate-none" : undefined} /></button>
            </Tooltip>
          ) : null}
          {googleUrl ? (
            <Tooltip content={t("openGoogle")}>
              <a className={small} href={googleUrl} target="_blank" rel="noopener noreferrer" aria-label={t("openGoogle")}><IconArrowUpRight size={16} /></a>
            </Tooltip>
          ) : null}
        </div>
      </div>
      {error ? <p role="alert" className="px-3 py-2 text-sm text-danger-ink">{error}</p> : null}
      <div aria-busy={busy} className={drawn ? "min-h-0 flex-1 overflow-y-auto" : undefined}>
        <Rows items={items} view={view} canAdd={canAdd} onOpen={(i) => setTrail([...trail, { id: i.id, name: i.name }])} onAdd={async (i) => setError(await onAdd(i))} />
      </div>
      {making && pageId ? <NewGoogleFileDialog open onOpenChange={(o) => !o && setMaking(null)} pageId={pageId} initialKind={making.kind} fixedFolder={making.folder} onCreated={(c) => (onPlace?.(c), void load({ fresh: true }))} /> : null}
      {next ? <div className="border-t border-line p-1.5 text-center"><Button size="sm" variant="ghost" className="max-[767px]:h-11" loading={busy} onClick={() => void load({ cursor: next })}>{t("showMore")}</Button></div> : null}
    </div>
    {onHeight ? <HeightHandle label={t("height")} value={drawn || natural} onChange={setDrawn} onCommit={onHeight} /> : null}
    </>
  );
}

function DriveFolderView({ block, editor }: { block: { id: string; props: { linkId: string; name: string; view: string; sort: string; show_toolbar: boolean; height: number } }; editor: any }) { // eslint-disable-line @typescript-eslint/no-explicit-any
  const t = useTranslations("editor.driveFolder");
  const pageId = useContext(HostPageContext);
  const api = useContext(DriveApiContext);
  const [picking, setPicking] = useState(false);
  const [pickError, setPickError] = useState<string | null>(null);
  const editable = !!editor.isEditable && !!pageId;
  const { linkId } = block.props;
  const view: View = block.props.view === "grid" ? "grid" : "list";
  const sort: Sort = block.props.sort === "modified" ? "modified" : "name";
  useEffect(() => {
    const open = (e: Event) => (e as CustomEvent<string>).detail === block.id && setPicking(true);
    window.addEventListener(CHANGE_FOLDER_EVENT, open);
    return () => window.removeEventListener(CHANGE_FOLDER_EVENT, open);
  }, [block.id]);
  const set = (props: Record<string, string | number>) => editable && editor.updateBlock(block, { props });

  const picker = editable && picking ? (
    <Suspense fallback={null}>
    <DrivePicker
        open={picking}
        onOpenChange={setPicking}
        mode="folder"
        title={t("add")}
        onPick={async (p) => {
          setPickError(null);
          const r = await api.link(pageId!, p.id);
          if (!r.ok) return setPickError(r.error);
          primeDriveCard(api, r.data.card);
          editor.updateBlock(block, { props: { linkId: r.data.linkId, name: r.data.card.name } });
        }}
      />
    </Suspense>
  ) : null;

  const addToPage = async (f: DriveItem): Promise<string | null> => {
    const r = await linkDriveFile({ pageId: pageId!, driveFileId: f.id });
    if (!r.ok) return r.error;
    primeDriveCard(api, r.data.card);
    editor.insertBlocks([{ type: "drive_file", props: { linkId: r.data.linkId, name: r.data.card.name } }], block, "after");
    return null;
  };

  const place = ({ linkId: id, card, display }: Created) => {
    primeDriveCard(api, card);
    editor.insertBlocks([{ type: "drive_file", props: { linkId: id, name: card.name, display } }], block, "after");
  };

  return (
    <div className="pbs-drive w-full" contentEditable={false}>
      {linkId ? (
        <FolderBody key={linkId} linkId={linkId} view={view} sort={sort} toolbar={block.props.show_toolbar !== false} height={block.props.height} onHeight={editable ? (height) => set({ height }) : undefined} pageId={pageId} canAdd={editable} onView={(v) => set({ view: v })} onSort={(s) => set({ sort: s })} onAdd={addToPage} onPlace={place} />
      ) : editable ? (
        <EmptyDriveBlock label={t("add")} onClick={() => setPicking(true)} />
      ) : (
        <span className="text-sm text-ink-3">{t("none")}</span>
      )}
      {picker}
      {pickError ? <p role="alert" className="px-2 py-1 text-sm text-danger-ink">{pickError}</p> : null}
    </div>
  );
}

export const driveFolderBlock = createReactBlockSpec(
  { type: "drive_folder", propSchema: { linkId: { default: "" }, name: { default: "" }, view: { default: "list" }, sort: { default: "name" }, show_toolbar: { default: true }, height: { default: 0 } }, content: "none" },
  {
    render: ({ block, editor }) => <DriveFolderView block={block} editor={editor} />,
    toExternalHTML: ({ block }) => <p>{block.props.name || "Drive folder"}</p>,
  },
);
