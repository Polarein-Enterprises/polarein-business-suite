"use client";

/*
 * 7.2 database page: header like a page (breadcrumbs, icon, title), then the view tabs, the toolbar and the
 * active view. Saved views (TB-4) live in database_views; the server runs the active one over every row
 * (src/server/views.ts) and sends the first rows per group. The URL holds which tab (?v=), the search (?q=)
 * and "Load more" counts (?more=<n>:<group>). Cell, column and view edits are optimistic (useOptimistic);
 * each goes through one server action. Cell and row-title writes, and changes made on other screens, load only this
 * view again (/api/databases/<id>/view), so the sidebar isn't rendered for them; column and row changes made here refresh the route.
 * The table itself (columns, column menu, cells) is views/TableView.tsx; other view types plug into VIEW_COMPONENTS.
 */
import type { Updating } from "@/server/table-work";
import { UpdatingNote } from "./UpdatingNote";
import { useTranslations } from "next-intl";
import type { LinkLevel } from "@/lib/access";
import { MeetingStrip, type StripRow } from "./MeetingStrip";
import { DropdownMenu as DM, Popover as RP } from "radix-ui";
import { motion } from "motion/react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Fragment, useCallback, useEffect, useId, useOptimistic, useRef, useState, useTransition, type ComponentType, type ReactNode } from "react";
import dynamic from "next/dynamic";
import { setFavorite, trashPage, updatePageMeta } from "@/server/actions";
import { useLiveTitle } from "@/lib/live-page";
import { wroteLocally } from "@/lib/local-writes";
import type { TableViewData } from "@/server/table-view-data";
import { updatePageOptions } from "@/server/page-tools";
import { recalculateAll, saveDbTemplate } from "@/server/database-actions";
import { enableDependencies, enableSubItems } from "@/server/relation-actions";
import { addRowFrom } from "@/server/template-actions";
import { filterDefaults } from "@/lib/row-templates";
import { createView, deleteView, duplicateView, moveView, previewView, setViewPersonal, updateView } from "@/server/view-actions";
import type { DateWindow, TableRow, ViewData, ViewTab } from "@/server/views";
import { tableChanged, useTableStream } from "@/components/editor/components/data";
import { Button, IconButton } from "@/components/ui/Button";
import { Dialog, DialogClose } from "@/components/ui/Dialog";
import { TeamspaceIcon } from "@/components/ui/TeamspaceIcon";
import { Field, Input } from "@/components/ui/Input";
import { MenuAt, useMenuAt } from "@/components/ui/MenuAt";
import { cx } from "@/components/ui/cx";
import type { GalleryEditor } from "@/components/editor/components/Gallery";
import { ReckonBadge, ReckonSlot } from "@/modules/reckon/ReckonBadge"; // Reckon: src/modules/reckon/README.md
import { UndoStatus, useUndo } from "@/components/ui/UndoStatus";
import { RepeatMenu } from "./RepeatMenu";
import { AddSourceDialog } from "@/components/calendar/AddSourceDialog";
import { TableHistoryPanel } from "@/components/page-tools/TableHistoryPanel";
import { IconBell, IconCalendar, IconClock, IconClose, IconLock, IconMore, IconPlus, IconRefresh, IconSearch, IconTable, IconTrash, IconUpload } from "@/components/ui/icons";
import { FavStar } from "@/components/page/FavStar";
import { useMotionTokens } from "@/lib/motion";
import type { Prop } from "@/lib/props/types";
import { parentItemProp } from "@/lib/views/apply";
import { readViewSpec, type ViewSpec, type ViewType } from "@/lib/views/spec";
import { SAVE_VIEW_LEVEL, sharedChanged, splitViewPatch } from "@/lib/views/draft";
import { CommentsButton } from "@/components/editor/CommentsButton";
import { PublicBanner, ShareButton } from "@/components/share/SharePopover";
import { SendHost } from "@/components/share/SendDialog";
import { atLeast, type Level } from "@/lib/access";
import { PageStats, crumbMeta, headerHoverRow } from "@/components/page-tools/PageStats";
import { PageModeProvider, PageModeToggle, usePageMode } from "@/components/page/PageMode";
import { itemClass, menuClass } from "./AddMenu";
import { NewRowButton } from "./BulkAddDialog";
import { ClientViewDialog } from "./ClientViewDialog";
import { FormsDialog } from "./FormBuilderDialog";
import { ImportSpreadsheetDialog } from "./ImportSpreadsheetDialog";
import { RowTemplatesDialog } from "./RowTemplates";
import type { Person } from "./cells";
import { FilterEditor } from "./toolbar/FilterEditor";
import { PhoneLayout } from "./toolbar/PhoneLayout";
import { ViewNotices } from "./toolbar/ViewNotices";
import { usePhoneList } from "./views/usePhoneList";
import { GroupEditor } from "./toolbar/GroupEditor";
import { PropertiesMenu } from "./toolbar/PropertiesMenu";
import { SortEditor } from "./toolbar/SortEditor";
import { ViewSettings } from "./toolbar/ViewSettings";
import { checkClass, dragList, moveItem, popClass, typeItem } from "./toolbar/styles";
import { TableView } from "./views/TableView";
import { BoardView } from "./views/BoardView";
import { CalendarView } from "./views/CalendarView";
import { ChartView } from "./views/ChartView";
import { GalleryView } from "./views/GalleryView";
import { ListView } from "./views/ListView";
import { NumberView } from "./views/NumberView";
import { TimelineView } from "./views/TimelineView";
import { WorkloadView } from "./views/WorkloadView";

// 7.9: loaded when first opened.
const AlertsDialog = dynamic(() => import("@/components/automations/alerts/AlertsDialog").then((m) => m.AlertsDialog), { ssr: false });

// The table page's own comments (page-level threads in its doc): the editor in comments-only mode.
const Editor = dynamic(() => import("@/components/page/Editor"), { ssr: false }) as ComponentType<{ pageId: string; userName: string; level?: Level; commentsOnly?: boolean; readOnly?: boolean; description?: boolean; onEditor?: (editor: GalleryEditor | null) => void }>;

type Crumb = { id: string; title: string; iconEmoji: string | null };
type Res = { ok: true } | { ok: false; error: string } | { ok: true; data: unknown };

/** What the shell holds optimistically: the table's columns and the active view's (cut) result. */
export type ViewState = { props: Prop[]; data: ViewData };
/** What every view component gets (VIEW_COMPONENTS). */
export type ViewProps = {
  databaseId: string;
  spec: ViewSpec;
  /** Changes the active view (saved unless the viewer can't). */
  setSpec: (patch: Partial<ViewSpec>) => void;
  state: ViewState;
  /** Optimistic change plus its server action; a failure rolls back and says why. */
  act: (f: (s: ViewState) => ViewState, call: () => Promise<Res>) => Promise<void>;
  mapRow: (id: string, f: (r: TableRow) => TableRow) => (s: ViewState) => ViewState;
  mapProp: (id: string, f: (p: Prop) => Prop) => (s: ViewState) => ViewState;
  people: Person[];
  /** Below Can edit: rows and columns are read-only. */
  readOnly: boolean;
  /** Database lock (pageOptions.dbLocked): columns and shared views can't change; rows still can. */
  dbLocked?: boolean;
  /** Pages ▸ options.showDescription: the body under the title (default on). */
  showDescription?: boolean;
  /** The view can't be saved by this viewer (a shared view below Can edit, or database locked). */
  specReadOnly: boolean;
  commentCounts: Record<string, number>;
  /** My access and name, for the row comment popup (omitted: edit, or view when read-only). */
  level?: Level;
  userName?: string;
  /** Rows made from a meeting action item: row id to meeting id (7.3), for the "From meeting" mark in table cells. */
  meetingOrigins?: Record<string, string>;
  newRow: (templateId?: string | null, values?: Record<string, unknown>) => void;
  adding: boolean;
  /** "Load more" for a group path (groupPath in src/lib/views/apply.ts) that shows `have` rows. */
  loadMore: (path: string, have: number) => void;
  /** Calendar and timeline (M4): asks the server for the rows of these days. */
  setWindow?: (w: DateWindow) => void;
  /** The toolbar search (views that load their own rows, like Workload, apply it themselves). */
  search?: string;
  /** The page's toast (UndoStatus): a message, with Undo when `undo` is given. Views without one show their own. */
  toast?: (text: string, undo?: () => void) => void;
};

