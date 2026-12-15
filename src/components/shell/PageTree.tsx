"use client";

import { DropdownMenu as DM } from "radix-ui";
import { AnimatePresence, motion } from "motion/react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useOptimistic, useRef, useState, useTransition, type CSSProperties, type ReactNode, type RefObject, type SyntheticEvent } from "react";
import { useDndMonitor, useDraggable, type DragEndEvent, type DragMoveEvent, type DragStartEvent } from "@dnd-kit/core";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { createPage, duplicatePage, movePage, setFavorite, trashPage } from "@/server/actions";
import { IconButton } from "@/components/ui/Button";
import { IconArrowUpRight, IconChevronRight, IconCopy, IconDashboard, IconMore, IconPage, IconPlus, IconStar, IconTable, IconTrash } from "@/components/ui/icons";
import { AddMenu } from "@/components/database/AddMenu";
import { cx } from "@/components/ui/cx";
import { TeamspaceDropTarget } from "@/components/people/TeamspaceDropTarget";
import { DragCard, handles, isDragging, noNativeDrag, useDnd, type DragData } from "@/components/dnd/DndProvider";
import { useMotionTokens } from "@/lib/motion";
import { placement, treeHit, treeShifts, type Box, type Placement, type TreeItemKind, type TreeRow } from "@/lib/dnd";
import { buildTrees, movePageRows, type PageMove, type TreeNode } from "@/lib/tree";
import type { Sidebar } from "@/server/pages";

/* ---------- shared state: favourites and the (optimistic) page trees ---------- */

type Ctx = {
  favIds: Set<string>;
  trees: Map<string, TreeNode[]>;
  parents: Map<string, string | null>;
  /** Moves a page at once in every tree, then on the server; the server's answer replaces the guess. */
  move: (m: PageMove) => void;
};
const TreeCtx = createContext<Ctx | null>(null);
export const useTree = () => useContext(TreeCtx)!;

export function TreeProvider({ sidebar, children }: { sidebar: Sidebar; children: ReactNode }) {
  const [pages, guess] = useOptimistic(sidebar.pages, (rows: Sidebar["pages"], m: PageMove) => movePageRows(rows, m));
  const [, start] = useTransition();
  const trees = useMemo(() => buildTrees(pages), [pages]);
  const parents = useMemo(() => new Map(pages.map((p) => [p.id, p.parentId])), [pages]);
  const ctx: Ctx = {
    favIds: new Set(sidebar.favorites.map((f) => f.id)),
    trees,
    parents,
    move: (m) =>
      start(async () => {
        guess(m);
        const r = await movePage(m);
        if (!r.ok) alert(r.error);
      }),
  };
  return <TreeCtx.Provider value={ctx}>{children}</TreeCtx.Provider>;
}

/* ---------- which rows are open: one set per tree, so the sidebar and a teamspace page open independently ---------- */

/** `ready`: the remembered rows have been restored, so later opening and closing animates (the first paint doesn't). */
/** `sidebar`: this is the app sidebar's tree, which owns the gliding current-page fill (Shell's SidebarPill). */
type Expansion = { expanded: Set<string>; toggle: (id: string, open?: boolean) => void; scope: string; ready: boolean; sidebar: boolean };
const ExpansionCtx = createContext<Expansion | null>(null);
const useExpansion = () => useContext(ExpansionCtx)!;

/**
 * One page tree. `storageKey` remembers open rows across visits (and names the tree for drag and drop);
 * `followActive` also opens the ancestors of the page being viewed.
 */
