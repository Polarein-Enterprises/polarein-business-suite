"use client";

/*
 * The Drive picker (7.5 GW-4): one modal for every place a Drive file or folder is chosen. Browses Recent, My Drive, Shared
 * drives and Shared with me folder by folder, with a breadcrumb, search, sort, New folder and Show more (50 rows at a time).
 * Google decides what a person sees; this only shows it. A bottom sheet on phones, where the left list is a dropdown.
 * `api` is injectable so the sandbox and tests can run it without Google; it defaults to the real server actions.
 */
import { useTranslations } from "next-intl";
import { useUserLocale } from "@/i18n/user-locale";
import { formatDate } from "@/lib/format";
import { browserToday } from "./app-text";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Input, selectAutoClass } from "@/components/ui/Input";
import { Skeleton, SkeletonGroup } from "@/components/ui/Skeleton";
import { ServiceLogo } from "@/components/ui/ServiceLogo";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconChevronRight, IconClock, IconPlus, IconRefresh, IconSearch, IconShare, IconStar, IconUsers } from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";
import { FileIcon, FolderIcon } from "./drive-icons";
import { googleConnectUrl, previewKindOf, type DriveItem, type DriveListing, type DriveRoots } from "@/lib/drive";
import { pickerAncestors, pickerChose, pickerFolder, pickerNewFolder, pickerRoots, pickerSearch } from "@/server/drive-actions";
import type { DriveResult } from "@/server/google/drive-action";
import { resolveDefaultFolder } from "@/server/drive-folder-actions";
import type { ResolvedFolder } from "@/server/google/drive-folders";

export type PickerApi = {
  roots: () => Promise<DriveResult<DriveRoots>>;
  folder: (i: { folderId: string; mode: Mode; cursor?: string | null; sort?: "name" | "modified"; fresh?: boolean; driveId?: string | null }) => Promise<DriveResult<DriveListing>>;
  search: (i: { text: string; folderId?: string | null; mode: Mode; cursor?: string | null }) => Promise<DriveResult<DriveListing>>;
  ancestors: (id: string) => Promise<DriveResult<{ id: string; name: string }[]>>;
  newFolder: (parentId: string, name: string) => Promise<DriveResult<DriveItem>>;
  chose: (f: { id: string; driveId: string | null; name: string; path: string }) => Promise<DriveResult<null>>;
  /** The default folder of a page or teamspace for "Jump to default folder" (GW-5). */
  resolve?: (i: { pageId?: string | null; teamspaceId?: string | null }) => Promise<DriveResult<ResolvedFolder | null>>;
};
const REAL: PickerApi = { roots: pickerRoots, folder: pickerFolder, search: pickerSearch, ancestors: pickerAncestors, newFolder: pickerNewFolder, chose: pickerChose, resolve: resolveDefaultFolder };

export { FileIcon, FolderIcon };
export type Mode = "folder" | "file" | "any";
export type Picked = { id: string; name: string; mimeType: string; isFolder: boolean; driveId: string | null; webViewLink: string | null; size: number | null; modifiedAt: string | null; path: string };
type Crumb = { id: string; name: string; driveId: string | null };
type Where = { kind: "recent" } | { kind: "drives" } | { kind: "folder"; trail: Crumb[] } | { kind: "shared" };
type Problem = { code: string; error: string } | null;

const SORT_KEY = "pbs.drive.sort";

