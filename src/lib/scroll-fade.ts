/**
 * Fallback for the sideways-scroll edge fades in globals.css ("Sideways scrollers"), for browsers without
 * scroll-driven animations: sets --fade-l / --fade-r on each scroller from its scroll position. BlockNote's
 * table view ignores attribute changes on its .tableWrapper, so writing its style doesn't disturb the editor.
 */
const SELECTOR = '.pbs-scroll-fade, .pbs-editor .bn-editor [data-content-type="table"] .tableWrapper';
const FADE = 32;

function update(el: HTMLElement) {
  const left = Math.min(FADE, Math.max(0, el.scrollLeft));
  const right = Math.min(FADE, Math.max(0, el.scrollWidth - el.clientWidth - el.scrollLeft));
  el.style.setProperty("--fade-l", `${left}px`);
  el.style.setProperty("--fade-r", `${right}px`);
}

/** Starts the fallback if needed; returns a stop function. */
export function startScrollFadeFallback(): () => void {
  if (CSS.supports("animation-timeline: scroll()")) return () => {};
  let frame = 0;
  // ponytail: rescans every scroller on any DOM change or resize, one pass per frame; fine for a page's few tables.
  const all = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => document.querySelectorAll<HTMLElement>(SELECTOR).forEach(update));
  };
  const onScroll = (e: Event) => {
    if (e.target instanceof HTMLElement && e.target.matches(SELECTOR)) update(e.target);
  };
  const observer = new MutationObserver(all);
  observer.observe(document.body, { childList: true, subtree: true });
  document.addEventListener("scroll", onScroll, true);
  window.addEventListener("resize", all);
  all();
  return () => {
    cancelAnimationFrame(frame);
    observer.disconnect();
    document.removeEventListener("scroll", onScroll, true);
    window.removeEventListener("resize", all);
  };
}