/** M6: folds the {id, computed} rows a write returns (setCell, setRelationLinks) into the view's rows. */
export const mergeComputed =
  (r: Res) =>
  (s: ViewState): ViewState => {
    const rows = r.ok && "data" in r ? (r.data as { rows?: { id: string; computed: Record<string, unknown> }[] } | null)?.rows : undefined;
    if (!Array.isArray(rows) || !rows.length) return s;
    const by = new Map(rows.map((x) => [x.id, x.computed]));
    const fix = (list: TableRow[]) => list.map((row) => (by.has(row.id) ? { ...row, computed: { ...row.computed, ...by.get(row.id) } } : row));
    return { ...s, data: { ...s.data, groups: s.data.groups.map((g) => ({ ...g, rows: fix(g.rows), sub: g.sub?.map((x) => ({ ...x, rows: fix(x.rows) })) })) } };
  };

/** View types with a component. Every ViewType in §3.4 is implemented here. */
const VIEW_COMPONENTS: Partial<Record<ViewType, ComponentType<ViewProps>>> = {
  table: TableView,
  board: BoardView,
  list: ListView,
  gallery: GalleryView,
  calendar: CalendarView,
  timeline: TimelineView,
  chart: ChartView,
  number: NumberView,
  workload: WorkloadView,
};
const TYPE_NAME: Record<ViewType, string> = { table: "Table", board: "Board", list: "List", gallery: "Gallery", calendar: "Calendar", timeline: "Timeline", chart: "Chart", number: "Number", workload: "Workload" };
const EMOJIS = "📄 📝 📌 📁 🗂️ 📊 📈 📅 🗓️ ✅ ☑️ 🎯 🚀 💡 🔥 ⭐ 🏢 👥 🤝 💬 📞 🧾 💰 🛠️ ⚙️ 🔒 🧪 🎨 🧭 📦 🚚 📣".split(" ");

type Shown = Omit<TableViewData, "search" | "sidebarRows" | "meetingStrip"> & { meetingStrip: StripRow[] };

