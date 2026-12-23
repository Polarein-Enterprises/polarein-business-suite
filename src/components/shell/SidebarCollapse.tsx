"use client";

/*
 * Collapsible, resizable desktop sidebar (>= 768 px; the phone bottom bar is untouched).
 * State lives on <html> so CSS lays the frame out before paint (globals.css, "Sidebar collapse"):
 *   data-sidebar="collapsed"   sidebar hidden, frame is one wide column
 *   data-sidebar-peek          collapsed sidebar shown as an overlay (hover at the left edge or on the open button)
 *   data-sidebar-resizing      transitions off while dragging
 *   --sidebar-w                full-sidebar width, 200–400 px (>= 1180 px only; the rail stays 64 px)
 * SIDEBAR_SCRIPT (src/lib/sidebar.ts, in the root layout <head>) sets the first and the last from localStorage before the first paint.
 * Cmd/Ctrl+\ toggles, as in Notion.
 * Phones (< 768 px): the same sidebar is an off-canvas drawer, html[data-drawer] (globals.css "Phone drawer"), opened
 * from the top bar's menu button and closed by its backdrop, ×, Escape, a swipe to the left or any navigation.
 */
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useEffect, useSyncExternalStore, type KeyboardEvent, type PointerEvent } from "react";
import { BellMenu } from "@/components/inbox/BellMenu";
import { IconBell } from "@/components/ui/icons";
import { formatKeys, keysOf, matches } from "@/lib/shortcuts";
import { Tooltip } from "@/components/ui/Tooltip";
import { SIDEBAR_DEFAULT as DEFAULT, SIDEBAR_KEY as KEY, SIDEBAR_MAX as MAX, SIDEBAR_MIN as MIN, SIDEBAR_WIDTH_KEY as WIDTH_KEY } from "@/lib/sidebar";

export const SIDEBAR_ID = "app-sidebar";
const OPEN_ID = "app-sidebar-open";
/* ---------- tiny store over the <html> attributes ---------- */

type State = { collapsed: boolean; peek: boolean; drawer: boolean };
const SERVER: State = { collapsed: false, peek: false, drawer: false };
let state: State | null = null;
const listeners = new Set<() => void>();
const html = () => document.documentElement;
const snapshot = () => (state ??= { collapsed: html().dataset.sidebar === "collapsed", peek: false, drawer: false });
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};
function set(next: Partial<State>) {
  state = { ...snapshot(), ...next };
  if (state.collapsed) html().dataset.sidebar = "collapsed";
  else delete html().dataset.sidebar;
  html().toggleAttribute("data-sidebar-peek", state.collapsed && state.peek);
  html().toggleAttribute("data-drawer", state.drawer);
  listeners.forEach((fn) => fn());
}
export const useSidebarState = () => useSyncExternalStore(subscribe, snapshot, () => SERVER);

/** Synchronous: focus() recalculates style, so the control just shown by the <html> attribute is focusable. */
const focusById = (id: string) => document.getElementById(id)?.focus();

/** Movement allowed: neither the OS nor Settings ▸ Motion asks for less. */
const moves = () => !html().dataset.motion?.match(/reduced|off/) && !matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Docking and undocking without animating layout: the grid column snaps once, then the main panel glides from where
 * it was (FLIP, transform only) on the layout spring, and a sidebar coming back from off screen slides in.
 */
function glide(change: () => void) {
  const main = document.getElementById("main");
  const sidebar = document.getElementById(SIDEBAR_ID);
  const hidden = snapshot().collapsed && !snapshot().peek;
  const before = main?.getBoundingClientRect().left ?? 0;
  change();
  if (!main || !sidebar || !moves() || innerWidth < 768) return;
  const opts = { duration: 550, easing: getComputedStyle(html()).getPropertyValue("--ease-spring-layout").trim() || "ease-out" };
  const dx = before - main.getBoundingClientRect().left;
  if (dx) main.animate([{ transform: `translateX(${dx}px)` }, { transform: "none" }], opts);
  if (hidden && !snapshot().collapsed) sidebar.animate([{ transform: "translateX(-100%)" }, { transform: "none" }], opts);
}