/** One file or folder row: open a folder by clicking it, "Select" when the mode allows picking it. */
export function DriveRow({ it, mode, onOpen, onSelect }: { it: DriveItem; mode: Mode; onOpen: (it: DriveItem) => void; onSelect: (it: DriveItem) => void }) {
  const t = useTranslations("drive.picker");
  const tKind = useTranslations("labels.drivePreview");
  const loc = useUserLocale();
  const selectable = !it.unavailable && ((mode === "folder" && it.isFolder) || (mode !== "folder" && !it.isFolder));
  const pick = selectable && !(mode === "any" && it.isFolder);
  const tail = "flex w-16 shrink-0 items-center justify-end max-sm:w-auto"; // one end column, so type and date line up down the list
  return (
    <div role="listitem" className={cx("group flex min-h-11 items-center gap-3 border-b border-line px-3 transition-colors last:border-b-0 hover:bg-hover min-[768px]:min-h-10", it.unavailable && "opacity-50")}>
      <button type="button" className="flex min-w-0 flex-1 items-center gap-3 self-stretch py-1.5 text-left disabled:cursor-default" disabled={!it.isFolder || it.unavailable} onClick={() => onOpen(it)} title={it.unavailable ? t("unavailableShortcut") : undefined}>
        {it.isFolder ? <FolderIcon /> : <FileIcon />}
        <span className="min-w-0 flex-1 truncate text-sm text-ink">{it.name}</span>
        {it.shortcut ? <span className="text-xs text-ink-3">{t("shortcut")}</span> : null}
        <span className="w-20 shrink-0 text-xs text-ink-3 max-sm:hidden">{it.isFolder ? "" : tKind(previewKindOf(it.mimeType))}</span>
        <span className="num w-24 shrink-0 text-xs text-ink-3 max-sm:hidden">{it.modifiedAt ? formatDate(it.modifiedAt, loc, browserToday()) : ""}</span>
        {pick ? null : <span className={tail}>{it.isFolder && !it.unavailable ? <IconChevronRight size={14} className="text-ink-4" aria-hidden /> : null}</span>}
      </button>
      {pick ? (
        <span className={tail}>
          <Button size="sm" variant="secondary" className="max-[767px]:h-9" onClick={() => onSelect(it)}>
            {t("select")}
          </Button>
        </span>
      ) : null}
    </div>
  );
}