function DatabaseViewInner({
  page,
  home,
  crumbs,
  isFavorite,
  props: serverProps,
  people: serverPeople,
  views: serverViews,
  activeId: serverActiveId,
  data: serverData,
  search = "",
  note = null,
  level = "edit",
  publicLink = null,
  userName = "",
  dbLocked = false,
  showDescription = true,
  fullWidth = false,
  commentCounts: serverComments = {},
  meetingOrigins: serverOrigins = {},
  exportOff = false,
  meetingStrip: serverStrip = [],
  updating: serverUpdating = false,
  alerts = false,
  sidebarRows = "[]",
}: {
  page: { id: string; title: string; iconEmoji: string | null };
  home: { name: string; iconEmoji: string | null; iconUrl?: string | null; href: string };
  crumbs: Crumb[];
  isFavorite: boolean;
  props: Prop[];
  people: Person[];
  /** The table's tabs (shared plus my personal ones); never empty. */
  views: ViewTab[];
  /** The tab shown; null is the unsaved default tab. */
  activeId: string | null;
  /** The active view run on the server. */
  data: ViewData;
  search?: string;
  /** A template's callout above the table (the salary template's privacy line). */
  note?: string | null;
  /** My access (7.6): below edit the table is read-only; rows still open and take comments. */
  level?: Level;
  publicLink?: LinkLevel | null;
  userName?: string;
  dbLocked?: boolean;
  showDescription?: boolean;
  /** Pages ▸ options.width === "full": the table uses the whole window instead of the 1244 px column. */
  fullWidth?: boolean;
  /** Open comment threads per row (rows are pages; their comments live in the row's doc). */
  commentCounts?: Record<string, number>;
  meetingOrigins?: Record<string, string>;
  /** 7.3: today's rows made from meeting action items (the pinned strip above the tabs). */
  meetingStrip?: StripRow[];
  /** A change to a whole column of a big table is still being written (table-work.ts). */
  /** A big table's unfinished change (table-work.ts). */
  updating?: Updating;
  /** Export is limited to owners and admins (Settings ▸ Security) and I'm neither. */
  exportOff?: boolean;
  /** This table's rows that my sidebar names, as the page rendered them (table-view-data.ts). */
  sidebarRows?: string;
  /** 7.9: offer the table's Alerts (not to clients). */
  alerts?: boolean;
}) {
  const router = useRouter();
  const tr = useTranslations("database.page");
  const vt = useTranslations("database.viewType");
  const toast = useUndo(6000);
  const pathname = usePathname();
  const params = useSearchParams();
  // What the page rendered, or what this view has loaded since (a newer page replaces it).
  const [fresh, setFresh] = useState<{ of: ViewData; v: Shown } | null>(null);
  const rendered: Shown = { props: serverProps, people: serverPeople, views: serverViews, activeId: serverActiveId, data: serverData, commentCounts: serverComments, meetingOrigins: serverOrigins, meetingStrip: serverStrip, updating: serverUpdating };
  const { props, people, views, activeId, data, commentCounts, meetingOrigins, meetingStrip, updating } = fresh?.of === serverData ? fresh.v : rendered;
  const now = useRef({ data: serverData, query: "", level, rendered });
  now.current = { data: serverData, query: params.toString(), level, rendered };
  const seenSidebar = useRef(sidebarRows);
  useEffect(() => void (seenSidebar.current = sidebarRows), [sidebarRows]);
  const writes = useRef(0);
  const loading = useRef({ busy: false, again: false, timer: 0 });
  const reload = useCallback(async () => {
    const l = loading.current;
    if (l.busy) return void (l.again = true);
    l.busy = true;
    try {
      do {
        l.again = false;
        const { data: of, query, level: had } = now.current;
        const n = writes.current;
        const res = await fetch(`/api/databases/${page.id}/view?${query}`, { cache: "no-store" });
        const v = res.ok && res.headers.get("content-type")?.includes("json") ? ((await res.json()) as TableViewData & { level: Level }) : null;
        // Gone, or my access changed: the whole page says what there is now.
        if (!v || v.level !== had) return router.refresh();
        if (writes.current !== n || now.current.data !== of || now.current.query !== query) l.again = true;
        else {
          if (v.sidebarRows !== seenSidebar.current) {
            seenSidebar.current = v.sidebarRows; // a row named in Favorites or Recent changed
            router.refresh();
          }
          setFresh({ of, v });
        }
      } while (l.again);
    } catch {
      // Offline: the next ping or navigation brings it.
    } finally {
      l.busy = false;
    }
  }, [page.id, router]);
  // Writes land in bursts (a cell, then its ping): one load for them.
  const reloadSoon = useCallback(() => {
    window.clearTimeout(loading.current.timer);
    loading.current.timer = window.setTimeout(() => void reload(), 200);
  }, [reload]);
  useEffect(() => () => window.clearTimeout(loading.current.timer), []);
  useTableStream(page.id, reloadSoon); // 7.2.15: a change on any screen re-runs this view
  const { editing } = usePageMode();
  const lvlRo = !atLeast(level, "edit");
  const ro = lvlRo || !editing; // Present is read-only like a view-only share (PageMode.tsx)
  const [locked, setLocked] = useState(dbLocked);
  const [alertsOpen, setAlertsOpen] = useState(false);
  // The description is the page's own body (its Yjs doc) under the title: shown in Edit (with a placeholder when empty), and in
  // Present only when it has something in it. `descEmpty` stays null until the doc has synced, so Present never flashes a gap.
  const [showDesc, setShowDesc] = useState(showDescription);
  const [wide, setWide] = useState(fullWidth);
  const [descEditor, setDescEditor] = useState<GalleryEditor | null>(null);
  const [descEmpty, setDescEmpty] = useState<boolean | null>(null);
  useEffect(() => {
    if (!descEditor) return setDescEmpty(null);
    const check = () => setDescEmpty(descEditor.document.every((b) => (b.type as string) === "reckon" /* shows under the grid */ || b.type === "paragraph" && !(Array.isArray(b.content) && b.content.length) && !b.children?.length));
    check();
    return descEditor.onChange?.(check) ?? undefined;
  }, [descEditor]);
  const descVisible = showDesc && (ro ? descEmpty === false : descEmpty !== null);
  const active = views.find((v) => v.id === activeId) ?? views[0];
  // In Present nothing is saved: Filter, Sort and the like change a temporary view (the Reset chip clears it).
  const specReadOnly = !editing || ((lvlRo || locked) && !active.personal);
  const tabKey = `${active.id ?? "default"}:${views.indexOf(active)}`;
  // M9: a viewer's temporary view keeps only its spec; its rows are re-run (below) whenever the server data, the search,
  // Load more or the calendar window change, so they never go stale.
  // `base`: the saved view the draft started from, so Save can tell that someone else saved meanwhile.
  const [temp, setTemp] = useState<{ tabKey: string; spec: ViewSpec; base?: ViewSpec } | null>(null);
  const [tempData, setTempData] = useState<ViewData | null>(null);
  const tempOn = temp?.tabKey === tabKey;
  const effectiveSpecBase = tempOn ? temp.spec : active.spec;
  const effectiveData = tempOn && tempData ? tempData : data;
  const query = params.toString();
  useEffect(() => {
    if (!tempOn) return setTempData(null);
    let live = true;
    const q = new URLSearchParams(query);
    const shown = Object.fromEntries(q.getAll("more").flatMap((m) => (m.indexOf(":") > 0 ? [[m.slice(m.indexOf(":") + 1), Number(m.slice(0, m.indexOf(":"))) || 0]] : [])));
    const from = q.get("from");
    const to = q.get("to");
    void previewView(page.id, temp.spec, { search, shown, window: from && to ? { start: from, end: to } : undefined }).then((r) => {
      if (!live) return;
      if (r.ok) setTempData(r.data);
      else toast.show(r.error);
    });
    return () => {
      live = false;
    };
  }, [tempOn, temp, data, search, query, page.id]);
  const [state, update] = useOptimistic<ViewState, (s: ViewState) => ViewState>({ props, data: effectiveData }, (s, f) => f(s));
  const [spec, patchSpec] = useOptimistic<ViewSpec, Partial<ViewSpec>>(effectiveSpecBase, (s, p) => ({ ...s, ...p }));
  const [, start] = useTransition();
  const [adding, startAdd] = useTransition();
  const [focusRow, setFocusRow] = useState<string | null>(null);
  /** 7.2.18: the row just made by New (any entry point), so its Repeat control is offered at creation. Same RepeatMenu as the row page. */
  const [justAdded, setJustAdded] = useState<string | null>(null);

  const act: ViewProps["act"] = (f, call) =>
    new Promise<void>((resolve) =>
      start(async () => {
        update(f);
        const r = await call();
        // A write that left the app unrendered: fold it into what this view holds, then load the view again.
        const local = r.ok ? Boolean((r as { data?: { local?: boolean } }).data?.local) : Boolean((r as { local?: boolean }).local);
        if (local) {
          writes.current++;
          wroteLocally(() => router.refresh());
          if (r.ok) {
            const fold = mergeComputed(r);
            // In a transition, so it lands together with the end of the optimistic step.
            start(() => {
              setFresh((prev) => {
                const of = now.current.data;
                const cur = prev?.of === of ? prev.v : now.current.rendered;
                return { of, v: { ...cur, ...fold(f({ props: cur.props, data: cur.data })) } };
              });
              setTempData((d) => d && fold(f({ props, data: d })).data);
            });
          }
          reloadSoon();
        }
        if (!r.ok) toast.show(r.error);
        else {
          update(mergeComputed(r));
          // Form-made rows show "Form: <name>" in Created by, added on the server at load; a new Created by column needs a fresh load.
          if (!props.some((x) => x.type === "created_by") && f({ props, data: effectiveData }).props.some((x) => x.type === "created_by")) router.refresh();
        }
        resolve();
      }),
    );
  const mapRow: ViewProps["mapRow"] = (id, f) => (s) => {
    const fix = (rows: TableRow[]) => rows.map((r) => (r.id === id ? f(r) : r));
    return { ...s, data: { ...s.data, groups: s.data.groups.map((g) => ({ ...g, rows: fix(g.rows), sub: g.sub?.map((x) => ({ ...x, rows: fix(x.rows) })) })) } };
  };
  const mapProp: ViewProps["mapProp"] = (id, f) => (s) => ({ ...s, props: s.props.map((p) => (p.id === id ? f(p) : p)) });

  const setParams = (fn: (q: URLSearchParams) => void) => {
    const q = new URLSearchParams(params);
    fn(q);
    const s = q.toString();
    router.replace(s ? `${pathname}?${s}` : pathname, { scroll: false });
  };
  /** TB-3 logic 11: filter, sort, group, fields and layout wait in `temp` for Save; the rest is stored at once. */
  const setSpec = (patch: Partial<ViewSpec>) => {
    if (specReadOnly) return setTemp({ tabKey, spec: { ...spec, ...patch } });
    const { next, save } = splitViewPatch(active.spec, spec, patch);
    setTemp(sharedChanged(save ?? active.spec, next) ? { tabKey, spec: next, base: tempOn ? temp.base : active.spec } : null);
    if (!save) return;
    start(async () => {
      patchSpec(patch);
      const r = await updateView(page.id, active.id, { spec: save, base: active.spec });
      if (!r.ok) toast.show(r.error);
      // The default tab just became a saved view: its unsaved changes move with it.
      else if (active.id === null) setTemp((t) => t && { ...t, tabKey: `${r.data}:0` });
    });
  };
  const maySave = !specReadOnly && (active.personal || atLeast(level, SAVE_VIEW_LEVEL));
  const saveDraft = () =>
    start(async () => {
      // Cleaned first: a column deleted since the draft began must not block the save (stored conditions on it stay).
      const r = await updateView(page.id, active.id, { spec: readViewSpec(temp!.spec, props), base: temp!.base ?? active.spec });
      if (r.ok) return setTemp(null);
      toast.show(r.error);
      // Someone else saved meanwhile: show the draft over their version, so Save again is a choice made knowing it.
      setTemp((t) => t && { ...t, base: undefined });
      router.refresh();
    });
  // TB-4: any quick (unsaved) filter becomes a view only I see, in one click.
  const saveAsMine = () =>
    start(async () => {
      const r = await createView(page.id, { name: tr("myViewName", { name: active.name }).slice(0, 100), type: temp!.spec.type, personal: true, spec: readViewSpec(temp!.spec, props) });
      if (!r.ok) return toast.show(r.error);
      setTemp(null);
      setParams((q) => (q.delete("more"), q.set("v", r.data as string)));
    });
  const removeBroken = () => start(async () => void (await updateView(page.id, active.id, { spec: active.spec, base: active.spec, dropBroken: true }).then((r) => !r.ok && toast.show(r.error))));
  const phoneList = usePhoneList(active.id ?? page.id);
  const loadMore = (path: string, have: number) =>
    setParams((q) => {
      const rest = q.getAll("more").filter((m) => m.slice(m.indexOf(":") + 1) !== path);
      q.delete("more");
      [...rest, `${have + spec.loadLimit}:${path}`].forEach((m) => q.append("more", m));
    });

  const setWindow = (w: DateWindow) =>
    setParams((q) => {
      q.set("from", w.start);
      q.set("to", w.end);
    });

  useEffect(() => {
    if (!focusRow) return;
    const el = document.querySelector<HTMLInputElement>(`[data-row-title="${focusRow}"]`);
    if (el) {
      el.focus();
      setFocusRow(null);
    }
  }, [focusRow, state.data]);

  const newRow = (templateId?: string | null, values?: Record<string, unknown>) =>
    startAdd(async () => {
      const r = await addRowFrom(page.id, { viewId: active.id, templateId, values: { ...filterDefaults(spec.filter, state.props), ...values } });
      if (r.ok) (setFocusRow(r.data), setJustAdded(r.data));
      else toast.show(r.error);
    });

  // L1: found by the marker createSelfRelationPair stores; tables from before it fall back to the column name.
  const hasSubItems = Boolean(parentItemProp(state.props, page.id));
  const hasDeps = state.props.some((p) => p.type === "relation" && p.config?.relation?.databaseId === page.id && (p.config.relation.blockedBy || /block/i.test(p.name)));

  const asList = spec.type === "table" && phoneList.list;
  const View = asList ? ListView : (VIEW_COMPONENTS[spec.type] ?? TableView);

  // data-db-page: the table grid runs to the window's bottom (TableView). For tables the negative margin takes back main's bottom padding
  // (Shell.tsx: 48px; phones 96px less the 57px bottom bar), so the page doesn't scroll past the grid.
  return (
    <article data-db-page data-page-width={wide ? "full" : undefined} className={cx("flex flex-col gap-4 max-sm:gap-3", View === TableView && "min-[768px]:-mb-12 max-[767px]:-mb-[39px]")}>
      <Header
        page={page}
        home={home}
        crumbs={crumbs}
        isFavorite={isFavorite}
        props={state.props}
        readOnly={ro}
        canShowOnCalendar={atLeast(level, "full")}
        locked={locked}
        hasSubItems={hasSubItems}
        hasDeps={hasDeps}
        exportOff={exportOff}
        onAlerts={alerts ? () => setAlertsOpen(true) : undefined}
        onToggleLock={() => {
          const next = !locked;
          setLocked(next);
          start(async () => {
            const r = await updatePageOptions(page.id, { dbLocked: next });
            if (!r.ok) {
              setLocked(!next);
              toast.show(r.error);
            }
          });
        }}
        onEnableSubItems={() => start(async () => void (await enableSubItems(page.id).then((r) => !r.ok && toast.show(r.error))))}
        onEnableDeps={() => start(async () => void (await enableDependencies(page.id).then((r) => !r.ok && toast.show(r.error))))}
        onRecalculate={state.props.some((p) => p.type === "formula" || p.type === "rollup") ? () => start(async () => void (await recalculateAll(page.id).then((r) => (r.ok ? router.refresh() : toast.show(r.error))))) : undefined}
        hoverActions={
          descVisible && descEmpty ? (
            <Button variant="ghost" size="sm" className="text-ink-3! hover:text-ink!" onClick={() => document.querySelector<HTMLElement>(".pbs-desc .bn-editor")?.focus()}>
              {tr("addDescription")}
            </Button>
          ) : null
        }
        actions={
          <>
            {locked ? <span className="mr-1 flex items-center gap-1 text-sm text-ink-3"><IconLock size={13} /> {tr("locked")}</span> : null}
            {lvlRo ? <span className="mr-1 text-sm text-ink-3">{level === "comment" ? tr("canComment") : tr("viewOnly")}</span> : null}
            {lvlRo ? null : <PageStats pageId={page.id} mountPanel className={crumbMeta} />}
            <PageModeToggle />
            <ShareButton pageId={page.id} />
            <SendHost pageId={page.id} />
            <CommentsButton />
          </>
        }
      />
      <PublicBanner level={publicLink} />
      {alertsOpen ? <AlertsDialog tableId={page.id} props={state.props} people={people} views={views.flatMap((v) => (v.id ? [{ id: v.id, name: v.name, personal: v.personal }] : []))} activeViewId={active.id} open onOpenChange={setAlertsOpen} /> : null}
      {/* BlockNote's own empty-line hint is hidden while the description is empty: the placeholder below replaces it. */}
      <div data-empty={descEmpty || undefined} className={cx(
          "pbs-desc relative [&[data-empty]_.bn-block-content::after]:![content:none]",
          descVisible && descEmpty === false && "-mt-2",
          !descVisible && "-mt-4 max-sm:-mt-3",
          // Loading or empty: no height (no skeleton, no empty line) until it has the caret. Add description, in the hover
          // row above the title, puts the caret there.
          descEmpty === null ? "h-0 overflow-hidden" : descVisible && descEmpty && "[&:not(:focus-within)]:-mt-4 max-sm:[&:not(:focus-within)]:-mt-3 [&:not(:focus-within)]:h-0 [&:not(:focus-within)]:overflow-hidden",
        )}>
        <Editor pageId={page.id} userName={userName} level={level} readOnly={ro} commentsOnly={!descVisible} description onEditor={setDescEditor} />
        {!ro && descEmpty ? <span aria-hidden className="pointer-events-none absolute top-[3px] left-0 text-ink-4" style={{ fontSize: "var(--editor-fs)", lineHeight: "var(--lh-editor, 1.625)" }}>{tr("descriptionPlaceholder")}</span> : null}
      </div>
      {note ? <p className="rounded-md bg-surface px-3 py-2 text-sm text-ink-2">{note}</p> : null}

      {updating ? <UpdatingNote tableId={page.id} update={updating} canRetry={!ro} className="rounded-md bg-surface px-3 py-2 text-ink-2" /> : null}
      <MeetingStrip rows={meetingStrip} />
      <div className="flex flex-col">
        {/* When the content area is 1100px or wider (a 1440px window with the sidebar open) the tabs and the tools share one row; the tabs scroll sideways when there are many. */}
        <div className="flex min-h-10 flex-wrap items-center gap-x-2 border-b border-line @min-[1100px]:flex-nowrap">
          <div className="contents @min-[1100px]:block @min-[1100px]:min-w-0 @min-[1100px]:flex-1 @min-[1100px]:[&_[role=tablist]]:flex-nowrap @min-[1100px]:[&_[role=tablist]]:overflow-x-auto">
          <ViewTabs
            views={views}
            active={active}
            canEdit={!ro}
            onPick={(id) =>
              setParams((q) => {
                q.delete("more");
                if (id) q.set("v", id);
                else q.delete("v");
              })
            }
            onMove={(list, id, to) => {
              if (!id) return;
              const before = list[to - 1]?.id ?? null;
              const after = list[to + 1]?.id ?? null;
              start(async () => void (await moveView(id, before, after)));
            }}
            onRename={(id, name) => start(async () => void (await updateView(page.id, id, { name }).then((r) => !r.ok && toast.show(r.error))))}
            onDuplicate={(id) =>
              start(async () => {
                const r = await duplicateView(id);
                if (!r.ok) return toast.show(r.error);
                setParams((q) => (q.delete("more"), q.set("v", r.data as string)));
              })
            }
            onDelete={(id) =>
              start(async () => {
                const r = await deleteView(id);
                if (!r.ok) return toast.show(r.error);
                setParams((q) => (q.delete("more"), q.delete("v")));
              })
            }
            onCreate={(type, personal, name) =>
              start(async () => {
                const r = await createView(page.id, { name: name || TYPE_NAME[type], type, personal });
                if (!r.ok) return toast.show(r.error);
                setParams((q) => (q.delete("more"), q.set("v", r.data)));
              })
            }
          />
          </div>
          {/* Phones: the tools scroll sideways in their own strip; New stays pinned at the end. */}
          <span className="ml-auto flex flex-wrap items-center gap-0.5 py-1 max-sm:ml-0 max-sm:w-full max-sm:flex-nowrap max-sm:pt-0 @min-[1100px]:shrink-0 @min-[1100px]:flex-nowrap">
          <span className="pbs-scroll-fade [scrollbar-width:none] flex flex-wrap items-center gap-0.5 max-sm:min-w-0 max-sm:flex-1 max-sm:flex-nowrap max-sm:overflow-x-auto max-sm:overscroll-x-contain @min-[1100px]:flex-nowrap">
            <SearchBox initial={search} onSearch={(s) => setParams((q) => (q.delete("more"), s ? q.set("q", s) : q.delete("q")))} />
            <FilterEditor partHidden={active.hiddenFilter} props={state.props} people={people} filter={spec.filter} onChange={(filter) => setSpec({ filter })} />
            <SortEditor props={state.props} sorts={spec.sorts} onChange={(sorts) => setSpec({ sorts })} />
            <GroupEditor props={state.props} group={spec.group} subGroup={spec.subGroup} onChange={(group, subGroup) => setSpec({ group, subGroup })} />
            <PropertiesMenu props={state.props} value={spec.props} onChange={(p) => setSpec({ props: p })} disabled={specReadOnly} />
            <span data-edit-only className="inline-flex">
            <ViewSettings
              key={active.id ?? "default"}
              name={active.name}
              spec={spec}
              personal={active.personal}
              saved={active.id !== null}
              canShare={!ro}
              props={state.props}
              people={people}
              hasSubItems={hasSubItems}
              disabled={specReadOnly}
              showDescription={showDesc}
              fullWidth={wide}
              onFullWidth={(on) => {
                setWide(on);
                start(async () => {
                  const r = await updatePageOptions(page.id, { width: on ? "full" : null });
                  if (!r.ok) {
                    setWide(!on);
                    toast.show(r.error);
                  }
                });
              }}
              onShowDescription={(on) => {
                setShowDesc(on);
                start(async () => {
                  const r = await updatePageOptions(page.id, { showDescription: on });
                  if (!r.ok) {
                    setShowDesc(!on);
                    toast.show(r.error);
                  }
                });
              }}
              onRename={(name) => start(async () => void (await updateView(page.id, active.id, { name }).then((r) => !r.ok && toast.show(r.error))))}
              onSpec={setSpec}
              onPersonal={(personal) => active.id && start(async () => void (await setViewPersonal(active.id!, personal).then((r) => !r.ok && toast.show(r.error))))}
            />
            </span>
            {lvlRo ? null : <span data-edit-only className="inline-flex"><FormsDialog databaseId={page.id} props={state.props} readOnly={ro} /></span>}
            {active.id && !active.personal && atLeast(level, "full") ? <span data-edit-only className="inline-flex"><ClientViewDialog viewId={active.id} /></span> : null}
          </span>
            {lvlRo ? null : <span data-edit-only className="inline-flex"><NewRowButton databaseId={page.id} viewId={active.id} viewDefaultId={spec.defaultTemplateId ?? null} onNew={newRow} disabled={adding} canManageTemplates={!locked} /></span>}
          </span>
        </div>
        {VIEW_COMPONENTS[spec.type] ? null : <p className="border-b border-line py-2 text-sm text-ink-3">{tr("notBuilt", { type: vt(spec.type) })}</p>}

        <ViewNotices blocked={active.clientsSeeNothing} unsaved={tempOn} onReset={() => setTemp(null)} onSave={maySave ? saveDraft : undefined} onSaveMine={(editing || lvlRo) && tempOn && JSON.stringify(temp.spec.filter) !== JSON.stringify(active.spec.filter) ? saveAsMine : undefined} broken={active.broken} onRemoveBroken={maySave ? removeBroken : undefined} />
        {spec.type === "table" && phoneList.phone ? <PhoneLayout list={asList} onGrid={phoneList.setGrid} /> : null}

        <View
          {...(asList ? { phoneTable: true } : null)}
          databaseId={page.id}
          spec={spec}
          setSpec={setSpec}
          state={state}
          act={act}
          mapRow={mapRow}
          mapProp={mapProp}
          people={people}
          readOnly={ro}
          dbLocked={locked}
          specReadOnly={specReadOnly}
          commentCounts={commentCounts}
          level={level}
          userName={userName}
          meetingOrigins={meetingOrigins}
          newRow={newRow}
          adding={adding}
          loadMore={loadMore}
          setWindow={setWindow}
          search={search}
          toast={toast.show}
        />
        <p className="num pt-2 text-xs text-ink-3">
          {state.data.total === state.data.all ? tr("rowsAll", { count: state.data.all }) : tr("rowsSome", { total: String(state.data.total), all: String(state.data.all) })}
        </p>
      </div>
      <ReckonSlot tableId={page.id} />
      {ro ? null : <RowTemplatesDialog
          databaseId={page.id}
          viewId={active.id}
          viewName={active.name}
          props={state.props}
          people={people}
          viewDefaultId={spec.defaultTemplateId ?? null}
          onViewDefault={specReadOnly ? undefined : (id) => setSpec({ defaultTemplateId: id })}
        />}
      {justAdded && !ro ? (
        <div className="flex items-center gap-1 self-start rounded-md border border-line px-2 py-1 text-sm text-ink-3">
          {tr("newRow")}
          <RepeatMenu key={justAdded} rowId={justAdded} />
          <IconButton size="sm" label={tr("dismiss")} icon={<IconClose size={14} />} onClick={() => setJustAdded(null)} />
        </div>
      ) : null}
      <UndoStatus status={toast.status} toast />
    </article>
  );
}

