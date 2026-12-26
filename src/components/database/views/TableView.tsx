"use client";

/*
 * 7.2 table view (TB-3, TB-4, TB-8, TB-17, workspace-plan §4.7, 3C, 3D):
 * - Columns follow view order, visibility, width (drag to resize) and wrap; first N columns can freeze.
 * - Grid keyboard: arrows move, Enter edits, Esc leaves, Tab advances, Shift+click/arrows selects range,
 *   Cmd+C/V copies/pastes TSV (src/lib/grid-clipboard.ts), Cmd+D fills down, Delete clears, Space or Cmd+Enter opens the row (the view's open mode),
 *   Cmd+Z / Shift+Cmd+Z undo and redo cell edits.
 * - Grid lines (rows/grid/none), conditional colour rules, database lock (`dbLocked`), and nested sub-items.
 */
import { usePageMode } from "@/components/page/PageMode";
import { useTranslations } from "next-intl";
import { Popover as RP } from "radix-ui";
import { RowCommentsButton } from "../RowCommentsButton";
import { useRouter } from "next/navigation";
import { flushSync } from "react-dom";
import { Fragment, memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { useDndMonitor } from "@dnd-kit/core";
import { SortableContext, horizontalListSortingStrategy, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { DragCard, noNativeDrag, type DragData } from "@/components/dnd/DndProvider";
import { restorePage, trashPage, updatePageMeta } from "@/server/actions";
import { addProp, changePropType, deleteProp, duplicateProp, inspectPropImpact, restoreTitleColumn, setCell, setTitleColumn, updateProp } from "@/server/database-actions";
import { Dialog } from "@/components/ui/Dialog";
import { ApiTokenNotice } from "../ApiTokenNotice";
import { impactSummaryLines, renameNoticeLines, type PropImpact } from "@/lib/prop-impact";
import { pasteRelationLinks, setRelationLinks } from "@/server/relation-actions";
import { addRowFrom } from "@/server/template-actions";
import { applyToRows, BulkBar, useBulkRows, useRowSelection, writeCells } from "./BulkBar";
import { BarItems, TableActionBar, type BarAction } from "./TableActionBar";
import { MenuAt, nativeMenuWanted, useMenuAt } from "@/components/ui/MenuAt";
import { gridStep } from "@/lib/select-all";
import { moveStep, pushStep, snapshot, type CellSnap, type History } from "@/lib/bulk-edit";
import { normalizeLinks } from "../RelationCell";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { cx } from "@/components/ui/cx";
import { IconArrowUpRight, IconChevronDown, IconChevronRight, IconClose, IconCopy, IconDownload, IconEyeOff, IconFilter, IconLink, IconLock, IconMeetings, IconMenu, IconNumber, IconPencil, IconPlus, IconRefresh, IconSend, IconSort, IconTable, IconText, IconTrash } from "@/components/ui/icons";
import { useUserLocale } from "@/i18n/user-locale";
import { formatDate } from "@/lib/format";
import { convertColumn } from "@/lib/db-props";
import { explainError, parseTSV, planPaste, toTSV, type LinkWrite } from "@/lib/grid-clipboard";
import { UndoStatus, useUndo } from "@/components/ui/UndoStatus";
import { COLOR_VAR, REGISTRY, textOf, valueOf } from "@/lib/props/registry";
import type { Prop, PropOption, PropType } from "@/lib/props/types";
import { ALL, collapsedGroupSet, compileFilter, groupPath, parentItemProp, type ViewCtx, type ViewGroup } from "@/lib/views/apply";
import { visibleProps, type GroupBy, type ViewSpec } from "@/lib/views/spec";
import { canBeTitle, isDerived, primaryOf } from "@/lib/title";
import { openSend } from "@/components/share/SendDialog";
import type { TableRow } from "@/server/views";
import { Cell, OptionChip, TitleInput, TYPE_ICON } from "../cells";
import { CalcCell } from "../toolbar/CalcFooter";
import { PropEditor, PropTableContext } from "../PropEditor";
import { carryRename, isOptimisticId, PropGlyph, propHint, PropNameField, takeCarry, takePendingRename, useFreshImpact } from "../PropLabel";
import { dangerItem, popClass, typeItem } from "../toolbar/styles";
import { countFinished } from "../toolbar/logic";
import type { ViewProps, ViewState } from "../DatabaseView";
import { tableChanged } from "@/components/editor/components/data";
import { allRows as allRowsOf, useRowOpen } from "./cards";
import { isTypingTarget } from "@/lib/typing-target";
import { AddColumn, addPropRow, TypeGrid, TYPE_LIST } from "../AddPropertyPopup";
import { TitleSettings } from "../TitleSettings";
import { CellCommandsContext, SubtableExpand, type CellCommands } from "../SubtableCell";
import { fitWidth, MAX_COL, MIN_COL, startColumnResize } from "./useColumnResize";
import { groupLabel } from "./labels";
import { NestRow, OutsideParent, SubItemGrip, useNesting } from "./SubItems";
import { orderSubItems } from "@/lib/views/sub-items";
import { useCopy } from "@/lib/use-copy";

type CellProp = Parameters<typeof Cell>[0]["prop"];
/** What a column change that affects other things is called; a message key under `table`. */
type ImpactAction = "deleteColumn" | "renameColumn" | "changeColumnType";
const WIDTH: Partial<Record<PropType, number>> = { title: 280, number: 120, checkbox: 96, date: 150 };
const ROW_H = { compact: "h-8", default: "h-(--row-table)", tall: "h-12" } as const;
const iconOf = (t: PropType) => TYPE_ICON[t as keyof typeof TYPE_ICON] ?? IconText;
type Coord = { r: number; c: number };
/** The row-select checkbox column on the left; it stays put when the table scrolls sideways. */
const GUTTER = 28;
const GUTTER_STYLE: React.CSSProperties = { position: "sticky", left: 0, zIndex: 1, background: "var(--row-bg, var(--canvas))", width: GUTTER };

/** Present mode: a cell's inputs and buttons must not take focus (Tab); only its links work. */
function blurEditable(e: React.FocusEvent) {
  const t = e.target as HTMLElement;
  if (!t.closest("a")) t.blur();
}

type LinkItems = Parameters<NonNullable<React.ComponentProps<typeof Cell>["onLinks"]>>[0];
/** The latest render's handlers and row renderer. Memoised rows keep stable closures and call through this, so they never act on stale state. */
type Latest = {
  renderRow: (r: TableRow, i: number, depth: number, hasChildren: boolean, outside?: string) => ReactNode;
  pick: (id: string, how: "only" | "toggle" | "range") => void;
  change: (r: TableRow, p: Prop, cIdx: number, v: unknown) => unknown;
  links: (r: TableRow, p: Prop, cIdx: number, items: LinkItems) => Promise<void>;
  options: (p: Prop, o: PropOption[]) => Promise<unknown>;
  cellDown: (e: React.MouseEvent, rIdx: number, cIdx: number) => void;
  commitTitle: (r: TableRow, title: string) => unknown;
  addSubItem: (id: string) => void;
  nav: (e: React.MouseEvent, href: string, r?: TableRow) => void;
  touch: () => void;
};
type RowShellProps = { ctx: RefObject<Latest>; r: TableRow; i: number; depth: number; hasChildren: boolean; outside?: string; deps: unknown[] };
/**
 * One table row. It re-renders only when its row, its position or one of `deps` (selection state of this row, columns, spec...) changes,
 * so a header click or a selection move touches a handful of rows, not all of them.
 */
const RowShell = memo(
  function RowShell({ ctx, r, i, depth, hasChildren, outside }: RowShellProps) {
    return ctx.current!.renderRow(r, i, depth, hasChildren, outside);
  },
  (a, b) => a.r === b.r && a.i === b.i && a.depth === b.depth && a.hasChildren === b.hasChildren && a.outside === b.outside && a.deps.length === b.deps.length && a.deps.every((d, k) => Object.is(d, b.deps[k])),
);
/** Ungrouped views longer than this render only the rows near the viewport (fixed row height, spacer rows for the rest). */
const VIRT_MIN = 60;
const OVERSCAN = 12;
const STEP = 8;

export function TableView(view: ViewProps) {
  const { databaseId, spec, setSpec, state, act, mapRow, mapProp, people, readOnly: ro, dbLocked = false, specReadOnly, commentCounts, meetingOrigins = {}, newRow, adding, loadMore } = view;
  const t = useTranslations("databaseViews");
  const tType = useTranslations("database.propType");
  const loc = useUserLocale();
  // The primary column names the rows (src/lib/title.ts). A table view may hide it or pin it first; the Open button sits on the chosen or first visible column.
  const primary = primaryOf(state.props);
  const derived = isDerived(primary);
  const pinned = Boolean(spec.titleView?.pin && primary);
  const cols = useMemo(() => {
    const base = visibleProps(spec, state.props);
    return pinned ? [primary!, ...base.filter((c) => c.id !== primary!.id)] : base;
  }, [spec, state.props, pinned, primary]);
  const frozenN = pinned ? Math.max(spec.frozen, 1) : spec.frozen;
  const openColId = (spec.titleView?.openPropId && cols.some((c) => c.id === spec.titleView!.openPropId) ? spec.titleView.openPropId : (cols.find((c) => c.id === primary?.id) ?? cols[0])?.id) ?? null;
  const [titleDialog, setTitleDialog] = useState(false);
  const { link, peek, openRow } = useRowOpen({ spec, state, act, mapRow, people, readOnly: ro, databaseId, dbLocked, setSpec, specReadOnly });
  const schemaLocked = ro || dbLocked;
  // Present (PageMode.tsx): cells can't be edited but their links still open, and the layout keeps its space.
  const pm = usePageMode();
  const present = pm.canEdit && !pm.editing;
  const cellRo = !ro ? {} : present ? { "data-cell-ro": "", onFocusCapture: blurEditable } : { inert: true };
  const localToast = useUndo(6000);
  const say = view.toast ?? localToast.show;
  /** A failed cell write names the column and says what was wrong (the view's act shows it). */
  const named =
    (what: string) =>
    <R extends { ok: boolean }>(r: R): R =>
      r.ok ? r : ({ ...r, error: t("table.changeFailed", { name: what, error: explainError((r as unknown as { error: string }).error) }) } as R);
  const widthOf = (p: Prop) => (spec.props.find((v) => v.id === p.id)?.width ?? (p.id === primary?.id || p.id === openColId ? WIDTH.title : WIDTH[p.type]) ?? 180);
  const wrapOf = (p: Prop) => Boolean(spec.wrapAll || spec.props.find((v) => v.id === p.id)?.wrap);
  const titleProp = primary;
  const rowH = ROW_H[spec.rowHeight];
  const { data } = state;
  const grouped = !!spec.group && !(data.groups.length === 1 && data.groups[0].key === ALL);
  const parentProp = parentItemProp(state.props, databaseId);
  /** Sub-table cells open under their row: `rowId:propId` to the table's id (or "" until the first load knows it). */
  const [subOpen, setSubOpen] = useState<Record<string, string>>({});
  const toggleSub2 = (rowId: string, propId: string, db?: string) =>
    setSubOpen((o) => {
      const k = `${rowId}:${propId}`;
      if (k in o && !db) return Object.fromEntries(Object.entries(o).filter(([x]) => x !== k));
      return { ...o, [k]: db ?? "" };
    });
  // TB-17: drag a row onto a row, "Make sub-item of", "Move out" (SubItems.tsx). Rows are memoised, so the write goes through `live`.
  const nesting = useNesting(view, parentProp?.id, (text) => say(text));
  const [collapsedSubs, setCollapsedSubs] = useState<Set<string>>(() => new Set());
  const toggleSub = (id: string) => setCollapsedSubs((s) => (s.has(id) ? new Set([...s].filter((x) => x !== id)) : new Set(s).add(id)));

  // Frozen columns stick to the left edge; their offsets add up the widths before them.
  const frozenLeft = new Map<string, number>();
  cols.slice(0, frozenN).reduce((x, p) => (frozenLeft.set(p.id, x), x + widthOf(p)), GUTTER);
  // Cells are memoised (cells.tsx) so a selection or menu change doesn't re-render every cell: their handlers keep one identity per key
  // but always run the body of the latest render.
  const liveFns = useRef(new Map<string, (...a: never[]) => unknown>());
  const stubFns = useRef(new Map<string, (...a: never[]) => unknown>());
  const live = <F extends (...a: never[]) => unknown>(key: string, fn: F): F => {
    liveFns.current.set(key, fn);
    let stub = stubFns.current.get(key);
    if (!stub) stubFns.current.set(key, (stub = (...a) => liveFns.current.get(key)!(...a)));
    return stub as F;
  };
  const nest = nesting && { ...nesting, setParent: live("nest", nesting.setParent) };
  const setOptions = (propId: string) => (options: PropOption[]) => act(mapProp(propId, (p) => ({ ...p, options })), () => updateProp(propId, { options }));
  const calcFor = (propId: string) => (fn: ViewSpec["calcs"][string] | null) => {
    const calcs = { ...spec.calcs };
    if (fn) calcs[propId] = fn;
    else delete calcs[propId];
    setSpec({ calcs });
  };

  // Conditional colour rules.
  const compiledRules = useMemo(() => {
    if (!spec.colorRules.length) return [];
    const ctx: ViewCtx = { me: "", timeZone: state.data.timeZone, weekStart: "monday", now: new Date(), people: new Map(people.map((p) => [p.id, p.name])) };
    // A rule whose condition still waits for its value colours nothing (an empty filter would match every row).
    return spec.colorRules.filter((rule) => countFinished(rule.filter)).map((rule) => ({ ...rule, match: compileFilter(rule.filter, state.props, ctx) }));
  }, [spec.colorRules, state.props, people, state.data.timeZone]);

  const rowColor = (r: TableRow) => {
    for (const rule of compiledRules) if (rule.target === "row" && rule.match(r)) return COLOR_VAR[rule.color];
    return undefined;
  };
  const cellColor = (r: TableRow, propId: string) => {
    for (const rule of compiledRules) if (rule.target === propId && rule.match(r)) return COLOR_VAR[rule.color];
    return undefined;
  };

  /* Column drag (@dnd-kit/sortable) */
  const table = useRef<HTMLTableElement>(null);
  const copy = useCopy();
  const wrapRef = useRef<HTMLDivElement>(null);
  const [colDrag, setColDrag] = useState<string | null>(null);
  const mine = (d: unknown): d is DragData => (d as DragData | undefined)?.kind === "column" && (d as DragData).scope === databaseId;
  useDndMonitor({
    onDragStart: ({ active }) => mine(active.data.current) && setColDrag(active.data.current.id ?? null),
    onDragCancel: () => setColDrag(null),
    onDragEnd: ({ active, over }) => {
      setColDrag(null);
      const a = active.data.current;
      const o = over?.data.current as DragData | undefined;
      if (!mine(a) || !a.id || !o?.id || a.id === o.id || specReadOnly) return;
      const list = spec.props.filter((v) => v.id !== a.id);
      const moving = spec.props.find((v) => v.id === a.id) ?? { id: a.id, visible: true };
      const forward = spec.props.findIndex((v) => v.id === a.id) < spec.props.findIndex((v) => v.id === o.id);
      const at = list.findIndex((v) => v.id === o.id) + (forward ? 1 : 0);
      setSpec({ props: [...list.slice(0, at), moving, ...list.slice(at)] });
    },
  });
  const cellStyle = (p: Prop): React.CSSProperties | undefined => {
    const left = frozenLeft.get(p.id);
    // --row-bg: the row's opaque hover tint (set on the hovered <tr>), so a frozen cell keeps covering what scrolls under it.
    const frozen = left !== undefined ? { position: "sticky" as const, left, zIndex: 1, background: "var(--row-bg, var(--canvas))" } : undefined;
    if (!colDrag) return frozen;
    return { ...frozen, transform: `translateX(var(--dx-${p.id}, 0px))`, opacity: p.id === colDrag ? 0.4 : undefined, transition: "transform var(--duration-spring-list) var(--ease-spring-list)" };
  };
  const frozenEdge = (p: Prop) => frozenN > 0 && cols[frozenN - 1]?.id === p.id && "border-r border-line";
  // Grid (the default): every row and column boxed in line-strong, so the lines read in light and dark themes.
  const gridBorder = spec.lines === "grid" ? "border-r border-line-strong" : undefined;
  const rowBorder = spec.lines === "none" ? "" : spec.lines === "grid" ? "border-b border-line-strong" : "border-b border-(--row-line)";
  const tableWidth = cols.reduce((n, p) => n + widthOf(p), 0) + 48 + GUTTER;

  /* Ordered flat list of displayed rows (respecting groups & sub-items) so grid coordinates stay exact. */
  const flatRows = useMemo(() => {
    const list: TableRow[] = [];
    const pushRows = (rs: TableRow[]) => {
      for (const item of orderSubItems(rs, parentProp?.id, spec.subItems, collapsedSubs)) list.push(item.row);
    };
    if (!grouped) pushRows(data.groups[0].rows);
    else {
      for (const g of data.groups) {
        if (spec.group!.collapsed.includes(g.key)) continue;
        if (g.sub) {
          for (const s of g.sub) if (!spec.subGroup!.collapsed.includes(s.key)) pushRows(s.rows);
        } else pushRows(g.rows);
      }
    }
    return list;
  }, [data.groups, grouped, spec.group, spec.subGroup, parentProp?.id, spec.subItems, collapsedSubs]);
  const rowIdx = useMemo(() => new Map(flatRows.map((r, i) => [r.id, i])), [flatRows]);
  const router = useRouter();
  const L = useRef<Latest>(null as never);

  /*
   * Row windowing for long ungrouped tables. Falls back to rendering every row when grouped, when rows can change height
   * (wrapped text, an open Sub-table) and while printing. `rh` is the measured row pitch; rows outside the window are spacer rows,
   * except the focused cell's row, which stays mounted so keyboard moves, editing and scroll-to-cell keep working.
   */
  const [rh, setRh] = useState(0);
  const [win, setWin] = useState<[number, number]>([0, 48]);
  const [printing, setPrinting] = useState(false);
  const wrapsAny = spec.wrapAll || cols.some((p) => spec.props.find((v) => v.id === p.id)?.wrap);
  const virt = !grouped && !printing && !wrapsAny && flatRows.length > VIRT_MIN && !Object.keys(subOpen).length;
  useEffect(() => {
    const on = () => flushSync(() => setPrinting(true));
    const off = () => setPrinting(false);
    window.addEventListener("beforeprint", on);
    window.addEventListener("afterprint", off);
    return () => (window.removeEventListener("beforeprint", on), window.removeEventListener("afterprint", off));
  }, []);
  useLayoutEffect(() => {
    const w = wrapRef.current;
    if (!virt || !w) return;
    const trs = [...w.querySelectorAll<HTMLElement>("tbody > tr[data-row]")];
    const k = trs.findIndex((t, j) => j + 1 < trs.length && Number(trs[j + 1].dataset.row) === Number(t.dataset.row) + 1);
    if (k >= 0) {
      const d = trs[k + 1].getBoundingClientRect().top - trs[k].getBoundingClientRect().top;
      if (d > 8 && Math.abs(d - rh) > 0.5) setRh(d);
    }
    const h = rh || 36;
    let raf = 0;
    const sync = () => {
      raf = 0;
      const head = w.querySelector("thead")?.getBoundingClientRect().height ?? 0;
      const first = Math.floor(Math.max(0, w.scrollTop - head) / h);
      const s = Math.max(0, Math.floor((first - OVERSCAN) / STEP) * STEP);
      const e = Math.ceil((first + Math.ceil(w.clientHeight / h) + OVERSCAN) / STEP) * STEP;
      setWin((p) => (p[0] === s && p[1] === e ? p : [s, e]));
    };
    const queue = () => void (raf ||= requestAnimationFrame(sync));
    sync();
    w.addEventListener("scroll", queue, { passive: true });
    window.addEventListener("resize", queue);
    return () => (w.removeEventListener("scroll", queue), window.removeEventListener("resize", queue), cancelAnimationFrame(raf));
  }, [virt, rh, spec.rowHeight, flatRows.length]);

  // A full-page table (DatabaseView's [data-db-page]) runs down to the window's bottom edge, as in Notion; embedded tables keep the class cap.
  const [fillH, setFillH] = useState<number>();
  useLayoutEffect(() => {
    const w = wrapRef.current;
    const main = w?.closest("[data-db-page]") ? w.closest("main") : null;
    if (!w || !main) return;
    const fit = () => {
      const top = w.getBoundingClientRect().top + window.scrollY;
      const below = main.getBoundingClientRect().bottom - w.getBoundingClientRect().bottom; // what sits under the grid, main's padding included
      const report = main.querySelector<HTMLElement>("[data-reckon-slot]")?.offsetHeight ?? 0; // Reckon's report comes after the grid: the page scrolls to it (src/modules/reckon)
      setFillH(Math.max(192, Math.floor(window.innerHeight - top - below + report)));
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(main);
    window.addEventListener("resize", fit);
    return () => (ro.disconnect(), window.removeEventListener("resize", fit));
  }, []);

  /* Grid selection & keyboard (§4.7) */
  const [anchor, setAnchor] = useState<Coord | null>(null);
  const [focus, setFocus] = useState<Coord | null>(null);
  /** A column picked by clicking its header (the action bar acts on it). */
  const [colSel, setColSel] = useState<string | null>(null);
  const sel = useMemo(() => {
    if (!anchor || !focus) return null;
    return { r0: Math.min(anchor.r, focus.r), c0: Math.min(anchor.c, focus.c), r1: Math.max(anchor.r, focus.r), c1: Math.max(anchor.c, focus.c) };
  }, [anchor, focus]);
  // The active cell scrolls into view on both axes, clear of the sticky header, calc footer, gutter and frozen columns.
  const frozenWidth = cols.slice(0, frozenN).reduce((x, p) => x + widthOf(p), GUTTER);
  useLayoutEffect(() => {
    const w = wrapRef.current;
    const cell = focus && w?.querySelector<HTMLElement>(`[data-grid-cell="${focus.r}:${focus.c}"][data-grid-of="${databaseId}"]`);
    if (!w || !cell || !focus) return;
    const box = w.getBoundingClientRect();
    const c = cell.getBoundingClientRect();
    const head = w.querySelector(":scope > table > thead")?.getBoundingClientRect().height ?? 0;
    const foot = w.querySelector(":scope > table > tfoot")?.getBoundingClientRect().height ?? 0;
    const top = box.top + w.clientTop + head;
    const bottom = box.top + w.clientTop + w.clientHeight - foot;
    if (c.top < top) w.scrollTop -= top - c.top;
    else if (c.bottom > bottom) w.scrollTop += Math.min(c.bottom - bottom, c.top - top);
    if (focus.c < frozenN) return; // a frozen cell never scrolls sideways
    const left = box.left + w.clientLeft + frozenWidth;
    const right = box.left + w.clientLeft + w.clientWidth;
    if (c.left < left) w.scrollLeft -= left - c.left;
    else if (c.right > right) w.scrollLeft += Math.min(c.right - right, c.left - left);
  }, [focus, frozenWidth, frozenN]);
  const inSel = (r: number, c: number) => Boolean(sel && r >= sel.r0 && r <= sel.r1 && c >= sel.c0 && c <= sel.c1);
  const isFocusCell = (r: number, c: number) => Boolean(focus && focus.r === r && focus.c === c);

  const selectAt = (r: number, c: number, extend = false) => {
    const nr = Math.max(0, Math.min(flatRows.length - 1, r));
    const nc = Math.max(0, Math.min(cols.length - 1, c));
    setColSel(null);
    if (extend && anchor) setFocus({ r: nr, c: nc });
    else {
      setAnchor({ r: nr, c: nc });
      setFocus({ r: nr, c: nc });
    }
  };

  /*
   * PBS-7.2.1 undo: each cell edit, bulk edit, fill, clear and paste is one step (what the cells held before, what
   * it wrote). Cmd/Ctrl+Z on the grid undoes, Shift+Cmd/Ctrl+Z (or Ctrl+Y) redoes; a focused text input keeps its
   * own undo. Steps rewrite cells through the same server actions, so locks and access apply as for any edit.
   */
  type Step = { before: CellSnap; after: CellSnap; links?: LinkWrite[]; trashed?: string[] }; // trashed: rows moved to Trash by the bulk bar (undo restores them)
  const history = useRef<History<Step>>({ past: [], future: [] });
  const rowById = useMemo(() => new Map(flatRows.map((r) => [r.id, r])), [flatRows]);
  const record = (before: CellSnap, after: CellSnap, links?: LinkWrite[]) => {
    if (ro) return;
    history.current = pushStep(history.current, { before, after, links });
    const n = after.cells.length + after.titles.length + (links?.length ?? 0);
    if (n > 1) say(t("table.changedCells", { count: n }), () => undoRedo("undo"));
  };
  const writeSnap = (s: CellSnap) => {
    const rel = new Map(state.props.filter((p) => p.type === "relation").map((p) => [p.id, p.config?.relation?.databaseId]));
    void writeCells(t, act, databaseId, s.cells.filter((c) => !rel.has(c.propId)), s.titles);
    for (const c of s.cells) {
      if (!rel.has(c.propId)) continue;
      const items = normalizeLinks(c.value);
      void act(mapRow(c.rowId, (x) => ({ ...x, props: { ...x.props, [c.propId]: items } })), async () => {
        const res = await setRelationLinks(c.rowId, c.propId, items.map((i) => i.id), true);
        if (res.ok) for (const id of new Set([databaseId, rel.get(c.propId)])) if (id) tableChanged(id);
        return res;
      });
    }
  };
  /** Undo of "Move to trash" brings the rows back from Trash; redo trashes them again. */
  const rowsTrash = async (ids: string[], restore: boolean) => {
    for (const id of ids) {
      const r = await (restore ? restorePage(id) : trashPage(id));
      if (!r.ok) return say(r.error);
    }
    tableChanged(databaseId);
    router.refresh(); // restored/trashed rows come back from the server with their full data
  };
  const onTrashed = (ids: string[]) => {
    history.current = pushStep(history.current, { before: { cells: [], titles: [] }, after: { cells: [], titles: [] }, trashed: ids });
    say(t("table.movedToTrash", { count: ids.length }), () => undoRedo("undo"));
  };
  const undoRedo = (dir: "undo" | "redo") => {
    if (ro) return;
    const { h, step } = moveStep(history.current, dir);
    if (!step) return;
    history.current = h;
    if (step.trashed) return void rowsTrash(step.trashed, dir === "undo");
    if (dir === "undo") return writeSnap(step.before);
    writeSnap(step.after);
    if (step.links) pasteLinks(step.links);
  };

  /** One value set on one or more rows (a cell edit, or a bulk edit through a selection). */
  const recordSet = (rows: { id: string }[], propId: string, value: unknown) =>
    record(snapshot(rowById, rows.map((x) => ({ rowId: x.id, propId }))), { cells: rows.map((x) => ({ rowId: x.id, propId, value })), titles: [] });

  const applyBatch = (cells: { rowId: string; propId: string; value: unknown }[], titles: { rowId: string; title: string }[], links: LinkWrite[] = []) => {
    if (!cells.length && !titles.length && !links.length) return;
    record(snapshot(rowById, [...cells, ...links], titles), { cells, titles }, links.length ? links : undefined);
    void writeCells(t, act, databaseId, cells, titles);
    pasteLinks(links);
  };

  /* 7.2.8 row selection (gutter checkboxes) and bulk edit: an edit in a selected row, or in a one-column cell range, goes to every row in it. */
  const rowOrder = useMemo(() => flatRows.map((r) => r.id), [flatRows]);
  const rowSel = useRowSelection(rowOrder);
  const bulkRows = (rowId: string, cIdx: number): TableRow[] | null => {
    if (rowSel.selected.length > 1 && rowSel.has(rowId)) return flatRows.filter((x) => rowSel.has(x.id));
    const i = rowIdx.get(rowId);
    if (sel && sel.r1 > sel.r0 && sel.c0 === cIdx && sel.c1 === cIdx && i !== undefined && i >= sel.r0 && i <= sel.r1) return flatRows.slice(sel.r0, sel.r1 + 1);
    return null;
  };

  const peopleMap = useMemo(() => new Map(people.map((p) => [p.id, { name: p.name }])), [people]);
  const copySelection = () => {
    if (!sel) return;
    const rows: string[][] = [];
    for (let r = sel.r0; r <= sel.r1; r++) {
      const row = flatRows[r];
      if (!row) continue;
      const line: string[] = [];
      for (let c = sel.c0; c <= sel.c1; c++) {
        const p = cols[c];
        line.push(p ? textOf(p, valueOf(row, p), { people: peopleMap, timeZone: loc.timeZone }) : "");
      }
      rows.push(line);
    }
    void copy(toTSV(rows));
  };

  const fillDownSelection = () => {
    if (ro || !sel) return;
    // A range copies its top row down it. One cell copies the cell above (PRD); on the first row nothing is above, so it copies itself down the rest.
    const single = sel.r1 === sel.r0;
    const srcR = !single || sel.r0 === 0 ? sel.r0 : sel.r0 - 1;
    const endR = single && sel.r0 === 0 ? flatRows.length - 1 : sel.r1;
    const src = flatRows[srcR];
    if (!src) return;
    const cells: { rowId: string; propId: string; value: unknown }[] = [];
    const titles: { rowId: string; title: string }[] = [];
    const startR = single && sel.r0 > 0 ? sel.r0 : sel.r0 + 1;
    for (let r = startR; r <= endR; r++) {
      const dst = flatRows[r];
      if (!dst) continue;
      for (let c = sel.c0; c <= sel.c1; c++) {
        const p = cols[c];
        if (!p) continue;
        if (p.type === "title") derived || titles.push({ rowId: dst.id, title: src.title });
        else if (REGISTRY[p.type].editable) cells.push({ rowId: dst.id, propId: p.id, value: src.props[p.id] ?? null });
      }
    }
    applyBatch(cells, titles);
  };

  const clearSelection = () => {
    if (ro || !sel) return;
    const cells: { rowId: string; propId: string; value: unknown }[] = [];
    const titles: { rowId: string; title: string }[] = [];
    for (let r = sel.r0; r <= sel.r1; r++) {
      const dst = flatRows[r];
      if (!dst) continue;
      for (let c = sel.c0; c <= sel.c1; c++) {
        const p = cols[c];
        if (!p) continue;
        if (p.type === "title") derived || titles.push({ rowId: dst.id, title: "" });
        else if (REGISTRY[p.type].editable) cells.push({ rowId: dst.id, propId: p.id, value: null });
      }
    }
    applyBatch(cells, titles);
  };

  const onGridKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    // Keys inside a cell's picker (a portal) bubble here through React; the picker handles them (Esc: useGridReturn).
    if (!wrapRef.current?.contains(target)) return;
    const editing = isTypingTarget(target);
    if (editing) {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "d") {
        // Clicking a text, number or title cell focuses its input; fill down still works there (Cmd+D has no native use in an input).
        e.preventDefault();
        target.blur();
        wrapRef.current?.focus();
        fillDownSelection();
      } else if (e.key === "Escape") {
        e.preventDefault();
        target.blur();
        wrapRef.current?.focus();
      } else if (e.key === "Enter" && document.activeElement !== target) {
        wrapRef.current?.focus(); // the input saved and let go of focus; keep it on the grid (arrows, Cmd+Z)
      } else if (e.key === "Tab" && focus) {
        e.preventDefault();
        const nextC = e.shiftKey ? focus.c - 1 : focus.c + 1;
        if (nextC >= 0 && nextC < cols.length) selectAt(focus.r, nextC);
        else if (!e.shiftKey && focus.r + 1 < flatRows.length) selectAt(focus.r + 1, 0);
        else if (e.shiftKey && focus.r - 1 >= 0) selectAt(focus.r - 1, cols.length - 1);
        wrapRef.current?.focus();
      }
      return;
    }
    const mod = e.metaKey || e.ctrlKey;
    if (mod && !e.altKey && (e.key.toLowerCase() === "z" || (e.ctrlKey && e.key.toLowerCase() === "y"))) {
      e.preventDefault();
      return undoRedo(e.shiftKey || e.key.toLowerCase() === "y" ? "redo" : "undo");
    }
    if (mod && !e.altKey && e.key.toLowerCase() === "a") {
      // Cmd/Ctrl+A: every cell of the view, then every row (checkboxes and the bulk bar). Editing an input is handled above: native.
      e.preventDefault();
      e.stopPropagation();
      const step = gridStep({ rows: flatRows.length, cols: cols.length, range: sel, picked: rowSel.selected.length });
      if (step === "rows" && !ro) rowSel.setAll(true);
      else if (step !== "none") {
        setColSel(null);
        setAnchor({ r: 0, c: 0 });
        setFocus({ r: flatRows.length - 1, c: cols.length - 1 });
      }
      return;
    }
    if (!focus) {
      // A selected row (checkbox) opens with Cmd+Enter, or Space when the grid itself has focus.
      const one = rowSel.selected.length === 1 ? rowById.get(rowSel.selected[0]) : undefined;
      if (one && ((mod && e.key === "Enter") || (e.key === " " && target === wrapRef.current))) (e.preventDefault(), openRow(one));
      return;
    }
    if (e.key === "ArrowUp") { e.preventDefault(); selectAt(focus.r - 1, focus.c, e.shiftKey); }
    else if (e.key === "ArrowDown") { e.preventDefault(); selectAt(focus.r + 1, focus.c, e.shiftKey); }
    else if (e.key === "ArrowLeft") { e.preventDefault(); selectAt(focus.r, focus.c - 1, e.shiftKey); }
    else if (e.key === "ArrowRight") { e.preventDefault(); selectAt(focus.r, focus.c + 1, e.shiftKey); }
    else if (e.key === "Tab") {
      e.preventDefault();
      if (!e.shiftKey && focus.c + 1 < cols.length) selectAt(focus.r, focus.c + 1);
      else if (!e.shiftKey && focus.r + 1 < flatRows.length) selectAt(focus.r + 1, 0);
      else if (e.shiftKey && focus.c > 0) selectAt(focus.r, focus.c - 1);
      else if (e.shiftKey && focus.r > 0) selectAt(focus.r - 1, cols.length - 1);
    } else if (e.key === "Enter" && mod) {
      e.preventDefault();
      const row = flatRows[focus.r];
      if (row) openRow(row);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const cell = wrapRef.current?.querySelector<HTMLElement>(`[data-grid-cell="${focus.r}:${focus.c}"][data-grid-of="${databaseId}"]`);
      const ctrl = cell?.querySelector<HTMLElement>("input, button, a, select");
      ctrl?.focus();
      if (ctrl?.tagName === "BUTTON") ctrl.click();
    } else if (e.key === " ") {
      e.preventDefault();
      const row = flatRows[focus.r];
      if (row) openRow(row);
    } else if (e.key === "Escape") {
      setAnchor(null);
      setFocus(null);
    } else if (mod && e.key.toLowerCase() === "c" && !window.getSelection()?.toString()) {
      e.preventDefault();
      copySelection();
    } else if (mod && e.key.toLowerCase() === "d") {
      e.preventDefault();
      fillDownSelection();
    } else if ((e.key === "Delete" || e.key === "Backspace") && !target.matches("button")) {
      e.preventDefault();
      clearSelection();
    } else if (e.key.length === 1 && !mod && !e.altKey) {
      // Typing starts editing the focused cell (text replaces it; a picker opens with the key in its search).
      const cell = wrapRef.current?.querySelector<HTMLElement>(`[data-grid-cell="${focus.r}:${focus.c}"][data-grid-of="${databaseId}"]`);
      const ctrl = cell?.querySelector<HTMLElement>("input:not([type=checkbox])") ?? cell?.querySelector<HTMLElement>("button");
      if (ctrl instanceof HTMLInputElement) (ctrl.focus(), ctrl.select());
      else if (ctrl) (ctrl.focus(), ctrl.click());
    }
  };

  const onGridPaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
    if (ro || !sel || !wrapRef.current?.contains(e.target as Node)) return;
    const text = e.clipboardData.getData("text/plain");
    if (!text) return;
    const block = parseTSV(text);
    const target = e.target as HTMLElement;
    const inText = target.matches("input:not([type=checkbox]), textarea");
    const multi = block.length > 1 || (block[0]?.length ?? 0) > 1 || sel.r1 > sel.r0 || sel.c1 > sel.c0;
    if (inText && !multi) return;
    e.preventDefault();
    const { cells, titles, links, rejected } = planPaste(block, { row: sel.r0, col: sel.c0 }, flatRows.map((r) => r.id), derived ? cols.map((c) => (c.type === "title" ? ({ ...c, type: "created_time" } as Prop) : c)) : cols, { people }, { rows: sel.r1 - sel.r0 + 1, cols: sel.c1 - sel.c0 + 1 });
    if (rejected.length && !cells.length && !titles.length && !links.length) return say(t("table.nothingPasted", { error: rejected[0].error }));
    applyBatch(cells, titles, links);
    if (rejected.length) say(t("table.cellsSkipped", { count: rejected.length, error: rejected[0].error }));
  };

  /** Relation cells: the server matches the pasted titles against rows this user can view; misses come back as a toast. */
  const pasteLinks = (links: LinkWrite[]) =>
    links.length &&
    void act(
      (s) => s,
      async () => {
        const r = await pasteRelationLinks(databaseId, links);
        if (!r.ok) return r;
        for (const id of new Set([databaseId, ...links.map((l) => cols.find((p) => p.id === l.propId)?.config?.relation?.databaseId)])) if (id) tableChanged(id);
        const n = r.data.rejected.length;
        if (!n) return r;
        return { ok: false as const, error: n === links.length ? r.data.rejected[0].error : t("table.linksSkipped", { count: n, error: r.data.rejected[0].error }) };
      },
    );

  const addSubItem = (parentRowId: string) => {
    if (ro || !parentProp) return;
    void act(
      (s) => s,
      async () => {
        const r = await addRowFrom(databaseId);
        if (!r.ok) return r;
        return setRelationLinks(r.data, parentProp.id, [parentRowId]);
      },
    );
  };

  const renderRow = (r: TableRow, i: number, depth: number, hasChildren: boolean, outside?: string) => {
      const rIdx = rowIdx.get(r.id) ?? i;
      const rc = rowColor(r);
      return (
        <Fragment key={r.id}>
        <NestRow
          as="tr"
          nest={nest}
          row={r}
          data-row={rIdx}
          style={{ "--i": i, ...(rc ? { borderLeft: `2px solid ${rc}`, background: `color-mix(in srgb, ${rc} 14%, transparent)` } : {}) } as React.CSSProperties}
          className={cx(
            "group transition-colors hover:bg-hover hover:[--row-bg:color-mix(in_oklch,var(--ink)_4%,var(--canvas))]",
            rowBorder,
            spec.wrapAll ? "min-h-(--row-table)" : rowH,
            rowSel.has(r.id) && "bg-accent-soft",
            !virt && "enter",
          )}
        >
          <td style={GUTTER_STYLE} className="p-0 align-middle">
            {!ro ? (
              <span className="grid h-full place-items-center">
                <input
                  type="checkbox"
                  aria-label={t("table.selectRow", { name: r.title || t("untitled") })}
                  checked={rowSel.has(r.id)}
                  onChange={(e) => L.current.pick(r.id, (e.nativeEvent as MouseEvent).shiftKey ? "range" : "toggle")}
                  className={cx("size-3.5 accent-(--accent) group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100", rowSel.selected.length ? "opacity-100" : "opacity-0")}
                />
              </span>
            ) : null}
          </td>
          {cols.map((p, cIdx) => {
            const cc = cellColor(r, p.id);
            const selected = inSel(rIdx, cIdx);
            const focused = isFocusCell(rIdx, cIdx);
            const wrap = wrapOf(p);
            const cellEl = (
<Cell
                      prop={p as CellProp}
                      value={r.props[p.id] ?? null}
                      row={r}
                      people={people}
                      label={t("table.cellOf", { column: p.name, row: r.title || t("untitled") })}
                      onChange={live(`c:${r.id}:${p.id}`, (v: unknown) => L.current.change(r, p, cIdx, v))}
                      onLinks={live(`l:${r.id}:${p.id}`, (items: LinkItems) => L.current.links(r, p, cIdx, items))}
                      onOptions={live(`o:${p.id}`, (o: PropOption[]) => L.current.options(p, o))}
                    />
            );
            const isOpenCol = p.id === openColId;
            const COMMENT = isOpenCol || p.type === "title" ? <RowCommentsButton rowId={r.id} title={r.title} count={commentCounts[r.id] ?? 0} level={view.level ?? (ro ? "view" : "edit")} userName={view.userName ?? ""} /> : null;
            return (
              <td
                key={p.id}
                data-grid-cell={`${rIdx}:${cIdx}`}
                data-grid-of={databaseId}
                // A click inside a one-column range keeps it, so the editor that opens sets every cell in it.
                onMouseDown={(e) => L.current.cellDown(e, rIdx, cIdx)}
                style={{ ...cellStyle(p), ...(cc ? { color: cc } : {}) }}
                className={cx(
                  "overflow-hidden p-0 align-middle",
                  wrap ? "min-h-(--row-table) whitespace-normal break-words [&_*]:whitespace-normal" : rowH,
                  frozenEdge(p),
                  gridBorder,
                  selected && "bg-accent-soft",
                  focused && "outline-1 -outline-offset-1 outline-(--accent-mark)",
                )}
              >
                {p.type === "title" || isOpenCol ? (
                  <span className="relative flex items-center max-sm:flex-wrap max-sm:[&>span:has(input)]:basis-[calc(100%-2rem)]" style={depth && isOpenCol ? { paddingLeft: depth * 18 } : undefined}>
                    {!isOpenCol ? null : hasChildren ? (
                      <button type="button" aria-label={collapsedSubs.has(r.id) ? t("table.expandSub") : t("table.collapseSub")} onClick={() => toggleSub(r.id)} className="ml-1 grid size-5 shrink-0 place-items-center rounded-xs text-ink-3 hover:bg-hover hover:text-ink">
                        {collapsedSubs.has(r.id) ? <IconChevronRight size={13} /> : <IconChevronDown size={13} />}
                      </button>
                    ) : depth ? (
                      <span className="ml-1 w-5 shrink-0" />
                    ) : null}
                    {p.type === "title" ? (
                    <TitleInput
                      readOnly={ro || derived}
                      data-row-title={r.id}
                      slashRow={r.id}
                      slashProp={p.id}
                      aria-label={t("table.cellOfRow", { column: p.name })}
                      title={derived ? t("table.derivedTitle") : undefined}
                      value={r.title}
                      onCommit={(title) => L.current.commitTitle(r, title)}
                      className="h-9 w-full min-w-0 bg-transparent px-2 font-medium text-ink outline-none placeholder:text-ink-3 focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-(--accent-mark)"
                    />
                    ) : (
                      <div {...cellRo} className="min-w-0 flex-1">
                        {cellEl}
                      </div>
                    )}
                    {isOpenCol ? (
                      <>
                    {outside ? <OutsideParent title={outside} /> : null}
                    {meetingOrigins[r.id] ? (
                      <a href={`/meetings/${meetingOrigins[r.id]}`} onClick={(e) => e.stopPropagation()} title={t("table.fromMeeting")} aria-label={t("table.fromMeeting")} className="mr-1 grid size-5 shrink-0 place-items-center rounded-xs text-ink-3 hover:bg-hover hover:text-ink">
                        <IconMeetings size={13} />
                      </a>
                    ) : null}
                    {r.repeat !== undefined ? (
                      <span
                        role="img"
                        title={r.repeat === "paused" ? t("table.repeatPaused") : r.repeat ? t("table.repeatsNext", { date: formatDate(r.repeat, loc, { locale: "en-GB", timeZone: "UTC" }) }) : t("table.repeatsDone")}
                        aria-label={r.repeat === "paused" ? t("table.repeatPaused") : t("table.repeats")}
                        className={cx("mr-1 grid size-5 shrink-0 place-items-center", r.repeat === "paused" ? "text-danger" : "text-ink-3")}
                      >
                        <IconRefresh size={13} />
                      </span>
                    ) : null}
                    {/* Hover actions overlay the cell (they used to sit in the flex row, invisible but reserving ~140px of the title).
                        On a phone there is no hover, so they would cover the title for good: there they sit on their own line, 44px each. */}
                    <span className="pointer-events-none absolute inset-y-0 right-0 flex items-center group-hover:pointer-events-auto focus-within:pointer-events-auto max-sm:static max-sm:ml-auto max-sm:shrink-0 pointer-coarse:pointer-events-auto">
                    {nest ? <SubItemGrip nest={nest} row={r} className="mr-1 bg-surface-raised opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 pointer-coarse:opacity-100 max-sm:bg-transparent" /> : null}
                    {parentProp && !ro ? (
                      <button
                        type="button"
                        onClick={() => L.current.addSubItem(r.id)}
                        title={t("table.addSubItem")}
                        aria-label={t("table.addSubItemTo", { name: r.title || t("untitled") })}
                        className="mr-1 flex h-6 shrink-0 items-center rounded-xs px-1 text-xs text-ink-3 opacity-0 group-hover:opacity-100 hover:bg-hover hover:text-ink focus-visible:opacity-100 pointer-coarse:opacity-100"
                      >
                        <IconPlus size={11} />
                      </button>
                    ) : null}
                    <a
                      {...link(r)}
                      onClick={(e) => L.current.nav(e, `/p/${r.id}`, r)}
                      className="mr-1 flex h-6 shrink-0 items-center gap-1 rounded-xs border border-line bg-surface-raised px-1.5 text-xs font-medium text-ink-2 opacity-0 shadow-xs group-hover:opacity-100 hover:bg-hover hover:text-ink focus-visible:opacity-100 max-sm:mr-0 max-sm:size-11 max-sm:justify-center max-sm:border-0 max-sm:bg-transparent max-sm:shadow-none pointer-coarse:opacity-100"
                    >
                      <IconArrowUpRight size={12} /> <span className="max-sm:sr-only">{t("table.open")}</span>
                    </a>
                    <button
                      type="button"
                      onClick={() => openSend({ pageId: r.id })}
                      aria-label={t("table.sendRow", { name: r.title || t("untitled") })}
                      className="mr-1 flex h-6 shrink-0 items-center rounded-xs border border-line bg-surface-raised px-1.5 text-xs font-medium text-ink-2 opacity-0 shadow-xs group-hover:opacity-100 hover:bg-hover hover:text-ink focus-visible:opacity-100 max-sm:mr-0 max-sm:size-11 max-sm:justify-center max-sm:border-0 max-sm:bg-transparent max-sm:shadow-none pointer-coarse:opacity-100"
                    >
                      <IconSend size={16} className="sm:hidden" />
                      <span className="max-sm:sr-only">{t("table.send")}</span>
                    </button>
                    {commentCounts[r.id] ? null : COMMENT}
                    </span>
                    {commentCounts[r.id] ? COMMENT : null}
                      </>
                    ) : null}
                  </span>
                ) : (
                  <div {...cellRo} className="contents">
                    {cellEl}
                  </div>
                )}
              </td>
            );
          })}
          <td />
        </NestRow>
        {cols.filter((p) => p.type === "subtable" && `${r.id}:${p.id}` in subOpen).map((p) => {
          const db = (r.computed?.[p.id] as { db?: string } | undefined)?.db ?? subOpen[`${r.id}:${p.id}`];
          return (
            <tr key={`sub:${p.id}`} className="border-b border-(--row-line)">
              <td colSpan={cols.length + 2} className="p-0">
                {db ? <SubtableExpand databaseId={db} title={`${p.name} · ${r.title || t("untitled")}`} onClose={() => toggleSub2(r.id, p.id)} onChanged={() => L.current.touch()} /> : <p className="px-9 py-2 text-sm text-ink-3">{t("table.opening")}</p>}
              </td>
            </tr>
          );
        })}
        </Fragment>
      );
  };

  const renderRows = (rs: TableRow[], windowed = false) => {
    const items = orderSubItems(rs, parentProp?.id, spec.subItems, collapsedSubs);
    const anyPicked = rowSel.selected.length > 0;
    const shell = ({ row: r, depth, hasChildren, outside }: (typeof items)[number], i: number) => {
      const rIdx = rowIdx.get(r.id) ?? i;
      const selRange = sel && rIdx >= sel.r0 && rIdx <= sel.r1 ? `${sel.c0}:${sel.c1}` : "";
      const subSig = cols.filter((p) => p.type === "subtable" && `${r.id}:${p.id}` in subOpen).map((p) => `${p.id}=${subOpen[`${r.id}:${p.id}`]}`).join();
      const ccs = compiledRules.length ? cols.map((p) => cellColor(r, p.id) ?? "").join() : "";
      const deps = [cols, spec, state.props, people, ro, present, colDrag, openColId, parentProp?.id, databaseId, virt, rIdx, rowSel.has(r.id), anyPicked, selRange, focus && focus.r === rIdx ? focus.c : -1, collapsedSubs.has(r.id), subSig, rowColor(r), ccs, commentCounts[r.id] ?? 0];
      return <RowShell key={r.id} ctx={L} r={r} i={i} depth={depth} hasChildren={hasChildren} outside={outside} deps={deps} />;
    };
    if (!windowed) return items.map(shell);
    const h = rh || 36;
    const keep = new Set<number>();
    for (let k = win[0]; k < Math.min(win[1], items.length); k++) keep.add(k);
    if (focus && focus.r < items.length) keep.add(focus.r);
    const out: ReactNode[] = [];
    const spacer = (n: number, key: string) =>
      n > 0 ? (
        <tr key={key} aria-hidden style={{ height: n * h }}>
          <td colSpan={cols.length + 2} className="p-0" />
        </tr>
      ) : null;
    let prev = -1;
    for (const k of [...keep].sort((x, y) => x - y)) {
      out.push(spacer(k - prev - 1, `gap:${k}`), shell(items[k], k));
      prev = k;
    }
    out.push(spacer(items.length - 1 - prev, "gap:end"));
    return out;
  };

  const more = (g: ViewGroup, path: string) =>
    g.count > g.rows.length ? (
      <tr>
        <td colSpan={cols.length + 2} className="p-0">
          <button type="button" onClick={() => loadMore(path, g.rows.length)} className="num flex h-9 w-full items-center gap-2 px-2 text-left text-sm text-ink-3 transition-colors hover:bg-hover hover:text-ink">
            <IconChevronDown size={14} /> {t("loadMore")} <span>{t("moreCount", { count: g.count - g.rows.length })}</span>
          </button>
        </td>
      </tr>
    ) : null;

  const calcRow = (calcs: Record<string, unknown>, key: string) =>
    cols.some((p) => spec.calcs[p.id]) || !specReadOnly ? (
      <tr key={key} className="group/calc border-b border-(--row-line)">
        <td style={GUTTER_STYLE} />
        {cols.map((p) => (
          <td key={p.id} style={cellStyle(p)} className={cx("p-0", frozenEdge(p), gridBorder)}>
            <CalcCell prop={p} fn={spec.calcs[p.id]} value={calcs[p.id] as never} onChange={calcFor(p.id)} readOnly={specReadOnly} />
          </td>
        ))}
        <td />
      </tr>
    ) : null;

  const collapsedTop = collapsedGroupSet(spec.group, data.groups);
  const toggle = (which: "group" | "subGroup", key: string) => {
    const g = spec[which];
    if (!g) return;
    const isCollapsed = which === "group" ? collapsedTop.has(key) : g.collapsed.includes(key);
    const collapsed = isCollapsed ? g.collapsed.filter((k) => k !== key) : [...g.collapsed, key];
    const opened = g.collapseOlder
      ? isCollapsed
        ? [...new Set([...(g.opened ?? []), key])]
        : (g.opened ?? []).filter((k) => k !== key)
      : g.opened;
    setSpec({ [which]: { ...g, collapsed, ...(opened !== undefined ? { opened } : {}) } as GroupBy });
  };
  const groupHeader = (g: ViewGroup, by: GroupBy, which: "group" | "subGroup", depth: number) => {
    const p = state.props.find((x) => x.id === by.propId);
    const option = p?.options.find((o) => o.id === g.key);
    const open = !(which === "group" ? collapsedTop.has(g.key) : by.collapsed.includes(g.key));
    return (
      <tr className="border-b border-(--row-line)">
        <td colSpan={cols.length + 2} className="p-0 pt-2">
          <button
            type="button"
            aria-expanded={open}
            onClick={() => toggle(which, g.key)}
            className={cx("sticky left-0 my-1 flex h-8 items-center gap-2 rounded-sm px-2 text-left text-sm font-semibold text-ink transition-colors hover:bg-hover", depth && "ml-6")}
          >
            <span className="text-ink-3">{open ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}</span>
            {option ? <OptionChip option={option} /> : <span className="truncate">{groupLabel(t, g, p, by.bucket)}</span>}
            <span className="num font-normal text-ink-3">{g.count}</span>
          </button>
        </td>
      </tr>
    );
  };

  const setColWidth = (propId: string, width: number) => {
    const w = Math.max(60, Math.min(900, Math.round(width)));
    const next = spec.props.some((p) => p.id === propId) ? spec.props.map((p) => (p.id === propId ? { ...p, width: w } : p)) : [...spec.props, { id: propId, visible: true, width: w }];
    setSpec({ props: next });
  };

  /** Header menu "Insert left/right": a new text column placed beside `nextTo` in this view's column order. */
  const insertColumn = (nextTo: string, side: "left" | "right") => {
    const name = `Column ${state.props.length}`;
    void act(
      (s) => ({ ...s, props: [...s.props, { id: `new-${Date.now()}`, name, type: "text", options: [], config: {}, description: null }] }),
      async () => {
        const r = await addProp(databaseId, { name, type: "text" });
        if (r.ok) {
          const shown = cols.map((c) => spec.props.find((v) => v.id === c.id) ?? { id: c.id, visible: true });
          const at = shown.findIndex((v) => v.id === nextTo) + (side === "right" ? 1 : 0);
          shown.splice(at, 0, { id: r.data, visible: true });
          setSpec({ props: [...shown, ...spec.props.filter((v) => !shown.some((x) => x.id === v.id))] });
        }
        return r;
      },
    );
  };
  const toggleColWrap = (propId: string) => {
    const next = spec.props.some((p) => p.id === propId) ? spec.props.map((p) => (p.id === propId ? { ...p, wrap: !p.wrap } : p)) : [...spec.props, { id: propId, visible: true, wrap: true }];
    setSpec({ props: next });
  };

  /** Duplicate column: a copy of the property (same type and options), values included for editable types. */
  const duplicateColumn = (p: Prop) => {
    const name = `${p.name} copy`;
    void act(
      (s) => s,
      async () => {
        const r = await addProp(databaseId, { name, type: p.type, config: p.config });
        if (!r.ok) return r;
        if (p.options.length) await updateProp(r.data, { options: p.options });
        if (REGISTRY[p.type].editable && p.type !== "relation") await writeCells(t, act, databaseId, flatRows.filter((x) => x.props[p.id] != null).map((x) => ({ rowId: x.id, propId: r.data, value: x.props[p.id] })));
        const shown = cols.map((c) => spec.props.find((v) => v.id === c.id) ?? { id: c.id, visible: true });
        shown.splice(shown.findIndex((v) => v.id === p.id) + 1, 0, { id: r.data, visible: true });
        setSpec({ props: [...shown, ...spec.props.filter((v) => !shown.some((x) => x.id === v.id))] });
        return r;
      },
    );
  };
  const clickIn = (sel: string) => wrapRef.current?.querySelector<HTMLElement>(sel)?.click();
  // A menu trigger (Radix) ignores click(): press Enter on it, once the menu that asked for it has closed.
  const openMenuIn = (sel: string) => setTimeout(() => {
    const el = wrapRef.current?.querySelector<HTMLElement>(sel);
    el?.focus();
    el?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  }, 50);
  const setTitleCol = (p: Prop) =>
    void act((s) => s, async () => {
      const r = await setTitleColumn(p.id);
      if (r.ok) say(t("table.titleNow", { name: p.name }));
      return r;
    });
  /** The title column's type changes in place; the toast undoes it from the snapshot the server returned. */
  const retypeTitle = async (p: Prop, type: PropType, confirmed?: boolean) => {
    const r = await changePropType(p.id, type as never, confirmed === true);
    if (!r.ok) return say(r.error);
    const undo = (r.data as { undo?: Parameters<typeof restoreTitleColumn>[1] } | undefined)?.undo;
    say(t("table.titleNowType", { type: tType(type) }), undo ? () => void restoreTitleColumn(p.id, undo).then((x) => !x.ok && say(x.error)) : undefined);
  };
  // The gear's "Title settings" asks the table to open its dialog.
  useEffect(() => {
    const h = () => setTitleDialog(true);
    window.addEventListener("pbs:title-settings", h);
    return () => window.removeEventListener("pbs:title-settings", h);
  }, []);
  const colAction = (propId: string, action: "type" | "delete" | "edit") => window.dispatchEvent(new CustomEvent("pbs:col-action", { detail: { propId, action }, cancelable: true }));

  /* The action bar: what the selection (rows, else a column, else a cell, else nothing) can do. Handlers are the menus' own. */
  const bulk = useBulkRows(view, rowSel, onTrashed);
  const selProp = colSel ? cols.find((p) => p.id === colSel) : undefined;
  const selIdx = selProp ? cols.indexOf(selProp) : -1;
  const A = (id: string, label: string, icon: ReactNode, onClick: () => void, extra?: Partial<BarAction>): BarAction => ({ id, label, icon, onClick, ...extra });
  /* Right-click on a row (as Notion): a picked row keeps the picks and a cell inside a range keeps the range; else the row
     becomes the only pick (view-only: the cell). Then the bar's own actions for that selection open at the pointer. */
  const rowMenu = useMenuAt();
  const onGridMenu = (e: React.MouseEvent<HTMLElement>) => {
    const t = e.target as HTMLElement;
    const row = flatRows[Number(t.closest<HTMLElement>("tr[data-row]")?.dataset.row ?? NaN)];
    if (!row || nativeMenuWanted(e)) return;
    const [r, c] = (t.closest<HTMLElement>("td[data-grid-cell]")?.dataset.gridCell ?? "").split(":").map(Number);
    const range = sel && (sel.r1 > sel.r0 || sel.c1 > sel.c0) && inSel(r, c);
    if (!ro && !rowSel.has(row.id) && !range) rowSel.pick(row.id, "only");
    else if (ro && !inSel(r, c)) return;
    rowMenu.open(e, undefined);
  };
  const bar: { scope: string; actions: BarAction[] } = (() => {
    if (bulk.rows.length && !ro) {
      const one = bulk.rows[0];
      return {
        scope: t("bulk.rows", { count: bulk.rows.length }),
        actions: [
          ...(bulk.rows.length === 1 ? [A("open", t("table.open"), <IconArrowUpRight size={14} />, () => openRow(one), { shortcut: "Space" })] : []),
          A("dup", t("table.duplicate"), <IconCopy size={14} />, () => void bulk.duplicate()),
          ...(bulk.rows.length === 1 ? [A("link", t("table.copyLink"), <IconLink size={14} />, () => void copy(`${window.location.origin}/p/${one.id}`).then((ok) => ok && say(t("table.linkCopied"))))] : []),
          A("move", t("bulk.move"), <IconArrowUpRight size={14} />, bulk.move),
          A("del", t("table.delete"), <IconTrash size={14} />, bulk.trash, { danger: true }),
          A("clear", t("table.clearSelection"), <IconClose size={14} />, rowSel.clear, { shortcut: "Esc" }),
        ],
      };
    }
    if (selProp) {
      const sort = spec.sorts.find((x) => x.propId === selProp.id);
      const title = selProp.id === primary?.id;
      return {
        scope: selProp.name,
        actions: [
          A("asc", t("table.sortAsc"), <IconSort size={14} />, () => setSpec({ sorts: [{ propId: selProp.id, dir: "asc" as const }, ...spec.sorts.filter((x) => x.propId !== selProp.id)].slice(0, 10) }), { on: sort?.dir === "asc" }),
          A("desc", t("table.sortDesc"), <IconSort size={14} className="rotate-180" />, () => setSpec({ sorts: [{ propId: selProp.id, dir: "desc" as const }, ...spec.sorts.filter((x) => x.propId !== selProp.id)].slice(0, 10) }), { on: sort?.dir === "desc" }),
          ...(specReadOnly ? [] : [A("filter", t("table.filterBy"), <IconFilter size={14} />, () => (setSpec({ filter: spec.filter.op === "and" ? { ...spec.filter, children: [...spec.filter.children, { propId: selProp.id, op: "not_empty" }] } : { op: "and", children: [spec.filter, { propId: selProp.id, op: "not_empty" }] } }), say(t("table.filtering", { name: selProp.name }))))]),
          ...(schemaLocked || selProp.type !== "relation" ? [] : [A("editrel", t("table.editRelation"), <IconPencil size={14} />, () => colAction(selProp.id, "edit"))]),
          ...(schemaLocked ? [] : [A("type", t("table.changeType"), <IconText size={14} />, () => colAction(selProp.id, "type"))]),
          ...(schemaLocked || title || !canBeTitle(selProp.type) ? [] : [A("settitle", t("table.setAsTitle"), <IconPencil size={14} />, () => setTitleCol(selProp))]),
          ...(schemaLocked || !title ? [] : [A("titlesettings", t("table.titleSettings"), <IconPencil size={14} />, () => setTitleDialog(true))]),
          ...(schemaLocked ? [] : [A("left", t("table.insertLeft"), <IconPlus size={14} />, () => insertColumn(selProp.id, "left")), A("right", t("table.insertRight"), <IconPlus size={14} />, () => insertColumn(selProp.id, "right"))]),
          ...(schemaLocked || title ? [] : [A("dupcol", t("table.duplicate"), <IconCopy size={14} />, () => duplicateColumn(selProp))]),
          ...(specReadOnly ? [] : [A("hide", t("table.hide"), <IconEyeOff size={14} />, () => setSpec({ props: spec.props.map((v) => (v.id === selProp.id ? { ...v, visible: false } : v)) }))]),
          ...(specReadOnly ? [] : [A("freeze", t("table.freeze"), <IconLock size={14} />, () => setSpec({ frozen: spec.frozen === selIdx + 1 ? 0 : selIdx + 1 }), { on: spec.frozen === selIdx + 1 }), A("wrap", wrapOf(selProp) ? t("table.unwrap") : t("table.wrap"), <IconText size={14} />, () => toggleColWrap(selProp.id), { on: wrapOf(selProp) })]),
          ...(specReadOnly ? [] : [A("calc", t("table.calculate"), <IconNumber size={14} />, () => openMenuIn(`:scope > table > tfoot tr td:nth-child(${selIdx + 2}) button`))]),
          ...(schemaLocked ? [] : [A("delcol", t("table.delete"), <IconTrash size={14} />, () => colAction(selProp.id, "delete"), { danger: true })]),
        ],
      };
    }
    if (sel) {
      const n = (sel.r1 - sel.r0 + 1) * (sel.c1 - sel.c0 + 1);
      return {
        scope: n === 1 ? t("table.cell") : t("table.cells", { count: n }),
        actions: [
          A("copy", t("table.copy"), <IconCopy size={14} />, copySelection, { shortcut: "⌘C" }),
          ...(ro ? [] : [A("clearc", t("table.clear"), <IconClose size={14} />, clearSelection, { shortcut: "Del" }), A("fill", t("table.fillDown"), <IconChevronDown size={14} />, fillDownSelection, { shortcut: "⌘D" })]),
          ...(flatRows[sel.r0] ? [A("openc", t("table.openRow"), <IconArrowUpRight size={14} />, () => openRow(flatRows[sel.r0]), { shortcut: "Space" })] : []),
        ],
      };
    }
    const nextH = { compact: "default", default: "tall", tall: "compact" } as const;
    return {
      scope: t("table.scope"),
      actions: [
        ...(ro ? [] : [A("new", t("table.newRow"), <IconPlus size={14} />, () => newRow())]),
        ...(schemaLocked ? [] : [A("addcol", t("table.addColumn"), <IconPlus size={14} />, () => clickIn("[data-add-col] button"))]),
        ...(specReadOnly ? [] : [
          A("wrapall", t("table.wrapAll"), <IconText size={14} />, () => setSpec({ wrapAll: !spec.wrapAll }), { on: spec.wrapAll }),
          A("lines", t("table.gridLines"), <IconTable size={14} />, () => setSpec({ lines: spec.lines === "grid" ? "rows" : "grid" }), { on: spec.lines === "grid" }),
          A("height", t("table.rowHeight", { height: t(`table.height.${spec.rowHeight}`) }), <IconMenu size={14} />, () => setSpec({ rowHeight: nextH[spec.rowHeight] })),
        ]),
        A("csv", t("table.exportCsv"), <IconDownload size={14} />, () => window.location.assign(`/api/databases/${databaseId}/export?${new URLSearchParams({ ...(new URLSearchParams(window.location.search).get("v") ? { view: new URLSearchParams(window.location.search).get("v")! } : {}), values: "raw" })}`)),
      ],
    };
  })();

  const cmds: CellCommands = {
    databaseId,
    editable: !ro,
    schemaLocked,
    hasSubtable: state.props.some((p) => p.type === "subtable"),
    openRow: (id) => {
      const r = rowById.get(id);
      if (r) openRow(r);
    },
    turnInto: (propId) => colAction(propId, "type"),
    addColumn: () => clickIn("[data-add-col] button"),
    addSubtableColumn: async () => {
      if (await addPropRow(act, databaseId, "Table", "subtable")) say(t("table.addedSubtable"));
    },
    say: (t) => say(t),
    opened: subOpen,
    toggle: toggleSub2,
  };
  L.current = {
    renderRow,
    pick: (id, how) => rowSel.pick(id, how),
    change: (r, p, cIdx, v) => {
      const many = bulkRows(r.id, cIdx);
      recordSet(many ?? [r], p.id, v);
      if (many) return void applyToRows(t, act, databaseId, many, p, v);
      return act(mapRow(r.id, (x) => ({ ...x, props: { ...x.props, [p.id]: v } })), () => setCell(r.id, p.id, v, true).then(named(p.name)));
    },
    links: async (r, p, cIdx, items) => {
      const many = bulkRows(r.id, cIdx);
      recordSet(many ?? [r], p.id, items);
      if (many) return void (await applyToRows(t, act, databaseId, many, p, items));
      await act(mapRow(r.id, (x) => ({ ...x, props: { ...x.props, [p.id]: items } })), async () => {
        const res = named(p.name)(await setRelationLinks(r.id, p.id, items.map((i) => i.id), true));
        if (res.ok) for (const id of new Set([databaseId, p.config?.relation?.databaseId])) if (id) tableChanged(id);
        return res;
      });
    },
    options: (p, o) => setOptions(p.id)(o),
    // A click inside a one-column range keeps it, so the editor that opens sets every cell in it.
    cellDown: (e, rIdx, cIdx) => {
      if (e.button === 2 && inSel(rIdx, cIdx)) return; // a right-click keeps the range its menu acts on
      if (!e.shiftKey && sel && sel.r1 > sel.r0 && sel.c0 === cIdx && sel.c1 === cIdx && inSel(rIdx, cIdx)) return;
      selectAt(rIdx, cIdx, e.shiftKey);
    },
    commitTitle: (r, title) => (record(snapshot(rowById, [], [{ rowId: r.id }]), { cells: [], titles: [{ rowId: r.id, title }] }), act(mapRow(r.id, (x) => ({ ...x, title })), () => updatePageMeta(r.id, { title }, true).then(named(titleProp?.name ?? t("table.name"))))),
    addSubItem,
    // Plain anchors (no next/link per row): the row's open mode decides, modified clicks keep the browser's behaviour, the rest navigates client-side.
    nav: (e, href, r) => {
      if (r) link(r).onClick(e);
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      e.preventDefault();
      router.push(href);
    },
    touch: () => void act((s) => s, async () => ({ ok: true as const })),
  };
  return (
    <CellCommandsContext.Provider value={cmds}>
    <div className="flex flex-col">
      <div className="pbs-collapse" inert={present || undefined}>
        <div className="min-h-0 overflow-hidden">
          <TableActionBar scope={bar.scope} actions={bar.actions} />
          <MenuAt at={rowMenu.at} close={rowMenu.close}>
            <BarItems actions={bar.actions} />
          </MenuAt>
        </div>
      </div>
      <div
        ref={wrapRef}
        data-grid
        tabIndex={0}
        onKeyDown={onGridKeyDown}
        onPaste={onGridPaste}
        className="pbs-scroll-fade max-h-[calc(100dvh-320px)] min-h-48 overflow-auto outline-none"
        style={fillH ? { maxHeight: fillH } : undefined}
      >
        <table ref={table} className="pbs-table num table-fixed border-collapse text-base" style={{ width: tableWidth }}>
          <colgroup>
            <col style={{ width: GUTTER }} />
            {cols.map((p) => (
              <col key={p.id} style={{ width: widthOf(p) }} />
            ))}
            <col style={{ width: 48 }} />
          </colgroup>
          <thead className="frost sticky top-0 z-10 bg-canvas" inert={ro || undefined}>
            <tr className="border-b border-line-strong bg-surface-sunken">
              <th scope="col" style={{ ...GUTTER_STYLE, zIndex: 2 }} className="h-8 p-0">
                {!ro && flatRows.length ? (
                  <span className="grid h-full place-items-center">
                    <input
                      type="checkbox"
                      aria-label={t("table.selectAll")}
                      checked={rowSel.selected.length === flatRows.length}
                      ref={(el) => void (el && (el.indeterminate = rowSel.selected.length > 0 && rowSel.selected.length < flatRows.length))}
                      onChange={(e) => rowSel.setAll(e.target.checked)}
                      className={cx("size-3.5 accent-(--accent) hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100", rowSel.selected.length ? "opacity-100" : "opacity-0")}
                    />
                  </span>
                ) : null}
              </th>
              <PropTableContext.Provider value={{ props: state.props, rows: state.data.groups.flatMap((g) => [...g.rows, ...(g.sub ?? []).flatMap((x) => x.rows)]), people }}>
                <SortableContext items={cols.map((p) => `col:${p.id}`)} strategy={horizontalListSortingStrategy}>
                  {cols.map((p) => (
                    <SortableTh
                      key={p.id}
                      prop={p}
                      scope={databaseId}
                      table={table}
                      width={widthOf(p)}
                      disabled={schemaLocked}
                      onResizeEnd={(w) => !specReadOnly && setColWidth(p.id, w)}
                      style={cellStyle(p)}
                      selected={colSel === p.id}
                      onSelect={() => (setColSel(p.id), setAnchor(null), setFocus(null))}
                      className={cx(frozenEdge(p), gridBorder)}
                    >
                      <ColumnMenu
                        prop={p}
                        sort={spec.sorts.find((s) => s.propId === p.id) ?? null}
                        wrap={wrapOf(p)}
                        schemaLocked={schemaLocked}
                        say={say}
                        onRename={(name) => act(mapProp(p.id, (x) => ({ ...x, name })), () => updateProp(p.id, { name }))}
                        onIcon={(icon) => act(mapProp(p.id, (x) => ({ ...x, config: { ...x.config, icon: icon ?? undefined } })), () => updateProp(p.id, { icon }))}
                        onType={(type, confirmed) =>
                          act(
                            (s) => {
                              const rows = s.data.groups.flatMap((g) => [...g.rows, ...(g.sub ?? []).flatMap((x) => x.rows)]);
                              const out = convertColumn(p as never, type as never, rows.map((r) => r.props[p.id] ?? r.computed?.[p.id] ?? null));
                              const next = new Map(rows.map((r, i) => [r.id, out.values[i]]));
                              const fix = (r: TableRow) => (next.has(r.id) ? { ...r, props: { ...r.props, [p.id]: next.get(r.id) } } : r);
                              return {
                                props: s.props.map((x) => (x.id === p.id ? { ...x, type, options: out.options } : x)),
                                data: { ...s.data, groups: s.data.groups.map((g) => ({ ...g, rows: g.rows.map(fix), sub: g.sub?.map((x) => ({ ...x, rows: x.rows.map(fix) })) })) },
                              };
                            },
                            () => changePropType(p.id, type as never, confirmed),
                          )
                        }
                        onDelete={(confirmed) => act((s) => ({ ...s, props: s.props.filter((x) => x.id !== p.id) }), () => deleteProp(p.id, confirmed))}
                        primary={p.id === primary?.id}
                        titleCandidates={state.props.filter((x) => x.id !== primary?.id && canBeTitle(x.type))}
                        onSetTitle={setTitleCol}
                        onRetypeTitle={(t, confirmed) => void retypeTitle(p, t, confirmed)}
                        onTitleSettings={() => setTitleDialog(true)}
                        onSort={(dir) => setSpec({ sorts: [{ propId: p.id, dir }, ...spec.sorts.filter((s) => s.propId !== p.id)].slice(0, 10) })}
                        onWrap={specReadOnly ? undefined : () => toggleColWrap(p.id)}
                        onHide={specReadOnly ? undefined : () => setSpec({ props: spec.props.map((v) => (v.id === p.id ? { ...v, visible: false } : v)) })}
                        onInsert={specReadOnly ? undefined : (side) => insertColumn(p.id, side)}
                      />
                    </SortableTh>
                  ))}
                </SortableContext>
              </PropTableContext.Provider>
              {!schemaLocked ? (
                <th scope="col" data-add-col className="h-8 p-0">
                  <AddColumn props={state.props} onAdd={(name, type, hint) => addPropRow(act, databaseId, name, type, hint)} />
                </th>
              ) : (
                <th scope="col" className="h-8 p-0" />
              )}
            </tr>
          </thead>
          <tbody onContextMenu={onGridMenu}>
            {grouped
              ? data.groups.map((g) => (
                  <Fragment key={g.key}>
                    {groupHeader(g, spec.group!, "group", 0)}
                    {collapsedTop.has(g.key) ? null : g.sub ? (
                      g.sub.map((s) => (
                        <Fragment key={s.key}>
                          {groupHeader(s, spec.subGroup!, "subGroup", 1)}
                          {spec.subGroup!.collapsed.includes(s.key) ? null : (
                            <>
                              {renderRows(s.rows)}
                              {more(s, groupPath(g.key, s.key))}
                            </>
                          )}
                        </Fragment>
                      ))
                    ) : (
                      <>
                        {renderRows(g.rows)}
                        {more(g, g.key)}
                      </>
                    )}
                    {collapsedTop.has(g.key) ? null : calcRow(g.calcs, `calc:${g.key}`)}
                  </Fragment>
                ))
              : (
                  <>
                    {renderRows(data.groups[0].rows, virt)}
                    {more(data.groups[0], ALL)}
                  </>
                )}
            <tr hidden={ro && !present} data-edit-only>
              <td colSpan={cols.length + 2} className="p-0">
                <button type="button" onClick={() => newRow()} disabled={adding} style={{ paddingLeft: GUTTER + 8 }} className="flex h-9 w-full items-center gap-2 pr-2 text-left text-sm text-ink-3 transition-colors hover:bg-hover hover:text-ink disabled:opacity-45">
                  <IconPlus size={14} /> {t("new")}
                </button>
              </td>
            </tr>
          </tbody>
          <tfoot className="sticky bottom-0 bg-canvas">{calcRow(data.calcs, "calc:all")}</tfoot>
        </table>
      </div>
      {peek}
      {titleDialog && primary ? <TitleSettings databaseId={databaseId} props={state.props} rows={allRowsOf(state)} people={people} spec={spec} setSpec={setSpec} specReadOnly={specReadOnly} onSetTitle={setTitleCol} onClose={() => setTitleDialog(false)} say={(t) => say(t)} /> : null}
      <BulkBar v={view} sel={rowSel} onStep={record} onTrashed={onTrashed} />
      {bulk.dialogs}
      {view.toast ? null : <UndoStatus status={localToast.status} toast />}
    </div>
    </CellCommandsContext.Provider>
  );
}