export function DrivePicker({ open, onOpenChange, mode, title, onPick, api = REAL, pageId, teamspaceId }: { open: boolean; onOpenChange: (o: boolean) => void; mode: Mode; title?: string; onPick: (p: Picked) => void; api?: PickerApi; pageId?: string | null; teamspaceId?: string | null }) {
  const t = useTranslations("drive.picker");
  const [roots, setRoots] = useState<DriveRoots | null>(null);
  const [where, setWhere] = useState<Where>({ kind: "drives" });
  const [items, setItems] = useState<DriveItem[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [problem, setProblem] = useState<Problem>(null);
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState("");
  const [searching, setSearching] = useState<{ everywhere: boolean } | null>(null);
  const [sort, setSort] = useState<"name" | "modified">(() => (typeof localStorage !== "undefined" && localStorage.getItem(SORT_KEY) === "modified" ? "modified" : "name"));
  const [naming, setNaming] = useState<string | null>(null);
  const [def, setDef] = useState<ResolvedFolder | null>(null);
  const [denied, setDenied] = useState<ResolvedFolder | null>(null);
  const seq = useRef(0);
  const back = typeof window === "undefined" ? "/" : window.location.pathname + window.location.search;

  const here = where.kind === "folder" ? where.trail[where.trail.length - 1] : null;
  const pathOf = (trail: Crumb[]) => trail.map((c) => c.name).join(" / ");

  const fail = (r: { ok: false; error: string; code?: string }) => setProblem({ code: r.code ?? "ERROR", error: r.error });

  const loadFolder = useCallback(
    async (c: Crumb, o: { cursor?: string | null; fresh?: boolean } = {}) => {
      const mine = ++seq.current;
      if (!o.cursor) (setItems(null), setNext(null));
      setProblem(null);
      setBusy(true);
      const r = await api.folder({ folderId: c.id, mode, cursor: o.cursor, sort, fresh: o.fresh, driveId: c.driveId });
      if (mine !== seq.current) return;
      setBusy(false);
      if (!r.ok) return (fail(r), setItems((x) => x ?? []));
      setItems((x) => (o.cursor ? [...(x ?? []), ...r.data.items] : r.data.items));
      setNext(r.data.next);
    },
    [api, mode, sort],
  );

  // Open: read the roots once, start at My Drive.
  useEffect(() => {
    if (!open) return;
    let alive = true;
    (async () => {
      setRoots(null);
      setWhere({ kind: "drives" });
      setItems(null);
      setNext(null);
      setProblem(null);
      setQ("");
      setSearching(null);
      setNaming(null);
      setDef(null);
      setDenied(null);
      if ((pageId || teamspaceId) && api.resolve) void api.resolve({ pageId, teamspaceId }).then((d) => alive && d.ok && setDef(d.data));
      const r = await api.roots();
      if (!alive) return;
      if (!r.ok) return (fail(r), setItems([]));
      setRoots(r.data);
      const c = { id: r.data.myDrive.id, name: r.data.myDrive.name, driveId: null };
      setWhere({ kind: "folder", trail: [c] });
      void loadFolder(c);
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when it opens
  }, [open]);

  // Sort change reloads the current folder.
  useEffect(() => {
    if (open && here && !searching) void loadFolder(here);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the sort changes
  }, [sort]);

  // Search: 300 ms after typing stops.
  useEffect(() => {
    if (!open || !searching) return;
    const t = setTimeout(async () => {
      const mine = ++seq.current;
      if (!q.trim()) return (setItems([]), setNext(null));
      setItems(null);
      const r = await api.search({ text: q, folderId: searching.everywhere ? null : (here?.id ?? null), mode });
      if (mine !== seq.current) return;
      if (!r.ok) return (fail(r), setItems([]));
      setProblem(null);
      setItems(r.data.items);
      setNext(r.data.next);
    }, 300);
    return () => clearTimeout(t);
  }, [q, searching, open, api, here, mode]);

  const go = (w: Where) => {
    setDenied(null);
    setQ("");
    setSearching(null);
    setWhere(w);
    if (w.kind === "folder") void loadFolder(w.trail[w.trail.length - 1]);
    else if (w.kind === "shared") void loadFolder({ id: "shared", name: "Shared with me", driveId: null });
    else {
      seq.current++;
      setItems([]);
      setNext(null);
      setProblem(null);
    }
  };
  const openItem = (it: DriveItem) => {
    if (!it.isFolder || it.unavailable) return;
    const trail = where.kind === "folder" ? where.trail : where.kind === "shared" ? [] : [];
    void go({ kind: "folder", trail: [...(searching ? [] : trail), { id: it.id, name: it.name, driveId: it.driveId }] });
    if (searching) void api.ancestors(it.id).then((r) => r.ok && setWhere({ kind: "folder", trail: r.data.map((a, i, all) => ({ id: a.id, name: a.name, driveId: i === all.length - 1 ? it.driveId : null })) }));
  };
  // "Jump to default folder": open it with its breadcrumb, or show "Ask for access" (no file names) when Google says no.
  const jump = async (d: ResolvedFolder) => {
    if (d.access === "no_access") return (setDenied(d), setSearching(null), setQ(""), seq.current++, setItems([]), setProblem(null));
    const a = await api.ancestors(d.folderId);
    const trail: Crumb[] = a.ok && a.data.length ? a.data.map((x, i, all) => ({ id: x.id, name: x.name, driveId: i === all.length - 1 ? d.driveId : null })) : [{ id: d.folderId, name: d.name, driveId: d.driveId }];
    go({ kind: "folder", trail });
  };
  const finish = (it: Pick<Picked, "id" | "name" | "mimeType" | "isFolder" | "driveId" | "webViewLink" | "size" | "modifiedAt">, path: string) => {
    if (it.isFolder) void api.chose({ id: it.id, driveId: it.driveId, name: it.name, path });
    onPick({ ...it, path });
    onOpenChange(false);
  };
  const pickRow = (it: DriveItem) => finish({ id: it.id, name: it.name, mimeType: it.mimeType, isFolder: it.isFolder, driveId: it.driveId, webViewLink: it.webViewLink, size: it.size, modifiedAt: it.modifiedAt }, `${where.kind === "folder" ? pathOf(where.trail) + " / " : ""}${it.name}`);
  const pickHere = () => here && finish({ id: here.id, name: here.name, mimeType: "application/vnd.google-apps.folder", isFolder: true, driveId: here.driveId, webViewLink: null, size: null, modifiedAt: null }, pathOf((where as { trail: Crumb[] }).trail));
  const makeFolder = async () => {
    const name = (naming ?? "").trim();
    if (!here || !name) return setNaming(null);
    const r = await api.newFolder(here.id, name);
    if (!r.ok) return fail(r);
    setNaming(null);
    openItem(r.data);
  };

  const connectUrl = (set: "connect" | "drive_view") => googleConnectUrl({ set, returnTo: back });
  const leftValue = where.kind === "folder" ? (where.trail.length === 1 && where.trail[0].id === roots?.myDrive.id ? "my" : where.trail[0].driveId === null && roots?.sharedDrives.some((d) => d.id === where.trail[0].id) ? `sd:${where.trail[0].id}` : "other") : where.kind;
  const goLeft = (v: string) => {
    if (v === "default" && def) void jump(def);
    else if (v === "my" && roots) go({ kind: "folder", trail: [{ id: roots.myDrive.id, name: roots.myDrive.name, driveId: null }] });
    else if (v === "shared") go({ kind: "shared" });
    else if (v === "drives") go({ kind: "drives" });
    else if (v === "recent") go({ kind: "recent" });
    else if (v.startsWith("sd:")) {
      const d = roots?.sharedDrives.find((x) => x.id === v.slice(3));
      if (d) go({ kind: "folder", trail: [{ id: d.id, name: d.name, driveId: d.id }] });
    }
  };
  const side = "flex h-8 w-full items-center gap-2 rounded-sm px-2 text-left text-sm text-ink-2 transition-colors hover:bg-hover hover:text-ink aria-[current=true]:bg-active aria-[current=true]:text-ink";

  const rows: DriveItem[] | null = where.kind === "recent" ? (roots?.recent ?? []).map((r) => ({ id: r.id, name: r.name, mimeType: "application/vnd.google-apps.folder", isFolder: true, modifiedAt: null, size: null, driveId: r.driveId, shortcut: false, unavailable: false, canAddChildren: true, webViewLink: null })) : where.kind === "drives" ? (roots?.sharedDrives ?? []).map((d) => ({ id: d.id, name: d.name, mimeType: "application/vnd.google-apps.folder", isFolder: true, modifiedAt: null, size: null, driveId: d.id, shortcut: false, unavailable: false, canAddChildren: d.canAddChildren, webViewLink: null })) : items;
  const blocked = problem && ["NOT_CONNECTED", "NEEDS_RECONNECT", "SCOPE_MISSING"].includes(problem.code);

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={title ?? (mode === "folder" ? t("chooseFolder") : t("chooseFile"))} className="sm:max-w-3xl! sm:w-[48rem]! max-sm:top-0 max-sm:h-dvh max-sm:max-h-none max-sm:rounded-none sm:h-[34rem]">
      <div className="flex min-h-0 flex-1 gap-4 max-sm:flex-col">
        <nav aria-label={t("where")} className="flex w-44 shrink-0 flex-col gap-0.5 max-sm:hidden">
          {def ? (
            <button type="button" className={side} onClick={() => void jump(def)} title={t(def.source === "teamspace" ? "fromTeamspace" : def.source === "recent" ? "fromRecent" : "fromPage", { name: def.name })}>
              <IconStar size={16} className="shrink-0 text-ink-3" />
              <span className="min-w-0 flex-1 truncate">{t("defaultFolder")}</span>
            </button>
          ) : null}
          {(roots?.recent.length ?? 0) > 0 ? (
            <button type="button" className={side} aria-current={where.kind === "recent"} onClick={() => goLeft("recent")}>
              <IconClock size={16} className="shrink-0 text-ink-3" />
              {t("recent")}
            </button>
          ) : null}
          <button type="button" className={side} aria-current={leftValue === "my"} onClick={() => goLeft("my")}>
            <ServiceLogo id="google_drive" size={16} decorative />
            {t("myDrive")}
          </button>
          <button type="button" className={side} aria-current={where.kind === "drives" || leftValue.startsWith("sd:")} onClick={() => goLeft("drives")}>
            <IconUsers size={16} className="shrink-0 text-ink-3" />
            {t("sharedDrives")}
          </button>
          <button type="button" className={side} aria-current={where.kind === "shared"} onClick={() => goLeft("shared")}>
            <IconShare size={16} className="shrink-0 text-ink-3" />
            {t("sharedWithMe")}
          </button>
        </nav>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
          {/* Wide: search, sort, refresh in a row. Phone: the place and the sort first, then search and refresh. */}
          <div className="flex items-center gap-2 max-sm:grid max-sm:grid-cols-[minmax(0,1fr)_auto_auto]">
            <select aria-label={t("where")} className={cx(selectAutoClass, "sm:hidden")} value={leftValue} onChange={(e) => goLeft(e.target.value)}>
              {def ? <option value="default">{t("jumpDefault")}</option> : null}
              {(roots?.recent.length ?? 0) > 0 ? <option value="recent">{t("recent")}</option> : null}
              <option value="my">{t("myDrive")}</option>
              <option value="drives">{t("sharedDrives")}</option>
              {roots?.sharedDrives.map((d) => (
                <option key={d.id} value={`sd:${d.id}`}>
                  {d.name}
                </option>
              ))}
              <option value="shared">{t("sharedWithMe")}</option>
              {leftValue === "other" ? <option value="other">{t("thisFolder")}</option> : null}
            </select>
            <div className="relative min-w-0 flex-1 max-sm:order-2 max-sm:col-span-2">
              <IconSearch size={16} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-ink-3" />
              <Input aria-label={t("searchLabel")} placeholder={t("search")} className="pl-8!" value={q} onChange={(e) => {
                setQ(e.target.value);
                if (e.target.value) return setSearching((s) => s ?? { everywhere: false });
                setSearching(null);
                if (here) void loadFolder(here);
              }} />
            </div>
            <select aria-label={t("sort")} className={cx(selectAutoClass, "max-sm:order-1 max-sm:col-span-2")} value={sort} onChange={(e) => (localStorage.setItem(SORT_KEY, e.target.value), setSort(e.target.value as "name" | "modified"))}>
              <option value="name">{t("byName")}</option>
              <option value="modified">{t("byModified")}</option>
            </select>
            <Tooltip content={t("refresh")}>
              <Button size="md" variant="ghost" aria-label={t("refresh")} className="max-sm:order-3 max-[767px]:size-11" onClick={() => (here ? void loadFolder(here, { fresh: true }) : void 0)}>
                <IconRefresh size={16} />
              </Button>
            </Tooltip>
          </div>
          {where.kind === "folder" && !searching ? (
            <ol aria-label={t("path")} className="flex flex-wrap items-center gap-x-0.5 text-sm text-ink-3">
              {where.trail.map((c, i) => (
                <li key={`${c.id}-${i}`} className="flex min-w-0 items-center gap-0.5">
                  {i > 0 ? <IconChevronRight size={12} aria-hidden /> : null}
                  <button type="button" className={cx("max-w-56 truncate rounded-xs px-1.5 py-0.5 transition-colors max-[767px]:min-h-9", i === where.trail.length - 1 ? "cursor-default font-medium text-ink" : "hover:bg-hover hover:text-ink")} aria-current={i === where.trail.length - 1 ? "location" : undefined} onClick={() => i < where.trail.length - 1 && go({ kind: "folder", trail: where.trail.slice(0, i + 1) })}>
                    {c.name}
                  </button>
                </li>
              ))}
            </ol>
          ) : searching ? (
            <div role="group" aria-label={t("searchWhere")} className="flex items-center gap-1 text-sm">
              {([false, true] as const).map((ev) => (
                <button key={String(ev)} type="button" aria-pressed={searching.everywhere === ev} className="rounded-sm px-2 py-1 text-ink-3 hover:bg-hover hover:text-ink aria-pressed:bg-active aria-pressed:font-medium aria-pressed:text-ink max-[767px]:min-h-11" onClick={() => setSearching({ everywhere: ev })}>
                  {ev ? t("searchAll") : t("thisFolder")}
                </button>
              ))}
            </div>
          ) : null}
          <div className="min-h-0 flex-1 overflow-auto rounded-md border border-line" role="list" aria-label={t("list")} aria-busy={busy}>
            {denied ? (
              <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
                <ServiceLogo id="google_drive" size={28} />
                <p className="text-sm text-ink">{denied.name}</p>
                <Button variant="primary" className="max-[767px]:h-11" onClick={() => window.open(`https://drive.google.com/drive/folders/${encodeURIComponent(denied.folderId)}`, "_blank", "noopener")}>
                  {t("askAccess")}
                </Button>
              </div>
            ) : blocked ? (
              <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
                <ServiceLogo id="google_drive" size={28} />
                <p className="text-sm text-ink-2">{problem!.code === "SCOPE_MISSING" ? t("viewingOff") : problem!.code === "NEEDS_RECONNECT" ? t("reconnectToUse") : t("connectToBrowse")}</p>
                <Button variant="primary" className="max-[767px]:h-11" onClick={() => (window.location.href = connectUrl(problem!.code === "NEEDS_RECONNECT" ? "connect" : "drive_view"))}>
                  {problem!.code === "SCOPE_MISSING" ? t("allowViewing") : problem!.code === "NEEDS_RECONNECT" ? t("reconnect") : t("connect")}
                </Button>
              </div>
            ) : rows === null ? (
              <SkeletonGroup className="flex flex-col">
                {[70, 52, 84, 60, 76, 48].map((w, i) => (
                  <div key={i} className="flex h-11 items-center gap-3 border-b border-line px-3 last:border-b-0 min-[768px]:h-10">
                    <Skeleton className="size-5" />
                    <Skeleton className="h-3" w={`${w}%`} />
                  </div>
                ))}
              </SkeletonGroup>
            ) : (
              <>
                {problem ? (
                  <div role="alert" className="flex items-center justify-between gap-3 border-b border-line bg-danger-soft px-3 py-2 text-sm text-danger-ink">
                    {problem.code === "GOOGLE_UNAVAILABLE" ? t("busy") : problem.error}
                    <Button size="sm" variant="ghost" className="max-[767px]:h-11" onClick={() => (here ? void loadFolder(here, { fresh: true }) : void 0)}>
                      {t("retry")}
                    </Button>
                  </div>
                ) : null}
                {rows.length === 0 && !problem ? <p className="p-6 text-center text-sm text-ink-3">{searching ? t("noMatches") : t("empty")}</p> : null}
                {rows.map((it, i) => (
                  <DriveRow key={`${it.id}-${i}`} it={it} mode={mode} onOpen={openItem} onSelect={pickRow} />
                ))}
                {next ? (
                  <div className="p-2 text-center">
                    <Button size="sm" variant="ghost" className="max-[767px]:h-11" disabled={busy} onClick={() => (here || where.kind === "shared") && void loadFolder(where.kind === "shared" ? { id: "shared", name: "", driveId: null } : here!, { cursor: next })}>
                      {t("showMore")}
                    </Button>
                  </div>
                ) : null}
              </>
            )}
          </div>
          {naming !== null ? (
            <form className="flex items-center gap-2" onSubmit={(e) => (e.preventDefault(), void makeFolder())}>
              <Input aria-label={t("newFolderName")} autoFocus placeholder={t("folderName")} value={naming} maxLength={255} onChange={(e) => setNaming(e.target.value)} onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), setNaming(null))} />
              <Button type="submit" variant="primary" className="max-[767px]:h-11">
                {t("create")}
              </Button>
            </form>
          ) : null}
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        {here && !searching && !denied ? (
          <Button variant="ghost" className="max-[767px]:h-11" onClick={() => setNaming("")}>
            <IconPlus size={14} />
            {t("newFolder")}
          </Button>
        ) : (
          <span />
        )}
        <div className="flex gap-2">
          <Button variant="secondary" className="max-[767px]:h-11" onClick={() => onOpenChange(false)}>
            {t("cancel")}
          </Button>
          {(mode === "folder" || mode === "any") && here && !searching && !denied ? (
            <Button variant="primary" className="max-[767px]:h-11" onClick={pickHere}>
              {t("selectFolder")}
            </Button>
          ) : null}
        </div>
      </div>
    </Dialog>
  );
}