/* ---------- view tabs: pick, drag to reorder, add (table, board…; shared or personal) ---------- */

export function ViewTabs({
  views,
  active,
  canEdit,
  onPick,
  onMove,
  onCreate,
  onRename,
  onDuplicate,
  onDelete,
  allowPersonal = true,
}: {
  views: ViewTab[];
  active: ViewTab;
  canEdit: boolean;
  onPick: (id: string | null) => void;
  onMove: (list: ViewTab[], id: string | null, to: number) => void;
  /** name: what the person typed in the Add a view popover, else empty. */
  onCreate: (type: ViewType, personal: boolean, name: string) => void;
  /** With these, the picked tab gets a ⋯ menu (rename, duplicate, delete); double-click renames too. */
  onRename?: (id: string, name: string) => void;
  onDuplicate?: (id: string) => void;
  onDelete?: (id: string) => void;
  /** Inline tables have no personal views. */
  allowPersonal?: boolean;
}) {
  const tr = useTranslations("database.page");
  const vt = useTranslations("database.viewType");
  const [list, setList] = useState(views);
  const [renaming, setRenaming] = useState<string | null>(null);
  const hasMenu = Boolean(onRename || onDuplicate || onDelete);
  const menuFor = (v: ViewTab) => hasMenu && (canEdit || v.personal); // a personal view is its owner's to change at any level
  useEffect(() => setList(views), [views]);
  const [personal, setPersonal] = useState(false); // view-only people always make personal views (below)
  const [newName, setNewName] = useState(""); // Notion-style: name the view while adding it; blank uses the layout's name
  const rc = useMenuAt<ViewTab>(); // right-click on any tab opens the ⋯ menu's items for that tab
  const tabItems = (v: ViewTab) => (
    <>
      {onRename ? (
        <DM.Item className={itemClass} onSelect={() => setRenaming(v.id)}>
          {tr("rename")}
        </DM.Item>
      ) : null}
      {onDuplicate ? (
        <DM.Item className={itemClass} onSelect={() => v.id && onDuplicate(v.id)}>
          {tr("duplicate")}
        </DM.Item>
      ) : null}
      {onDelete && (v.personal || list.filter((x) => !x.personal && x.id).length > 1) ? (
        <DM.Item className={cx(itemClass, "text-danger-ink")} onSelect={() => v.id && onDelete(v.id)}>
          <IconTrash size={14} /> {tr("delete")}
        </DM.Item>
      ) : null}
    </>
  );
  const group = useId();
  const { move } = useMotionTokens();
  return (
    <div className="flex min-w-0 items-center gap-1 max-sm:w-full">
    {/* Where the strip scrolls sideways (phones, and beside the tools on one row) its cut end fades; no scrollbar under the tabs, and the mask leaves the picked tab's underline whole. */}
    <div role="tablist" aria-label={tr("views")} className="pbs-scroll-fade [mask-clip:no-clip] [scrollbar-width:none] flex min-w-0 flex-wrap items-center gap-1 max-sm:flex-nowrap max-sm:overflow-x-auto max-sm:overscroll-x-contain">
      {list.map((v, i) => {
        const d = dragList(i, list.length, (from, to) => {
          const next = moveItem(list, from, to);
          setList(next);
          onMove(next, list[from].id, to);
        });
        const on = v.id === active.id;
        const editing = renaming === v.id && v.id !== null;
        const label = (
          <span className={cx("flex h-7 items-center gap-1.5 rounded-sm px-2 transition-colors group-hover/tab:bg-hover", on && menuFor(v) && v.id && "pr-7")}>
            <IconTable size={14} className={on ? "text-ink-2" : "text-ink-4"} />
            {editing ? (
              <input
                autoFocus
                defaultValue={v.name}
                aria-label={tr("viewName")}
                maxLength={100}
                onClick={(e) => e.stopPropagation()}
                onFocus={(e) => e.currentTarget.select()}
                onBlur={(e) => {
                  const n = e.currentTarget.value.trim();
                  setRenaming(null);
                  if (n && n !== v.name && v.id) onRename?.(v.id, n);
                }}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === "Enter") e.currentTarget.blur();
                  if (e.key === "Escape") {
                    e.currentTarget.value = v.name;
                    e.currentTarget.blur();
                  }
                }}
                className="h-6 w-32 rounded-xs border border-line-input bg-surface px-1 text-sm text-ink outline-none"
              />
            ) : (
              <span className="max-w-40 truncate" onDoubleClick={() => menuFor(v) && onRename && v.id && setRenaming(v.id)}>
                {v.name}
              </span>
            )}
            {v.personal ? <IconLock size={12} className="text-ink-4" aria-label={tr("personalView")} /> : null}
          </span>
        );
        return (
          <span key={v.id ?? "default"} className="relative flex shrink-0">
          <button
            type="button"
            role="tab"
            aria-selected={on}
            data-drag-row
            onClick={() => onPick(v.id)}
            onContextMenu={menuFor(v) && v.id && !editing ? (e) => rc.open(e, v) : undefined}
            {...(v.id && !editing && (canEdit || v.personal) ? { ...d.row, draggable: true, onDragStart: d.grip.onDragStart } : {})}
            className={cx(
              "group/tab relative -mb-px flex h-10 shrink-0 items-center border-b-2 border-transparent text-sm outline-none max-sm:h-11 focus-visible:[&>span:first-child]:outline-1 focus-visible:[&>span:first-child]:outline-(--accent-mark)",
              on ? "font-medium text-ink" : "text-ink-3 hover:text-ink-2",
            )}
          >
            {label}
            {/* The active underline glides to the picked tab (layout spring; instant under reduced motion). */}
            {on ? <motion.span layoutId={`view-tab-${group}`} transition={move.layout} aria-hidden className="absolute inset-x-0 -bottom-0.5 h-0.5 bg-accent" /> : null}
          </button>
          {on && menuFor(v) && v.id && !editing ? (
            <DM.Root modal={false}>
              <DM.Trigger asChild>
                <button type="button" aria-label={tr("actionsFor", { name: v.name })} className="absolute right-1 top-1/2 flex size-5 -translate-y-1/2 items-center justify-center rounded-xs text-ink-3 hover:bg-hover hover:text-ink">
                  <IconMore size={13} />
                </button>
              </DM.Trigger>
              <DM.Portal>
                <DM.Content align="start" sideOffset={4} className={menuClass}>
                  {tabItems(v)}
                </DM.Content>
              </DM.Portal>
            </DM.Root>
          ) : null}
          </span>
        );
      })}
      <MenuAt at={rc.at} close={rc.close}>
        {rc.at ? tabItems(rc.at.data) : null}
      </MenuAt>
    </div>
      <RP.Root onOpenChange={(o) => o && setNewName("")}>
        <span data-edit-only className="inline-flex">
        <RP.Trigger asChild>
          <IconButton label={tr("addView")} icon={<IconPlus size={14} />} size="sm" />
        </RP.Trigger>
        </span>
        <RP.Portal>
          <RP.Content align="start" sideOffset={4} collisionPadding={12} className={popClass}>
            <Input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder={tr("viewName")} aria-label={tr("viewName")} maxLength={100} autoFocus />
            <div className="grid grid-cols-2">
              {(Object.keys(TYPE_NAME) as ViewType[]).map((t) => (
                <RP.Close key={t} asChild>
                  <button type="button" className={typeItem} onClick={() => onCreate(t, personal || !canEdit, newName.trim())}>
                    <IconTable size={14} className="text-ink-4" /> {vt(t)}
                  </button>
                </RP.Close>
              ))}
            </div>
            {allowPersonal ? <label className="flex items-center gap-2 border-t border-line pt-2 text-sm text-ink-2">
              <input type="checkbox" checked={personal || !canEdit} disabled={!canEdit} onChange={(e) => setPersonal(e.target.checked)} className={checkClass} />
              {tr("personalView")} <span className="text-ink-3">{tr("onlyYou")}</span>
            </label> : null}
          </RP.Content>
        </RP.Portal>
      </RP.Root>
    </div>
  );
}