/* ---------- column header: drag to reorder, resize handle, menu ---------- */

function SortableTh({
  prop,
  scope,
  table,
  width,
  disabled,
  onResizeEnd,
  style,
  className,
  selected,
  onSelect,
  children,
}: {
  selected?: boolean;
  onSelect?: () => void;
  prop: Prop;
  scope: string;
  table: RefObject<HTMLTableElement | null>;
  width: number;
  disabled: boolean;
  onResizeEnd: (w: number) => void;
  style?: React.CSSProperties;
  className?: string;
  children: ReactNode;
}) {
  const t = useTranslations("databaseViews");
  const Icon = iconOf(prop.type);
  const s = useSortable({
    id: `col:${prop.id}`,
    disabled,
    transition: { duration: 400, easing: "var(--ease-spring-list)" },
    attributes: { role: "columnheader", roleDescription: t("table.sortableColumn") },
    data: {
      kind: "column",
      id: prop.id,
      label: prop.name,
      scope,
      accepts: ["column"],
      overlay: () => (
        <DragCard className="gap-1.5 px-2 text-sm text-ink-2">
          <Icon size={14} />
          <span className="truncate">{prop.name}</span>
        </DragCard>
      ),
    } satisfies DragData & { accepts: DragData["kind"][] },
  });
  const x = s.transform?.x ?? 0;
  useLayoutEffect(() => {
    table.current?.style.setProperty(`--dx-${prop.id}`, `${x}px`);
  }, [table, prop.id, x]);

  const startResize = (e: React.PointerEvent) => {
    e.stopPropagation();
    e.preventDefault();
    if (table.current) startColumnResize(e, table.current, onResizeEnd);
  };
  const nudge = (e: React.KeyboardEvent) => {
    const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    e.stopPropagation();
    onResizeEnd(Math.max(MIN_COL, Math.min(MAX_COL, width + d * (e.shiftKey ? 10 : 1))));
  };
  const autoFit = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (table.current) onResizeEnd(fitWidth(table.current, e.currentTarget.closest("th") as HTMLElement));
  };

  return (
    <th
      ref={s.setNodeRef}
      scope="col"
      {...s.attributes}
      {...s.listeners}
      {...noNativeDrag}
      aria-selected={selected || undefined}
      onClick={onSelect}
      style={{ ...(style?.position ? { position: style.position, left: style.left, zIndex: 2, background: style.background } : {}), transform: CSS.Translate.toString(s.transform), transition: s.transition }}
      className={cx("group/th relative h-8 touch-manipulation p-0 text-left font-normal outline-offset-[-2px]", s.isDragging && "opacity-40", selected && "bg-accent-soft", className)}
    >
      {children}
      {!disabled ? (
        <span
          role="separator"
          aria-orientation="vertical"
          aria-label={t("table.resize", { name: prop.name })}
          tabIndex={0}
          aria-valuenow={width}
          onPointerDown={startResize}
          onDoubleClick={autoFit}
          onKeyDown={nudge}
          onClick={(e) => e.stopPropagation()}
          className="absolute top-1 right-0 bottom-1 w-1 cursor-col-resize touch-none outline-none focus-visible:bg-accent! rounded-full opacity-0 group-hover/th:bg-line-strong group-hover/th:opacity-100 hover:bg-accent! active:bg-accent!"
        />
      ) : null}
    </th>
  );
}