export function ExpansionProvider({ storageKey, followActive = false, children }: { storageKey: string; followActive?: boolean; children: ReactNode }) {
  const pathname = usePathname();
  const { parents } = useTree();
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [ready, setReady] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    try {
      setExpanded(new Set(JSON.parse(localStorage.getItem(storageKey) ?? "[]")));
    } catch {}
    const raf = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(raf);
  }, [storageKey]);

  const activeId = followActive && pathname.startsWith("/p/") ? pathname.slice(3) : null;
  useEffect(() => {
    if (!activeId) return;
    setExpanded((prev) => {
      const next = new Set(prev);
      for (let cur = parents.get(activeId) ?? null; cur; cur = parents.get(cur) ?? null) next.add(cur);
      return next.size === prev.size ? prev : next;
    });
  }, [activeId, parents]);

  const value: Expansion = {
    expanded,
    ready,
    sidebar: followActive,
    scope: storageKey,
    toggle: (id, open) =>
      setExpanded((prev) => {
        const next = new Set(prev);
        if (open ?? !next.has(id)) next.add(id);
        else next.delete(id);
        localStorage.setItem(storageKey, JSON.stringify([...next].slice(-500)));
        return next;
      }),
  };
  useTreeDrag(root, value);
  return (
    <ExpansionCtx.Provider value={value}>
      <div ref={root} className="relative">
        {children}
        <div aria-hidden data-insertion-line className="insertion-line opacity-0" />
      </div>
    </ExpansionCtx.Provider>
  );
}

/* ---------- dragging a row inside its tree (the gap maths is src/lib/dnd.ts) ---------- */

type Anchor = { id: string; where: "before" | "after" } | { home: string | null };
type TreeDrag = {
  id: string;
  depth: number;
  els: HTMLElement[];
  items: (Box & { kind: TreeItemKind })[];
  /** The dragged block: its row and open children, items[b0..b1]. */
  b0: number;
  b1: number;
  /** Visible rows without the block. */
  rows: TreeRow[];
  origin: Placement;
  /** The gap: the block sits right before items[at]. */
  at: number;
  anchor: Anchor | null;
  nest: string | null;
  header: HTMLElement | null;
  hold: { id: string; timer: ReturnType<typeof setTimeout> } | null;
  inside: boolean;
  pointer: { x: number; y: number } | null;
  off: () => void;
};

const NEST_HOLD_MS = 500;
/** The sidebar grid (globals.css "Sidebar grid"): --sb-step per level; the icon column starts after --sb-lead + --sb-chev. */
const INDENT = 16;
const ICON_X = 2 + 18;
/** Pages under a teamspace row sit one level in; My pages' sit under its section label. */
const baseOf = (home: string | null) => (home ? 1 : 0);

const rowOf = (el: HTMLElement): TreeRow => ({ id: el.dataset.id!, parentId: el.dataset.parent || null, home: el.dataset.home || null, depth: Number(el.dataset.depth) });
const isRow = (el: HTMLElement | undefined) => el?.dataset.treeItem === "row";
/** Layout top inside `root`, ignoring transforms (offsetTop), so a moving row measures where it really is. */
function topWithin(el: HTMLElement, root: HTMLElement) {
  let y = 0;
  for (let cur: HTMLElement | null = el; cur && cur !== root; cur = cur.offsetParent as HTMLElement | null) y += cur.offsetTop;
  return y;
}
const sameAnchor = (a: Anchor | null, b: Anchor | null) => JSON.stringify(a) === JSON.stringify(b);
const samePlace = (a: Placement, b: Placement) => a.parentId === b.parentId && a.home === b.home && a.beforeId === b.beforeId && a.afterId === b.afterId;

/**
 * macOS-style tree dragging. The dragged row (with its open children) is the dimmed placeholder; it slides to the
 * gap under the pointer while the rows in between slide aside on the list spring. Holding the middle of a row for
 * 500 ms nests into it (highlight, and a collapsed page springs open, like Finder's spring-loaded folders); a
 * section header takes the page at its top level. Everything moves by transform, set straight on the elements,
 * so React renders nothing while the pointer moves.
 */