function setCollapsed(collapsed: boolean) {
  const sidebar = document.getElementById(SIDEBAR_ID);
  const focusInside = Boolean(sidebar?.contains(document.activeElement));
  glide(() => set({ collapsed, peek: false }));
  try {
    localStorage.setItem(KEY, collapsed ? "collapsed" : "open");
  } catch {}
  // Focus never stays on a control that just disappeared.
  if (collapsed && focusInside) focusById(OPEN_ID);
  if (!collapsed && document.activeElement?.id === OPEN_ID) focusById(`${SIDEBAR_ID}-toggle`);
}
const toggle = () => setCollapsed(!snapshot().collapsed);

export const MENU_ID = "app-menu";
/** The phone drawer. Opening focuses its ×; closing hands focus back to the menu button if it was inside. */
export function setDrawer(drawer: boolean) {
  if (snapshot().drawer === drawer) return;
  const focusInside = Boolean(document.getElementById(SIDEBAR_ID)?.contains(document.activeElement));
  set({ drawer });
  if (drawer) focusById(`${SIDEBAR_ID}-close`);
  else if (focusInside) focusById(MENU_ID);
}

let closeTimer: ReturnType<typeof setTimeout> | undefined;
const peekOpen = () => {
  clearTimeout(closeTimer);
  if (snapshot().collapsed && !snapshot().peek) set({ peek: true });
};
const peekClose = () => {
  clearTimeout(closeTimer);
  closeTimer = setTimeout(() => snapshot().peek && set({ peek: false }), 250);
};

const isMac = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
const shortcut = () => formatKeys(keysOf("sidebar"), isMac());

function SidebarGlyph() {
  return (
    <svg width={16} height={16} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden focusable="false">
      <rect x="2.8" y="3.6" width="14.4" height="12.8" rx="1.6" />
      <path d="M7.8 3.6v12.8" />
    </svg>
  );
}

/** In the sidebar header. Collapses; while peeking it keeps the sidebar open instead. */
export function SidebarToggle() {
  const t = useTranslations("shell.sidebarCollapse");
  const { collapsed } = useSidebarState();
  const label = collapsed ? t("keepOpen") : t("close");
  return (
    <Tooltip content={label} shortcut={shortcut()} side="right">
      <button
        id={`${SIDEBAR_ID}-toggle`}
        type="button"
        aria-label={label}
        aria-expanded={!collapsed}
        aria-controls={SIDEBAR_ID}
        onClick={toggle}
        className="grid size-7 shrink-0 place-items-center rounded-sm text-ink-3 transition-colors hover:bg-hover hover:text-ink"
      >
        <SidebarGlyph />
      </button>
    </Tooltip>
  );
}

/**
 * Notifications (the Inbox), right beside the sidebar button: in the sidebar header while it is open, and
 * floating next to the open button while it is collapsed (`floating`), so it never moves out of reach.
 */
export function InboxButton({ floating = false }: { floating?: boolean }) {
  const t = useTranslations("shell.sidebarCollapse");
  const pathname = usePathname();
  const active = pathname === "/inbox" || pathname.startsWith("/inbox/");
  return (
    <BellMenu
      trigger={
        // No tooltip: it would sit over the menu the click opens. The label names the button.
        <button
          type="button"
          data-tour="inbox"
          aria-label={t("inbox")}
          title={t("inbox")}
          className={
            floating
              ? "app-sidebar-notify size-8 place-items-center rounded-sm border border-line bg-surface-raised text-ink-3 shadow-xs transition-colors hover:bg-hover hover:text-ink"
              : `grid size-7 shrink-0 place-items-center rounded-sm transition-colors hover:bg-hover hover:text-ink ${active ? "text-ink" : "text-ink-3"}`
          }
        >
          <IconBell size={16} />
        </button>
      }
    />
  );
}

/**
 * Once per frame: the shortcut, the floating open button, the hover strip at the left edge,
 * and hover tracking on the sidebar itself while it peeks.
 */