function ColumnMenu({
  prop,
  sort,
  wrap,
  schemaLocked,
  onRename,
  onIcon,
  onType,
  onDelete,
  onSort,
  onWrap,
  onHide,
  onInsert,
  say,
  primary,
  titleCandidates,
  onSetTitle,
  onRetypeTitle,
  onTitleSettings,
}: {
  say: (text: string) => void;
  /** This is the table's title column (src/lib/title.ts): its type converts in place, it can't be deleted, another column can replace it. */
  primary: boolean;
  titleCandidates: Prop[];
  onSetTitle: (p: Prop) => void;
  onRetypeTitle: (t: PropType, confirmed?: boolean) => void;
  onTitleSettings: () => void;
  /** Insert a new text column left or right of this one (this view's order). */
  onInsert?: (side: "left" | "right") => void;
  prop: Prop;
  sort: { propId: string; dir: "asc" | "desc" } | null;
  wrap: boolean;
  schemaLocked: boolean;
  onRename: (name: string) => void;
  onIcon: (icon: string | null) => void;
  onType: (t: PropType, confirmed?: string) => void;
  onDelete: (confirmed?: string) => void;
  onSort: (dir: "asc" | "desc") => void;
  onWrap?: () => void;
  onHide?: () => void;
}) {
  const t = useTranslations("databaseViews");
  const tType = useTranslations("database.propType");
  const tCells = useTranslations("database.cells");
  const [open, setOpen] = useState(false);
  const cancelled = useRef(false);
  const [name, setName] = useState(prop.name);
  const [confirm, setConfirm] = useState(false);
  const [editing, setEditing] = useState(false);
  const [pickTitle, setPickTitle] = useState(false);
  const [shownImpact, setImpactPrompt] = useState<{ action: ImpactAction; description: string; impact: PropImpact; run: (token?: string) => void; to?: PropType; changed?: boolean } | null>(null);
  const { prompt: impactPrompt, confirm: confirmImpact } = useFreshImpact(shownImpact, () => setImpactPrompt(null));
  const withImpactCheck = (kind: ImpactAction, description: string, fn: (confirmed?: string) => void, action?: "rename", to?: PropType) => {
    void inspectPropImpact(prop.id, action, to)
      .then((r) => {
        if (!r.ok) return say(r.error);
        const impact = action ? { ...r.data, token: undefined } : r.data;
        if (impact.total > 0 || impact.lost) setImpactPrompt({ action: kind, description, impact, to, run: fn });
        else fn(impact.token);
      })
      .catch(() => say(t("table.checkFailed")));
  };
  const askDelete = () =>
    void inspectPropImpact(prop.id)
      .then((r) => {
        if (!r.ok) return say(r.error);
        if (r.data.total > 0) {
          setOpen(false);
          setImpactPrompt({ action: "deleteColumn", description: t("table.deleteAffects", { name: prop.name }), impact: r.data, run: onDelete });
        } else {
          setConfirm(true);
        }
      })
      .catch(() => say(t("table.checkFailed")));
  // The table action bar asks this column's menu to open its type list or start a delete.
  useEffect(() => {
    const h = (e: Event) => {
      const d = (e as CustomEvent<{ propId: string; action: "type" | "delete" | "rename" | "edit" | "can-edit"; kind?: string }>).detail;
      if (d.propId !== prop.id || (d.action === "rename" && d.kind !== "column")) return;
      // "Edit formula" from a cell: only for people who may edit the column, and the first menu to answer takes it (a peek's label listens too).
      if (d.action === "edit" || d.action === "can-edit") return void (!schemaLocked && !e.defaultPrevented && (e.preventDefault(), d.action === "edit" && setEditing(true)));
      setOpen(true);
      if (d.action === "delete") askDelete();
    };
    window.addEventListener("pbs:col-action", h);
    return () => window.removeEventListener("pbs:col-action", h);
  });
  useEffect(() => {
    if (!schemaLocked && takePendingRename(prop.id, "column")) (setName(prop.name), (cancelled.current = false), setOpen(true)); // just added: name it now
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prop.id]);
  const live = useRef({ open, name });
  live.current = { open, name };
  useEffect(() => {
    if (isOptimisticId(prop.id)) return () => void (live.current.open && carryRename(live.current.name, false, "column")); // replaced by the real column while naming
    const c = schemaLocked ? null : takeCarry("column");
    if (c?.commit) withImpactCheck("renameColumn", t("table.renameShows", { from: prop.name, to: c.name }), () => onRename(c.name), "rename");
    else if (c) (setName(c.name), (cancelled.current = false), setOpen(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prop.id]);
  const commit = () => {
    const n = name.trim();
    if (n && n !== prop.name && isOptimisticId(prop.id)) carryRename(n, true, "column"); // not saved yet: the real column applies it
    else if (n && n !== prop.name) withImpactCheck("renameColumn", t("table.renameShows", { from: prop.name, to: n }), () => onRename(n), "rename");
    else setName(prop.name);
  };
  return (
    <RP.Root
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        setConfirm(false);
        if (o) (setName(prop.name), (cancelled.current = false));
        else if (!schemaLocked && !cancelled.current) commit();
      }}
    >
      <RP.Trigger data-col-menu={prop.id} title={propHint(prop)} onContextMenu={(e) => (e.preventDefault(), setName(prop.name), (cancelled.current = false), setConfirm(false), setOpen(true))} className="flex h-8 w-full min-w-0 items-center gap-1.5 px-2 text-xs font-medium text-ink-3 outline-none transition-colors hover:bg-hover hover:text-ink-2 focus-visible:text-ink focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-(--accent-mark) data-[state=open]:bg-hover">
        <PropGlyph prop={prop} />
        <span className="truncate">{prop.name}</span>
        {sort ? <span className="text-accent-text" aria-label={sort.dir === "asc" ? t("table.sortedAsc") : t("table.sortedDesc")}>{sort.dir === "asc" ? "↑" : "↓"}</span> : null}
      </RP.Trigger>
      <RP.Portal>
        <RP.Content align="start" sideOffset={2} collisionPadding={12} onEscapeKeyDown={() => (cancelled.current = true)} className={cx(popClass, "w-80! max-h-(--radix-popover-content-available-height) overflow-y-auto overscroll-contain")}>
          {!schemaLocked ? (
            <>
              <PropNameField
                prop={prop}
                name={name}
                onName={setName}
                onEnter={() => (commit(), setOpen(false))}
                onEscape={() => ((cancelled.current = true), setName(prop.name), setOpen(false))}
                onIcon={onIcon}
                trailing={
                  !primary ? (
                    <button type="button" aria-label={t("table.deleteColumn")} title={t("table.deleteColumn")} className="grid size-9 shrink-0 place-items-center rounded-sm border border-line-input text-danger transition-colors hover:bg-danger-soft" onClick={askDelete}>
                      <IconTrash size={16} />
                    </button>
                  ) : undefined
                }
              />
              {confirm && !primary ? (
                <span className="flex items-center gap-2 px-2">
                  <span className="flex-1 text-sm text-ink-2">{t("table.deleteConfirm")}</span>
                  <Button size="sm" variant="danger" onClick={() => (onDelete(), setOpen(false))}>
                    {t("table.delete")}
                  </Button>
                </span>
              ) : null}
              <div className="flex flex-col">
                <p className="px-2 pb-1 text-xs font-medium text-ink-3">{t("table.type")}</p>
                {primary ? (
                  <TypeGrid
                    list={TYPE_LIST.filter((t) => canBeTitle(t))}
                    current={prop.type === "title" ? "text" : prop.type}
                    onPick={(type) => {
                      if (type !== (prop.type === "title" ? "text" : prop.type)) onRetypeTitle(type);
                      setOpen(false);
                    }}
                  />
                ) : (
                  <TypeGrid
                    list={TYPE_LIST}
                    current={prop.type}
                    onPick={(type) => {
                      if (type !== prop.type) {
                        withImpactCheck("changeColumnType", t("table.typeAffects", { name: prop.name, type: tType(type) }), (confirmed) => onType(type, confirmed), undefined, type);
                      }
                      setOpen(false);
                    }}
                  />
                )}
              </div>
            </>
          ) : null}
          <div className={cx("flex flex-col", !schemaLocked && "border-t border-line pt-2")}>
            {!schemaLocked && prop.type !== "title" ? (
              <button type="button" className={typeItem} onClick={() => (setOpen(false), setEditing(true))}>
                <IconPencil size={14} /> {prop.type === "relation" ? t("table.editRelation") : prop.type === "formula" ? tCells("editFormula") : t("table.editProperty")}
              </button>
            ) : null}
            {!schemaLocked && !primary && prop.type !== "title" && !isOptimisticId(prop.id) ? (
              <button type="button" className={typeItem} onClick={() => (setOpen(false), void duplicateProp(prop.id).then((r) => !r.ok && say(r.error ?? t("table.duplicateFailed"))))}>
                <IconCopy size={14} /> {t("table.duplicate")}
              </button>
            ) : null}
            {!schemaLocked && primary ? (
              <button type="button" className={typeItem} onClick={() => (setOpen(false), onTitleSettings())}>
                <IconPencil size={14} /> {t("table.titleSettings")}
              </button>
            ) : null}
            {!schemaLocked && !primary && canBeTitle(prop.type) ? (
              <button type="button" className={typeItem} onClick={() => (setOpen(false), onSetTitle(prop))}>
                <IconPencil size={14} /> {t("table.setAsTitleColumn")}
              </button>
            ) : null}
            {onInsert && !schemaLocked ? (
              <>
                <button type="button" className={typeItem} onClick={() => (onInsert("left"), setOpen(false))}>
                  <IconPlus size={14} /> {t("table.insertLeft")}
                </button>
                <button type="button" className={typeItem} onClick={() => (onInsert("right"), setOpen(false))}>
                  <IconPlus size={14} /> {t("table.insertRight")}
                </button>
              </>
            ) : null}
            <button type="button" className={typeItem} onClick={() => (onSort("asc"), setOpen(false))}>
              <IconSort size={14} /> {t("table.sortAsc")}
            </button>
            <button type="button" className={typeItem} onClick={() => (onSort("desc"), setOpen(false))}>
              <IconSort size={14} /> {t("table.sortDesc")}
            </button>
            {onWrap ? (
              <button type="button" className={typeItem} onClick={() => (onWrap(), setOpen(false))}>
                <IconText size={14} /> {wrap ? t("table.unwrap") : t("table.wrap")}
              </button>
            ) : null}
            {onHide ? (
              <button type="button" className={typeItem} onClick={() => (onHide(), setOpen(false))}>
                <IconEyeOff size={14} /> {t("table.hideInView")}
              </button>
            ) : null}
            {!schemaLocked && primary ? (
              <>
                <button type="button" disabled title={t("table.titleLocked")} className={cx(dangerItem, "cursor-not-allowed opacity-50 hover:bg-transparent")}>
                  <IconTrash size={14} /> {t("table.deleteColumn")}
                </button>
                <p className="px-2 pb-1 text-xs text-ink-3">{t("table.titleNeeded")}</p>
                <button type="button" className={typeItem} aria-expanded={pickTitle} onClick={() => setPickTitle((x) => !x)}>
                  <IconPencil size={14} /> {t("table.setAnother")}
                </button>
                {pickTitle ? (
                  <div className="flex max-h-48 flex-col overflow-y-auto pl-4">
                    {titleCandidates.length ? (
                      titleCandidates.map((c) => (
                        <button key={c.id} type="button" className={typeItem} onClick={() => (setOpen(false), onSetTitle(c))}>
                          <span className="truncate">{c.name}</span>
                          <span className="ml-auto text-xs text-ink-3">{tType(c.type)}</span>
                        </button>
                      ))
                    ) : (
                      <p className="px-2 py-1 text-sm text-ink-3">{t("table.noCandidates")}</p>
                    )}
                  </div>
                ) : null}
              </>
            ) : null}
          </div>
        </RP.Content>
      </RP.Portal>
      {editing ? <PropEditor prop={prop} open onOpenChange={setEditing} /> : null}
      <Dialog
        open={Boolean(impactPrompt)}
        onOpenChange={(o) => !o && setImpactPrompt(null)}
        title={impactPrompt ? t(`table.${impactPrompt.action}`) : t("table.dependents")}
        description={impactPrompt?.description}
      >
        {impactPrompt ? (
          <div className="flex flex-col gap-3">
            <ul className="list-disc pl-5 text-sm text-ink-2">
              {(impactPrompt.action === "renameColumn" ? renameNoticeLines : impactSummaryLines)(impactPrompt.impact).map((line) => (
                <li key={line}>{line}</li>
              ))}
              <ApiTokenNotice impact={impactPrompt.impact} />
            </ul>
            {impactPrompt.changed ? <p role="alert" className="text-sm text-danger-ink">{t("table.changedMeanwhile")}</p> : null}
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="ghost" onClick={() => setImpactPrompt(null)}>
                {t("cancel")}
              </Button>
              <Button
                variant={impactPrompt.action === "deleteColumn" ? "danger" : "primary"}
                onClick={() => void confirmImpact()}
              >
                {t(`table.${impactPrompt.action}`)}
              </Button>
            </div>
          </div>
        ) : null}
      </Dialog>
    </RP.Root>
  );
}