/** Search inside the table: updates the URL after a short pause, so the server re-runs the view. */
function SearchBox({ initial, onSearch }: { initial: string; onSearch: (s: string) => void }) {
  const t = useTranslations("database.page");
  const [value, setValue] = useState(initial);
  const [open, setOpen] = useState(Boolean(initial));
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  if (!open) return <IconButton label={t("searchTable")} icon={<IconSearch size={15} />} size="sm" onClick={() => setOpen(true)} />;
  return (
    <Input
      type="search"
      autoFocus
      value={value}
      placeholder={t("search")}
      aria-label={t("searchTable")}
      onChange={(e) => {
        const v = e.target.value;
        setValue(v);
        clearTimeout(timer.current);
        timer.current = setTimeout(() => onSearch(v.trim()), 300);
      }}
      onBlur={() => !value && setOpen(false)}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          setValue("");
          onSearch("");
          setOpen(false);
        }
      }}
      className="h-7 w-44"
    />
  );
}

/* ---------- header: breadcrumbs, favourite, menu, icon and title (the minimal bits of PageView's header) ---------- */

function Header({
  page,
  home,
  crumbs,
  isFavorite,
  props = [],
  readOnly = false,
  canShowOnCalendar = false,
  locked = false,
  hasSubItems = false,
  hasDeps = false,
  exportOff = false,
  onToggleLock,
  onEnableSubItems,
  onEnableDeps,
  onRecalculate,
  actions,
  hoverActions,
  onAlerts,
}: {
  page: { id: string; title: string; iconEmoji: string | null };
  home: { name: string; iconEmoji: string | null; iconUrl?: string | null; href: string };
  crumbs: Crumb[];
  isFavorite: boolean;
  props?: Prop[];
  readOnly?: boolean;
  /** 7.4: Full access on the table (a calendar source needs it). */
  canShowOnCalendar?: boolean;
  locked?: boolean;
  hasSubItems?: boolean;
  hasDeps?: boolean;
  exportOff?: boolean;
  onToggleLock?: () => void;
  onEnableSubItems?: () => void;
  onEnableDeps?: () => void;
  onRecalculate?: () => void;
  actions?: ReactNode;
  /** More buttons for the hover row above the title (Add description). */
  hoverActions?: ReactNode;
  /** 7.9: the ••• menu's Alerts (not for clients). */
  onAlerts?: () => void;
}) {
  const router = useRouter();
  const tr = useTranslations("database.page");
  const [title, setTitle] = useState(page.title);
  useLiveTitle(page.id, setTitle); // renamed from the sidebar
  const [icon, setIcon] = useState(page.iconEmoji);
  const [fav, setFav] = useState(isFavorite);
  const [saving, setSaving] = useState(false);
  const [importing, setImporting] = useState(false);
  const [iconOpen, setIconOpen] = useState(false);
  const [history, setHistory] = useState(false);
  const [onCalendar, setOnCalendar] = useState(false);
  const [, start] = useTransition();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const sep = <span className="text-ink-3">/</span>;
  const pickIcon = (v: string | null) => {
    setIcon(v);
    setIconOpen(false);
    start(async () => void (await updatePageMeta(page.id, { iconEmoji: v })));
  };
  return (
    <>
      <div className="relative flex items-center gap-2 max-sm:-my-1">
        {/* Phones: one line that truncates, without the table's own title (it is right below), as on pages. */}
        <nav aria-label={tr("breadcrumb")} className="flex min-w-0 items-center gap-1.5 text-sm text-ink-2 min-[768px]:flex-wrap">
          <Link href={home.href} className="inline-flex min-w-0 max-w-48 items-center gap-1 hover:text-ink">
            <TeamspaceIcon emoji={home.iconEmoji} url={home.iconUrl} size={14} />
            <span className="truncate">{home.name}</span>
          </Link>
          {crumbs.map((c) => (
            <Fragment key={c.id}>
              {sep}
              <Link href={`/p/${c.id}`} className="inline-flex min-w-0 max-w-48 items-center gap-1 hover:text-ink">
                {c.iconEmoji ? <span className="shrink-0 leading-none">{c.iconEmoji}</span> : null}
                <span className="truncate">{c.title || tr("untitled")}</span>
              </Link>
            </Fragment>
          ))}
          <span className="contents max-[767px]:hidden">
            {sep}
            <span aria-current="page" className="max-w-48 truncate text-ink">
              {title || tr("untitled")}
            </span>
          </span>
        </nav>
        <span className="ml-auto flex shrink-0 items-center">
          {actions}
          <IconButton
            data-tour="page-star"
            label={fav ? tr("removeFavorite") : tr("addFavorite")}
            icon={<FavStar on={fav} />}
            onClick={() => {
              setFav(!fav);
              start(async () => void (await setFavorite(page.id, !fav)));
            }}
          />
          <DM.Root modal={false}>
            <DM.Trigger asChild>
              <IconButton label={tr("moreActions")} icon={<IconMore size={16} />} />
            </DM.Trigger>
            <DM.Portal>
              <DM.Content align="end" sideOffset={4} className={menuClass}>
                {/* Settings ▸ Security can limit export to owners and admins; the route refuses too. */}
                {exportOff ? (
                  <DM.Item className={itemClass} disabled>
                    <IconUpload size={15} /> <span className="flex-1">{tr("export")}</span> <span className="text-xs text-ink-3">{tr("notAvailable")}</span>
                  </DM.Item>
                ) : null}
                {/* 1D: CSV of the open view (?v=), raw values or as shown. */}
                {exportOff ? null : (["raw", "formatted"] as const).map((values) => (
                  <DM.Item
                    key={values}
                    className={itemClass}
                    onSelect={() => {
                      const view = new URLSearchParams(window.location.search).get("v");
                      window.location.assign(`/api/databases/${page.id}/export?${new URLSearchParams({ ...(view ? { view } : {}), values })}`);
                    }}
                  >
                    <IconUpload size={15} /> {values === "raw" ? tr("exportCsv") : tr("exportCsvShown")}
                  </DM.Item>
                ))}
                {exportOff ? null : (
                  <DM.Item
                    className={itemClass}
                    onSelect={() => {
                      const view = new URLSearchParams(window.location.search).get("v");
                      window.location.assign(`/api/databases/${page.id}/export?${new URLSearchParams({ ...(view ? { view } : {}), format: "xlsx" })}`);
                    }}
                  >
                    <IconUpload size={15} /> {tr("exportExcel")}
                  </DM.Item>
                )}
                {!readOnly ? (
                  <DM.Item className={itemClass} onSelect={() => setImporting(true)}>
                    <IconTable size={15} /> {tr("import")}
                  </DM.Item>
                ) : null}
                <DM.Item className={itemClass} onSelect={() => setSaving(true)}>
                  <IconTable size={15} /> {tr("saveAsTemplate")}
                </DM.Item>
                {canShowOnCalendar && !readOnly ? (
                  <DM.Item className={itemClass} onSelect={() => setOnCalendar(true)}>
                    <IconCalendar size={15} /> {tr("showOnCalendar")}
                  </DM.Item>
                ) : null}
                {onAlerts ? (
                  <DM.Item className={itemClass} onSelect={onAlerts}>
                    <IconBell size={15} /> {tr("alerts")}
                  </DM.Item>
                ) : null}
                {!readOnly ? (
                  <DM.Item className={itemClass} onSelect={() => setHistory(true)}>
                    <IconClock size={15} /> {tr("history")}
                  </DM.Item>
                ) : null}
                {!readOnly && onRecalculate ? (
                  <DM.Item className={itemClass} onSelect={onRecalculate}>
                    <IconRefresh size={15} /> {tr("recalculate")}
                  </DM.Item>
                ) : null}
                {!readOnly ? (
                  <>
                    <DM.Item className={itemClass} onSelect={onToggleLock}>
                      <IconLock size={15} /> {locked ? tr("unlock") : tr("lock")}
                    </DM.Item>
                    {!locked && !hasSubItems ? (
                      <DM.Item className={itemClass} onSelect={onEnableSubItems}>
                        <IconPlus size={15} /> {tr("subItems")}
                      </DM.Item>
                    ) : null}
                    {!locked && !hasDeps ? (
                      <DM.Item className={itemClass} onSelect={onEnableDeps}>
                        <IconPlus size={15} /> {tr("dependencies")}
                      </DM.Item>
                    ) : null}
                  </>
                ) : null}
                <DM.Separator className="my-1 h-px bg-line" />
                <DM.Item
                  className={itemClass}
                  onSelect={() =>
                    start(async () => {
                      await trashPage(page.id);
                      router.push(crumbs.length ? `/p/${crumbs[crumbs.length - 1].id}` : home.href);
                    })
                  }
                >
                  <IconTrash size={15} /> {tr("trash")}
                </DM.Item>
              </DM.Content>
            </DM.Portal>
          </DM.Root>
        </span>
      </div>
      {onCalendar ? <AddSourceDialog open onOpenChange={setOnCalendar} tableId={page.id} onSaved={() => router.push("/calendar")} /> : null}
      {readOnly ? null : <TableHistoryPanel tableId={page.id} open={history} onOpenChange={setHistory} locked={locked} onRestored={() => (tableChanged(page.id), router.refresh())} />}
      {/* The icon sits on the title's line; with no icon, "Add icon" is in the hover row that fills the gap above the title. */}
      <header className="group/header -mt-4 flex flex-col gap-3 max-sm:-mt-3">
        <RP.Root open={iconOpen} onOpenChange={(o) => setIconOpen(o && !readOnly)}>
          <div className={headerHoverRow}>
            {icon || readOnly ? null : (
              <RP.Trigger asChild>
                <Button variant="ghost" size="sm" className="text-ink-3! hover:text-ink!">
                  {tr("addIcon")}
                </Button>
              </RP.Trigger>
            )}
            {readOnly ? null : hoverActions}
          </div>
          <div className="flex items-center gap-3">
          {icon ? (
            <RP.Trigger asChild>
              <button type="button" aria-label={tr("changeIcon")} className="flex h-[1lh] shrink-0 items-center text-page-title">
                {icon}
              </button>
            </RP.Trigger>
          ) : null}
        <input
          value={title}
          maxLength={500}
          onChange={(e) => {
            const v = e.target.value;
            setTitle(v);
            clearTimeout(timer.current);
            timer.current = setTimeout(() => start(async () => void (await updatePageMeta(page.id, { title: v }))), 500);
          }}
          placeholder={tr("untitled")}
          autoFocus={!page.title}
          data-table-title
          aria-label={tr("tableTitle")}
          readOnly={readOnly}
          className="min-w-0 flex-1 bg-transparent text-page-title font-bold text-ink outline-none max-sm:min-h-11 placeholder:text-ink-4"
        />
          <ReckonBadge pageId={page.id} />
          </div>
          <RP.Portal>
            <RP.Content align="start" sideOffset={6} className="pop-in z-50 w-72 rounded-md bg-overlay p-2">
              <div className="grid grid-cols-8 gap-1">
                {EMOJIS.map((e) => (
                  <button key={e} type="button" onClick={() => pickIcon(e)} className="grid size-8 place-items-center rounded-sm text-lg transition-colors hover:bg-hover">
                    {e}
                  </button>
                ))}
              </div>
              {icon ? (
                <Button variant="ghost" size="sm" className="mt-2 w-full" onClick={() => pickIcon(null)}>
                  {tr("removeIcon")}
                </Button>
              ) : null}
            </RP.Content>
          </RP.Portal>
        </RP.Root>
      </header>
      {saving ? <SaveTemplate databaseId={page.id} defaultName={title} onClose={() => setSaving(false)} /> : null}
      <ImportSpreadsheetDialog open={importing} onOpenChange={setImporting} databaseId={page.id} existingProps={props} />
    </>
  );
}