export function SidebarControls() {
  const t = useTranslations("shell.sidebarCollapse");
  const { collapsed } = useSidebarState();
  const pathname = usePathname();
  useEffect(() => setDrawer(false), [pathname]);
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (matches(e, keysOf("sidebar"), isMac())) {
        e.preventDefault();
        toggle();
      } else if (e.key === "Escape" && snapshot().drawer) setDrawer(false);
      else if (e.key === "Escape" && snapshot().peek) set({ peek: false });
    };
    // Drawer: a tap on a link closes it even when the link is the current page; a swipe to the left closes it.
    let start: { x: number; y: number } | null = null;
    const onClick = (e: MouseEvent) => (e.target as Element).closest("a[href]") && setDrawer(false);
    const onTouchStart = (e: TouchEvent) => (start = snapshot().drawer && e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null);
    const onTouchEnd = (e: TouchEvent) => {
      const t = e.changedTouches[0];
      if (start && t && start.x - t.clientX > 60 && Math.abs(t.clientY - start.y) < start.x - t.clientX) setDrawer(false);
      start = null;
    };
    // Widening past the phone layout with the drawer open would leave the page inert (Shell) behind no backdrop.
    const wide = window.matchMedia("(min-width: 768px)");
    const onWide = () => wide.matches && setDrawer(false);
    wide.addEventListener("change", onWide);
    const sidebar = document.getElementById(SIDEBAR_ID);
    window.addEventListener("keydown", onKey);
    sidebar?.addEventListener("mouseenter", peekOpen);
    sidebar?.addEventListener("mouseleave", peekClose);
    sidebar?.addEventListener("click", onClick);
    sidebar?.addEventListener("touchstart", onTouchStart, { passive: true });
    sidebar?.addEventListener("touchend", onTouchEnd, { passive: true });
    return () => {
      wide.removeEventListener("change", onWide);
      window.removeEventListener("keydown", onKey);
      sidebar?.removeEventListener("mouseenter", peekOpen);
      sidebar?.removeEventListener("mouseleave", peekClose);
      sidebar?.removeEventListener("click", onClick);
      sidebar?.removeEventListener("touchstart", onTouchStart);
      sidebar?.removeEventListener("touchend", onTouchEnd);
    };
  }, []);
  return (
    <>
      {/* Phones: the drawer's backdrop (canvas at 75 % under a blur, like a dialog's). Hidden from 768 px. */}
      <button type="button" tabIndex={-1} aria-hidden aria-label={t("closeMenu")} className="app-drawer-backdrop no-tap-area" onClick={() => setDrawer(false)} />
      <div aria-hidden className="app-sidebar-edge" onMouseEnter={peekOpen} onMouseLeave={peekClose} />
      <Tooltip content={t("open")} shortcut={shortcut()} side="right">
        <button
          id={OPEN_ID}
          type="button"
          aria-label={t("open")}
          aria-expanded={!collapsed}
          aria-controls={SIDEBAR_ID}
          onClick={() => setCollapsed(false)}
          onMouseEnter={peekOpen}
          onMouseLeave={peekClose}
          className="app-sidebar-open size-8 place-items-center rounded-sm border border-line bg-surface-raised text-ink-3 shadow-xs transition-colors hover:bg-hover hover:text-ink"
        >
          <SidebarGlyph />
        </button>
      </Tooltip>
      <InboxButton floating />
    </>
  );
}

const clamp = (w: number) => Math.min(MAX, Math.max(MIN, Math.round(w)));
function setWidth(w: number, save: boolean) {
  html().style.setProperty("--sidebar-w", `${w}px`);
  if (save)
    try {
      localStorage.setItem(WIDTH_KEY, String(w));
    } catch {}
}
const currentWidth = () => document.getElementById(SIDEBAR_ID)?.getBoundingClientRect().width ?? DEFAULT;

/** Drag handle on the sidebar's right hairline (full sidebar only). Arrow keys resize; double-click resets. */
export function SidebarResizer() {
  const t = useTranslations("shell.sidebarCollapse");
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget;
    const startX = e.clientX;
    const startW = currentWidth();
    el.setPointerCapture(e.pointerId);
    html().toggleAttribute("data-sidebar-resizing", true);
    const move = (ev: globalThis.PointerEvent) => setWidth(clamp(startW + ev.clientX - startX), false);
    const up = (ev: globalThis.PointerEvent) => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      html().removeAttribute("data-sidebar-resizing");
      setWidth(clamp(startW + ev.clientX - startX), true);
      el.setAttribute("aria-valuenow", String(clamp(currentWidth())));
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === "ArrowLeft" ? -16 : e.key === "ArrowRight" ? 16 : 0;
    if (!step) return;
    e.preventDefault();
    const w = clamp(currentWidth() + step);
    setWidth(w, true);
    e.currentTarget.setAttribute("aria-valuenow", String(w));
  };
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={t("resize")}
      aria-controls={SIDEBAR_ID}
      aria-valuemin={MIN}
      aria-valuemax={MAX}
      aria-valuenow={DEFAULT}
      tabIndex={0}
      title={t("resizeHint")}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
      onDoubleClick={() => setWidth(DEFAULT, true)}
      className="app-sidebar-resizer"
    />
  );
}