function useTreeDrag(root: RefObject<HTMLDivElement | null>, expansion: Expansion) {
  const { move } = useTree();
  const { announce } = useDnd();
  const st = useRef<TreeDrag | null>(null);
  const latest = useRef(expansion);
  useLayoutEffect(() => {
    latest.current = expansion;
  });
  const own = (e: { active: { data: { current?: unknown } } }) => (e.active.data.current as DragData | undefined)?.tree === expansion.scope;

  const placeOf = (d: TreeDrag, a: Anchor | null): Placement | null =>
    !a ? null : "home" in a ? { parentId: null, home: a.home, beforeId: null, afterId: null, depth: 0 } : placement(d.rows, a.id, a.where);

  function measure(d: TreeDrag) {
    const r = root.current!;
    d.els = [...r.querySelectorAll<HTMLElement>("[data-tree-item]")];
    d.items = d.els.map((el) => ({ top: topWithin(el, r), height: el.offsetHeight, kind: el.dataset.treeItem as TreeItemKind }));
    d.b0 = d.els.findIndex((el) => isRow(el) && el.dataset.id === d.id);
    d.b1 = d.b0;
    while (isRow(d.els[d.b1 + 1]) && Number(d.els[d.b1 + 1].dataset.depth) > d.depth) d.b1++;
    d.rows = d.els.flatMap((el, i) => (isRow(el) && (i < d.b0 || i > d.b1) ? [rowOf(el)] : []));
    // Find the gap again from what it was anchored to (rows may have opened since).
    const a = d.anchor;
    const i = !a ? -1 : "home" in a ? d.els.findIndex((el) => el.dataset.treeItem === "empty" && (el.dataset.home || null) === a.home) : d.els.findIndex((el) => isRow(el) && el.dataset.id === a.id);
    if (i < 0) {
      d.anchor = null;
      d.at = d.b0;
    } else d.at = a && "where" in a && a.where === "after" ? i + 1 : i;
    for (let k = d.b0; k <= d.b1; k++) d.els[k].setAttribute("data-lifted", "");
  }

  const lineEl = () => root.current?.querySelector<HTMLElement>(":scope > [data-insertion-line]");

  function apply(d: TreeDrag) {
    const s = treeShifts(d.items, d.b0, d.b1, d.at);
    const p = placeOf(d, d.anchor);
    const dx = p ? (baseOf(p.home) + p.depth - baseOf(d.els[d.b0].dataset.home || null) - d.depth) * INDENT : 0;
    d.els.forEach((el, i) => {
      const x = i >= d.b0 && i <= d.b1 ? dx : 0;
      el.style.transform = s[i] || x ? `translate3d(${x}px, ${s[i]}px, 0)` : "";
    });
    // macOS insertion point at the top of the gap, indented to the depth the page will land at.
    const line = lineEl();
    if (!line) return;
    const show = Boolean(p && !d.nest && !d.header);
    if (p) {
      const appearing = show && line.style.opacity !== "1";
      if (appearing) line.style.transition = "none"; // appear in place, then glide between gaps
      line.style.transform = `translate3d(${ICON_X + (baseOf(p.home) + p.depth) * INDENT}px, ${d.items[d.b0].top + s[d.b0]}px, 0)`;
      if (appearing) void line.offsetWidth, (line.style.transition = "");
    }
    line.style.opacity = show ? "1" : "0";
  }

  const flag = (el: HTMLElement | null | undefined, on: boolean) => (on ? el?.setAttribute("data-over", "") : el?.removeAttribute("data-over"));
  const rowEl = (d: TreeDrag, id: string) => d.els.find((el) => isRow(el) && el.dataset.id === id);
  const setNest = (d: TreeDrag, id: string | null) => {
    if (d.nest === id) return;
    if (d.nest) flag(rowEl(d, d.nest), false);
    d.nest = id;
    if (id) flag(rowEl(d, id), true);
    apply(d);
  };
  const setHeader = (d: TreeDrag, el: HTMLElement | null) => {
    if (d.header === el) return;
    flag(d.header, false);
    d.header = el;
    flag(el, true);
    apply(d);
  };
  const clearHold = (d: TreeDrag) => {
    if (d.hold) clearTimeout(d.hold.timer);
    d.hold = null;
  };
  const say = (d: TreeDrag) => {
    const a = d.anchor;
    if (!a) return;
    if ("home" in a) return announce("At the top of an empty section.");
    announce(`${a.where === "before" ? "Before" : "After"} ${rowEl(d, a.id)?.dataset.title || "Untitled"}.`);
  };

  function start(e: DragStartEvent) {
    const r = root.current;
    const data = e.active.data.current as DragData;
    const el = r?.querySelector<HTMLElement>(`[data-tree-item="row"][data-id="${data.page!.id}"]`);
    if (!r || !el) return;
    const d: TreeDrag = { id: data.page!.id, depth: Number(el.dataset.depth), els: [], items: [], b0: 0, b1: 0, rows: [], origin: null!, at: 0, anchor: null, nest: null, header: null, hold: null, inside: true, pointer: null, off: () => {} };
    const ev = e.activatorEvent;
    if (ev instanceof MouseEvent) d.pointer = { x: ev.clientX, y: ev.clientY };
    else if (typeof TouchEvent !== "undefined" && ev instanceof TouchEvent && ev.touches[0]) d.pointer = { x: ev.touches[0].clientX, y: ev.touches[0].clientY };
    if (d.pointer) {
      const onPointer = (p: PointerEvent) => void (d.pointer = { x: p.clientX, y: p.clientY });
      const onTouch = (t: TouchEvent) => void (t.touches[0] && (d.pointer = { x: t.touches[0].clientX, y: t.touches[0].clientY }));
      window.addEventListener("pointermove", onPointer, { passive: true });
      window.addEventListener("touchmove", onTouch, { passive: true });
      d.off = () => {
        window.removeEventListener("pointermove", onPointer);
        window.removeEventListener("touchmove", onTouch);
      };
    }
    measure(d);
    const all = d.els.filter(isRow).map(rowOf);
    const me = all.find((x) => x.id === d.id)!;
    const sibs = all.filter((x) => x.parentId === me.parentId && (me.parentId !== null || x.home === me.home));
    const j = sibs.indexOf(me);
    d.origin = { parentId: me.parentId, home: me.home, beforeId: sibs[j - 1]?.id ?? null, afterId: sibs[j + 1]?.id ?? null, depth: me.depth };
    r.setAttribute("data-tree-dragging", "");
    st.current = d;
  }

  function moved(e: DragMoveEvent) {
    const d = st.current;
    const r = root.current;
    if (!d || !r) return;
    const rect = e.active.rect.current.translated;
    const p = d.pointer ?? (rect ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 } : null);
    if (!p) return;
    const box = r.getBoundingClientRect();
    d.inside = !e.over && p.x >= box.left - 8 && p.x <= box.right + 8 && p.y >= box.top - 24 && p.y <= box.bottom + 24;
    if (!d.inside) {
      // Off the tree (or over Trash, a teamspace on the page...): everything slides back home.
      clearHold(d);
      setNest(d, null);
      setHeader(d, null);
      if (d.anchor || d.at !== d.b0) {
        d.anchor = null;
        d.at = d.b0;
        apply(d);
      }
      return;
    }
    const hit = treeHit(d.items, d.b0, d.b1, d.at, p.y - box.top);
    if (hit.type === "keep") return clearHold(d);
    const el = d.els[hit.index];
    if (hit.type === "gap") {
      clearHold(d);
      setNest(d, null);
      setHeader(d, null);
      const anchor: Anchor = el.dataset.treeItem === "empty" ? { home: el.dataset.home || null } : { id: el.dataset.id!, where: hit.where };
      if (hit.at === d.at && sameAnchor(anchor, d.anchor)) return;
      d.at = hit.at;
      d.anchor = anchor;
      apply(d);
      return say(d);
    }
    if (el.dataset.treeItem === "header") {
      clearHold(d);
      setNest(d, null);
      if (d.header !== el) announce(`Into ${el.dataset.title}, at the top level.`);
      return setHeader(d, el);
    }
    setHeader(d, null);
    const id = el.dataset.id!;
    if (d.nest === id || d.hold?.id === id) return;
    clearHold(d);
    setNest(d, null);
    d.hold = {
      id,
      timer: setTimeout(() => {
        if (st.current !== d) return;
        d.hold = null;
        setNest(d, id);
        announce(`Inside ${el.dataset.title || "Untitled"}.`);
        // Spring-loaded: a collapsed page opens while you hold it.
        if (el.dataset.kids !== undefined && !latest.current.expanded.has(id)) latest.current.toggle(id, true);
      }, NEST_HOLD_MS),
    };
  }

  function finish(e: DragEndEvent | null) {
    const d = st.current;
    if (!d) return;
    st.current = null;
    d.off();
    clearHold(d);
    root.current?.removeAttribute("data-tree-dragging"); // first: the rows below snap home without a transition
    const line = lineEl();
    if (line) line.style.opacity = "0";
    for (const el of d.els) {
      el.style.transform = "";
      el.removeAttribute("data-lifted");
      el.removeAttribute("data-over");
    }
    if (!e || e.over || !d.inside) return; // cancelled, or a target outside the tree (Trash...) took it
    const pageId = d.id;
    if (d.header) return move({ pageId, parentId: null, teamspaceId: d.header.dataset.home || null });
    if (d.nest) {
      latest.current.toggle(d.nest, true);
      return move({ pageId, parentId: d.nest, teamspaceId: rowEl(d, d.nest)?.dataset.home || null });
    }
    const p = placeOf(d, d.anchor);
    if (!p || samePlace(p, d.origin)) return;
    move({ pageId, parentId: p.parentId, teamspaceId: p.home, beforeId: p.beforeId, afterId: p.afterId });
  }

  useDndMonitor({
    onDragStart: (e) => own(e) && start(e),
    onDragMove: (e) => own(e) && moved(e),
    onDragEnd: (e) => own(e) && finish(e),
    onDragCancel: (e) => own(e) && finish(null),
  });

  // A row sprang open mid-drag: measure again and redraw the gap.
  useLayoutEffect(() => {
    const d = st.current;
    if (!d) return;
    measure(d);
    apply(d);
  }, [expansion.expanded]); // eslint-disable-line react-hooks/exhaustive-deps
}

