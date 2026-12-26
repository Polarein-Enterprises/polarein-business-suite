"use client";

/* Which open pages show a report right now, so the page's heading can carry Reckon's badge. The heading and the body are far apart in the tree, and only the body knows its blocks. */
import { useEffect, useSyncExternalStore } from "react";

const shown = new Map<string, HTMLElement[]>();
const subs = new Set<() => void>();
const tell = () => subs.forEach((f) => f());

/** A report on this page is on screen: `el` is where the badge scrolls to. */
export function useShownOn(pageId: string | null, el: HTMLElement | null) {
  useEffect(() => {
    if (!pageId || !el) return;
    shown.set(pageId, [...(shown.get(pageId) ?? []), el]);
    tell();
    return () => {
      const left = (shown.get(pageId) ?? []).filter((x) => x !== el);
      if (left.length) shown.set(pageId, left);
      else shown.delete(pageId);
      tell();
    };
  }, [pageId, el]);
}

export const useFirstShown = (pageId: string): HTMLElement | null =>
  useSyncExternalStore(
    (f) => (subs.add(f), () => void subs.delete(f)),
    () => shown.get(pageId)?.[0] ?? null,
    () => null,
  );

export const scrollToReport = (el: HTMLElement) => el.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
