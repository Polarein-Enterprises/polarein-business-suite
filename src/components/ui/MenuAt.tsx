"use client";

/*
 * Right-click menus, as Notion (Aman, 21 Dec 2026): an item's own ⋯ menu, opened at the pointer. Only an item
 * with a menu calls preventDefault, so empty space, plain text, a field being typed in, links inside an item and
 * selected text keep the browser's own menu. The menu is a Radix DropdownMenu anchored to a 0×0 point, so the
 * ⋯ menu's DM.Item children render unchanged in it, with the same focus handling and viewport collision.
 */
import { DropdownMenu as DM } from "radix-ui";
import { useEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { menuClass } from "@/components/database/AddMenu";

/** A contextmenu event, React's or the DOM's. */
type MenuEvent = { target: EventTarget | null; currentTarget: EventTarget | null; clientX: number; clientY: number; preventDefault(): void; stopPropagation(): void };
export type MenuPoint<T = undefined> = { x: number; y: number; from: HTMLElement; data: T };

const FIELD = 'input:not([type=checkbox]):not([type=radio]), textarea, select, [contenteditable=""], [contenteditable="true"]';

/* What had focus just before the right-click (or Shift+F10): a field the person was already typing in keeps the browser's menu (paste, spelling); a field that only shows the item's value, like a table row's title, gets the item's menu. */
let typingIn: Element | null = null;
if (typeof window !== "undefined") {
  const note = () => void (typingIn = document.activeElement);
  window.addEventListener("pointerdown", note, true);
  window.addEventListener("keydown", note, true);
}

/** True when the browser's menu should show instead: a field being typed in, a link inside the item, or selected text was hit. */
export function nativeMenuWanted(e: MenuEvent) {
  const t = e.target as HTMLElement;
  const item = e.currentTarget as HTMLElement;
  const inside = (el: Element | null | undefined) => Boolean(el && el !== item && item.contains(el));
  const field = t.closest?.(FIELD);
  if (inside(field) && field!.contains(typingIn)) return true;
  // data-item-link: the link is the item itself (a card's title link covers the card).
  if (inside(t.closest?.("a[href]:not([data-item-link])"))) return true;
  const s = window.getSelection();
  return Boolean(s && !s.isCollapsed && s.containsNode(t, true));
}

/** State for one right-click menu. `open(e, data)` is the item's onContextMenu; data says which item was hit. */
export function useMenuAt<T = undefined>() {
  const [at, setAt] = useState<MenuPoint<T> | null>(null);
  const open = (e: MenuEvent, data: T) => {
    if (nativeMenuWanted(e)) return false;
    e.preventDefault();
    e.stopPropagation(); // an item inside another item: the inner one's menu wins
    const from = e.currentTarget as HTMLElement;
    let { clientX: x, clientY: y } = e;
    // Shift+F10 and the menu key can fire at 0,0: open under the item instead.
    if (!x && !y) {
      const r = from.getBoundingClientRect();
      x = r.left;
      y = r.bottom;
    }
    setAt({ x, y, from, data });
    return true;
  };
  return { at, open, close: () => setAt(null) };
}

export function MenuAt<T>({ at, close, className, children }: { at: MenuPoint<T> | null; close: () => void; className?: string; children: ReactNode }) {
  if (!at) return null;
  return (
    <DM.Root key={`${at.x},${at.y}`} open modal={false} onOpenChange={(o) => !o && close()}>
      {/* The anchor point lives in <body>, so a transformed or clipped ancestor can't move it. */}
      {createPortal(
        <DM.Trigger asChild>
          <span aria-hidden style={{ position: "fixed", left: at.x, top: at.y, width: 0, height: 0, pointerEvents: "none" }} />
        </DM.Trigger>,
        document.body,
      )}
      <DM.Portal>
        <DM.Content
          align="start"
          sideOffset={2}
          collisionPadding={8}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            if (at.from.isConnected) at.from.focus({ preventScroll: true });
          }}
          className={className ?? menuClass}
        >
          {children}
        </DM.Content>
      </DM.Portal>
    </DM.Root>
  );
}

/**
 * Drop-in for an item's ⋯ menu (DM.Root + Trigger + Portal + Content): the same items also open on right-click
 * anywhere on the item, the trigger's closest `item` ancestor (a CSS selector such as "li" or "tr").
 */
export function ItemMenu({ item, trigger, className, align = "end", modal, children }: { item: string; trigger: ReactElement; className?: string; align?: "start" | "end"; modal?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLSpanElement>(null);
  const { at, open, close } = useMenuAt();
  const openRef = useRef(open);
  useEffect(() => void (openRef.current = open));
  useEffect(() => {
    const el = ref.current?.closest<HTMLElement>(item);
    if (!el) return;
    const on = (e: MouseEvent) => void (!e.defaultPrevented && openRef.current(e, undefined));
    el.addEventListener("contextmenu", on);
    return () => el.removeEventListener("contextmenu", on);
  }, [item]);
  return (
    <span ref={ref} className="contents">
      <DM.Root modal={modal}>
        <DM.Trigger asChild>{trigger}</DM.Trigger>
        <DM.Portal>
          <DM.Content align={align} sideOffset={4} collisionPadding={12} className={className ?? menuClass}>
            {children}
          </DM.Content>
        </DM.Portal>
      </DM.Root>
      <MenuAt at={at} close={close} className={className}>
        {children}
      </MenuAt>
    </span>
  );
}