/* ---------- a home: a teamspace or My pages ---------- */

const LIST_SPRING = { duration: 400, easing: "var(--ease-spring-list)" };
/**
 * A row's hover actions. With a mouse they float over the end of the row (painted as the row's own fill,
 * `--row-fill`, over the surface under the tree: globals.css "[data-row-actions]") instead of holding 56 px of it,
 * so titles use the full width and only lose their end while the row is hovered.
 * On touch screens they stay in the row and always show.
 */
const ACTIONS =
  "flex items-center gap-0.5 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 has-[[data-state=open]]:opacity-100 pointer-coarse:opacity-100 pointer-fine:absolute pointer-fine:inset-y-0 pointer-fine:right-0 pointer-fine:rounded-r-sm pointer-fine:pr-0.5 pointer-fine:pl-1";
/** A row's fill as a variable, so the floating actions can paint the same fill: hover, menu open, current page. */
const ROW_FILL = "bg-(--row-fill) [--row-fill:transparent] hover:[--row-fill:var(--hover)] has-[[data-state=open]]:[--row-fill:var(--hover)]";
/** The small ghost icon buttons inside ACTIONS. */
const ACTION_BTN = "size-6 rounded-xs text-ink-3 hover:text-ink";
/** Keeps a press on a row's buttons from picking the row up. */
const stop = { onMouseDown: (e: SyntheticEvent) => e.stopPropagation(), onTouchStart: (e: SyntheticEvent) => e.stopPropagation() };