function SaveTemplate({ databaseId, defaultName, onClose }: { databaseId: string; defaultName: string; onClose: () => void }) {
  const t = useTranslations("database.page");
  const [name, setName] = useState(defaultName);
  const [description, setDescription] = useState("");
  const [includeRows, setIncludeRows] = useState(false);
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const save = () =>
    start(async () => {
      const r = await saveDbTemplate(databaseId, { name, description, includeRows });
      if (!r.ok) return setError(r.error);
      onClose();
    });
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={t("templateTitle")}
      description={t("templateDescription")}
      footer={
        <>
          <DialogClose asChild>
            <Button variant="ghost">{t("cancel")}</Button>
          </DialogClose>
          <Button variant="primary" onClick={save} disabled={pending}>
            {t("saveTemplate")}
          </Button>
        </>
      }
    >
      <form className="flex flex-col gap-4" onSubmit={(e) => (e.preventDefault(), save())}>
        <Field label={t("name")} error={error}>
          {(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} maxLength={100} autoFocus />}
        </Field>
        <Field label={<>{t("description")} <span className="text-xs font-normal text-ink-3">{t("optional")}</span></>}>
          {(p) => <Input {...p} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={200} placeholder={t("descriptionExample")} />}
        </Field>
        <label className="flex h-7 items-center gap-2 text-base text-ink-2">
          <input type="checkbox" checked={includeRows} onChange={(e) => setIncludeRows(e.target.checked)} className="size-4 accent-(--accent)" />
          {t("includeRows")} <span className="text-sm text-ink-3">{t("includeRowsNote")}</span>
        </label>
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}


export function DatabaseView(props: Parameters<typeof DatabaseViewInner>[0]) {
  return (
    <PageModeProvider canEdit={atLeast(props.level ?? "edit", "edit")}>
      <DatabaseViewInner {...props} />
    </PageModeProvider>
  );
}
