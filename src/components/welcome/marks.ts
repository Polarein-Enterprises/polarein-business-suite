/*
 * 7.8 GP-8: the screen marks (`data-tour="…"`) the tour points at and tips sit beside. Pure but for findMark. A mark that
 * isn't on the screen is not an error: the tour card moves to the middle and the tip is simply not shown.
 */
export const TOUR = [
  { id: "sidebar", marks: ["sidebar"] },
  { id: "slash", marks: ["editor"] },
  { id: "inbox", marks: ["inbox", "search"] },
  { id: "settings", marks: ["settings"] },
] as const;

export const TIPS = [
  { id: "favorite_page", mark: "page-star" },
  { id: "slash_menu", mark: "editor" },
  { id: "search_everything", mark: "search" },
  { id: "inbox_mentions", mark: "inbox" },
] as const;

/** At most one tip per screen: the first not dismissed whose mark is there. */
export const pickTip = <E>(dismissed: readonly string[], find: (mark: string) => E | null) => {
  for (const tip of TIPS) {
    const el = dismissed.includes(tip.id) ? null : find(tip.mark);
    if (el) return { id: tip.id, el };
  }
  return null;
};

/** The first element with one of these marks that is actually visible in the window (not in a closed drawer). */
export function findMark(...marks: readonly string[]): HTMLElement | null {
  for (const mark of marks)
    for (const el of document.querySelectorAll<HTMLElement>(`[data-tour="${mark}"]`)) {
      const r = el.getBoundingClientRect();
      if (r.width && r.height && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight && el.checkVisibility({ visibilityProperty: true })) return el;
    }
  return null;
}