/**
 * `href` turns the label into a link (a teamspace's overview). The header takes dropped pages and people
 * (TeamspaceDropTarget); with `sortable` the whole section drags by its header to reorder (Shell's WorkspaceTree).
 * `roots` defaults to the sidebar's (optimistic) tree for that home.
 */
export function HomeSection({ label, icon, href, teamspaceId, roots, sortable = false, showProgress }: { label: string; icon?: ReactNode; href?: string; teamspaceId: string | null; roots?: TreeNode[]; sortable?: boolean; showProgress?: boolean }) {
  const pathname = usePathname();
  const { scope, expanded, toggle, ready } = useExpansion();
  const { trees } = useTree();
  const list = roots ?? trees.get(teamspaceId ? `ts:${teamspaceId}` : "mine") ?? [];
  const active = Boolean(href) && pathname === href;
  // Notion: a section is open by default; the set remembers the ones the person closed (per tree, in localStorage).
  const closedKey = `closed:${teamspaceId ?? "mine"}`;
  const open = !expanded.has(closedKey);
  // Opening a page inside a closed section opens the section, so the current page is always visible.
  const holdsActive = useMemo(() => {
    const id = /^\/p\/([0-9a-f-]{36})/.exec(pathname)?.[1];
    if (!id) return false;
    const has = (ns: TreeNode[]): boolean => ns.some((n) => n.id === id || has(n.children));
    return has(list);
  }, [pathname, list]);
  // Only when the current page changes: the person can still close the section while on a page in it.
  const lastPath = useRef<string | null>(null);
  useEffect(() => {
    // Wait for the saved state (localStorage) so a section saved as closed still opens on first load.
    if (!ready || lastPath.current === pathname || !holdsActive) return;
    lastPath.current = pathname;
    if (expanded.has(closedKey)) toggle(closedKey, false);
  }, [ready, pathname, holdsActive, closedKey, expanded, toggle]);
  const s = useSortable({
    id: `${scope}:ts:${teamspaceId}`,
    disabled: !(sortable && teamspaceId),
    transition: LIST_SPRING,
    data: {
      kind: "teamspace",
      id: teamspaceId ?? undefined,
      label,
      scope: `${scope}:ts`,
      accepts: ["teamspace"],
      overlay: () => (
        <DragCard className="text-sm text-ink">
          {icon ? <span className="w-4 text-center text-sm">{icon}</span> : null}
          <span className="truncate">{label}</span>
        </DragCard>
      ),
    } satisfies DragData & { accepts: DragData["kind"][] },
  });
  const drag = sortable && teamspaceId;
  const h = handles(drag ? s.listeners : undefined, true);
  return (
    <div ref={s.setNodeRef} style={{ transform: CSS.Translate.toString(s.transform), transition: s.transition }} className={cx("flex flex-col", s.isDragging && "opacity-40")}>
      <TeamspaceDropTarget teamspaceId={teamspaceId} name={label} tree={scope}>
        <div
          data-tree-item="header"
          data-home={teamspaceId ?? ""}
          data-title={label}
          {...noNativeDrag}
          {...h.pointer}
          data-active={active || undefined}
          className={cx(
            // A teamspace is a row (its icon on the icon column); My pages is a section label.
            teamspaceId ? "sb-row font-medium" : "sb-section",
            "drop-target group",
            ROW_FILL,
            active && "bg-transparent! [--row-fill:var(--accent-soft)]!",
            drag && "touch-manipulation select-none",
          )}
        >
          {active ? <ActiveFill /> : null}
          <button type="button" tabIndex={-1} aria-hidden onClick={() => toggle(closedKey)} className={cx("sb-chev", !teamspaceId && SECTION_CHEV)}>
            <IconChevronRight size={14} className={cx("transition-transform duration-200 motion-reduce:transition-none", open && "rotate-90")} />
          </button>
          {teamspaceId ? <span className="sb-ico">{icon}</span> : null}
          {/* Notion: clicking a section's name opens or closes it; the overview is the ↗ action. */}
          <button
            type="button"
            ref={drag ? s.setActivatorNodeRef : undefined}
            title={label}
            aria-expanded={open}
            onClick={() => toggle(closedKey)}
            {...(drag ? { "aria-roledescription": "draggable teamspace", "aria-describedby": s.attributes["aria-describedby"], ...h.keys } : {})}
            className={cx(teamspaceId && "sb-label", "min-w-0 cursor-pointer truncate rounded-xs text-left")}
          >
            {label}
          </button>
          <span {...stop} data-row-actions className={ACTIONS}>
            {href ? (
              <Link href={href} aria-label={`Open ${label}`} title={`Open ${label}`} aria-current={active ? "page" : undefined} className={cx(ACTION_BTN, "grid size-6 place-items-center rounded-xs")}>
                <IconArrowUpRight size={14} />
              </Link>
            ) : null}
            <AddMenu
              teamspaceId={teamspaceId}
              showProgress={showProgress}
              trigger={<IconButton label={`Add to ${label}`} noTooltip icon={<IconPlus size={14} />} size="sm" className={ACTION_BTN} />}
            />
          </span>
        </div>
      </TeamspaceDropTarget>
      {!open ? null : list.length ? (
        list.map((n) => <Row key={n.id} node={n} depth={0} />)
      ) : (
        <p data-tree-item="empty" data-home={teamspaceId ?? ""} style={{ "--sb-depth": baseOf(teamspaceId) } as CSSProperties} className="sb-row text-sm text-ink-3!">
          <span className="sb-ico" />
          <span className="sb-label">No pages</span>
        </p>
      )}
    </div>
  );
}

/** A section label's chevron shows on hover or focus (Notion); always on touch. */
const SECTION_CHEV = "opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 pointer-coarse:opacity-100";

/**
 * A sidebar section label (Favorites, Teamspaces, Shared with me) that opens and closes its group like Notion:
 * click the label or its hover chevron. Closed sections are `closed:section:<id>` in the tree's expansion set.
 */
export function SectionLabel({ id, label, actions, children }: { id: string; label: string; actions?: ReactNode; children: ReactNode }) {
  const { expanded, toggle } = useExpansion();
  const key = `closed:section:${id}`;
  const open = !expanded.has(key);
  return (
    <div className="flex flex-col">
      <div className="sb-section group">
        <button type="button" tabIndex={-1} aria-hidden onClick={() => toggle(key)} className={cx("sb-chev", SECTION_CHEV)}>
          <IconChevronRight size={14} className={cx("transition-transform duration-200 motion-reduce:transition-none", open && "rotate-90")} />
        </button>
        <button type="button" aria-expanded={open} onClick={() => toggle(key)} className="min-w-0 cursor-pointer truncate rounded-xs text-left">
          {label}
        </button>
        {actions ? <span className="sb-section-actions">{actions}</span> : null}
      </div>
      {open ? children : null}
    </div>
  );
}

/* ---------- one page row ---------- */

const PageGlyph = ({ node }: { node: TreeNode }) => (
  <span className="sb-ico">
    {node.iconEmoji ?? (node.kind === "database" ? <IconTable size={16} /> : node.kind === "dashboard" ? <IconDashboard size={16} /> : <IconPage size={16} />)}
  </span>
);

/**
 * The current row's fill. In the app sidebar there is one, and as the current page changes it glides from the old
 * row to the new one (layoutId) on the layout spring; reduced motion moves it at once. Other trees get a still fill.
 */
export function SidebarPill() {
  const t = useMotionTokens();
  return <motion.span layoutId="sb-active" transition={t.move.layout} aria-hidden className="sb-pill" />;
}
function ActiveFill() {
  return useExpansion().sidebar ? <SidebarPill /> : <span aria-hidden className="sb-pill" />;
}

/**
 * A row's open children. Height and opacity ease open and shut on the list spring (ζ 1, no overshoot), clipped
 * only while they move so focus rings and dragged rows aren't cut off. Instant on the first paint, mid-drag
 * (the drag measures rows at once) and with reduced motion (a fade).
 */
function Kids({ children }: { children: ReactNode }) {
  const t = useMotionTokens();
  const { ready } = useExpansion();
  const ref = useRef<HTMLDivElement>(null);
  // Mounted at full size (no animation frame needed) before the remembered rows are restored or mid-drag.
  const still = !ready || isDragging();
  return (
    <motion.div
      ref={ref}
      data-tree-kids
      data-moving={still ? undefined : ""}
      initial={still ? false : { height: 0, opacity: 0 }}
      animate={{ height: "auto", opacity: 1 }}
      exit={{ height: 0, opacity: 0 }}
      transition={isDragging() ? { duration: 0 } : t.transition.list}
      onAnimationStart={() => ref.current?.setAttribute("data-moving", "")}
      onAnimationComplete={() => ref.current?.removeAttribute("data-moving")}
      className="data-moving:overflow-hidden"
    >
      {children}
    </motion.div>
  );
}

function Row({ node, depth }: { node: TreeNode; depth: number }) {
  const router = useRouter();
  const pathname = usePathname();
  const { expanded, toggle, scope } = useExpansion();
  const [, start] = useTransition();
  const open = expanded.has(node.id);
  const active = pathname === `/p/${node.id}`;
  const title = node.title || "Untitled";
  const level = baseOf(node.teamspaceId) + depth;
  const { attributes, listeners, setNodeRef, setActivatorNodeRef } = useDraggable({
    id: `${scope}:${node.id}`,
    data: {
      kind: "page",
      label: title,
      tree: scope,
      page: { id: node.id, title: node.title },
      // A copy of the row: same indent, glyph and title.
      overlay: () => (
        <DragCard style={{ paddingLeft: `calc(var(--sb-lead) + var(--sb-chev) + ${level} * var(--sb-step))` }}>
          <PageGlyph node={node} />
          <span className="truncate">{title}</span>
        </DragCard>
      ),
    } satisfies DragData,
  });

  const h = handles(listeners, true);
  return (
    <>
      <div
        ref={setNodeRef}
        data-tree-item="row"
        data-id={node.id}
        data-depth={depth}
        data-parent={depth ? (node.parentId ?? "") : ""}
        data-home={node.teamspaceId ?? ""}
        data-title={title}
        data-kids={node.children.length ? "" : undefined}
        {...noNativeDrag}
        {...h.pointer}
        data-active={active || undefined}
        style={{ "--sb-depth": level } as CSSProperties}
        className={cx("sb-row drop-target group touch-manipulation select-none", ROW_FILL, active && "bg-transparent! [--row-fill:var(--accent-soft)]!")}
      >
        {active ? <ActiveFill /> : null}
        <button
          type="button"
          aria-label={open ? "Collapse" : "Expand"}
          aria-expanded={node.children.length ? open : undefined}
          onClick={() => toggle(node.id)}
          className={cx("sb-chev", !node.children.length && "invisible")}
        >
          <IconChevronRight size={14} className={cx("transition-transform duration-200 motion-reduce:transition-none", open && "rotate-90")} />
        </button>
        <Link
          ref={setActivatorNodeRef}
          href={`/p/${node.id}`}
          title={title}
          className="sb-link"
          aria-current={active ? "page" : undefined}
          aria-roledescription="draggable page"
          aria-describedby={attributes["aria-describedby"]}
          {...h.keys}
        >
          <PageGlyph node={node} />
          <span className="sb-label">{title}</span>
        </Link>
        <span {...stop} data-row-actions className={ACTIONS}>
          <RowMenu node={node} />
          {/* A dashboard shows widgets, not subpages, so it gets no "+". */}
          {node.kind === "dashboard" ? null : node.kind !== "database" ? (
            <AddMenu parentId={node.id} onCreated={() => toggle(node.id, true)} trigger={<IconButton label="Add inside" noTooltip icon={<IconPlus size={14} />} size="sm" className={ACTION_BTN} />} />
          ) : (
          <IconButton
            label="Add a row"
            icon={<IconPlus size={14} />}
            size="sm"
            className={ACTION_BTN}
            onClick={() =>
              start(async () => {
                const r = await createPage({ parentId: node.id });
                if (r.ok) {
                  toggle(node.id, true);
                  router.push(`/p/${r.data}`);
                }
              })
            }
          />
          )}
        </span>
      </div>
      <AnimatePresence initial={false}>
        {open && node.children.length ? (
          <Kids key="kids">
            {node.children.map((c) => (
              <Row key={c.id} node={c} depth={depth + 1} />
            ))}
          </Kids>
        ) : null}
      </AnimatePresence>
    </>
  );
}

/* ---------- row menu ---------- */

const itemClass = "flex h-8 cursor-default items-center gap-2.5 rounded-sm px-2 text-base text-ink outline-none [&_svg]:text-ink-3";

export function RowMenu({ node }: { node: Pick<TreeNode, "id" | "title"> }) {
  const router = useRouter();
  const pathname = usePathname();
  const { favIds } = useTree();
  const fav = favIds.has(node.id);
  const [, start] = useTransition();
  return (
    <DM.Root>
      <DM.Trigger asChild>
        <IconButton label={`More actions for ${node.title || "Untitled"}`} icon={<IconMore size={14} />} size="sm" className={ACTION_BTN} />
      </DM.Trigger>
      <DM.Portal>
        <DM.Content align="start" sideOffset={4} className="pop-in z-50 min-w-48 rounded-md bg-overlay p-1">
          <DM.Item className={itemClass} onSelect={() => start(async () => void (await setFavorite(node.id, !fav)))}>
            <IconStar size={15} /> {fav ? "Remove from Favorites" : "Add to Favorites"}
          </DM.Item>
          <DM.Item
            className={itemClass}
            onSelect={() =>
              start(async () => {
                const r = await duplicatePage(node.id);
                if (r.ok) router.push(`/p/${r.data}`);
              })
            }
          >
            <IconCopy size={15} /> Duplicate
          </DM.Item>
          <DM.Separator className="my-1 h-px bg-line" />
          <DM.Item
            className={itemClass}
            onSelect={() =>
              start(async () => {
                await trashPage(node.id);
                if (pathname === `/p/${node.id}`) router.push("/");
              })
            }
          >
            <IconTrash size={15} /> Move to Trash
          </DM.Item>
        </DM.Content>
      </DM.Portal>
    </DM.Root>
  );
}
