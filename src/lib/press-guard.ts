/*
 * A press that opens a menu must not also pick from it. Radix opens a dropdown on pointerdown; on a phone the menu is a
 * bottom sheet that is under the finger before it lifts, so the release (pointerup, then click) landed on whatever item,
 * or backdrop, was there now. The rule: after a sheet appeared during a press, that press may only finish where it began.
 * A mouse that moved to an item and let go there (press, drag, release) still picks it, as in a native menu.
 */
export interface Press {
  x: number;
  y: number;
  type: string;
}

/** `opened`: a menu or popover appeared since the press began. `onTarget`: the release is on the pressed element. */
export function blocksRelease(press: Press, release: { x: number; y: number }, opened: boolean, onTarget: boolean): boolean {
  if (!opened || onTarget) return false;
  return press.type !== "mouse" || Math.hypot(release.x - press.x, release.y - press.y) < 8;
}

const LAYERS = "[data-radix-popper-content-wrapper]:has(> [role=menu], > [role=dialog], > [role=listbox])";

/** One set of window listeners for the whole app, so no menu has to know about this. Returns the undo. */
export function installPressGuard(): () => void {
  let press: (Press & { target: Node; layers: Set<Element> }) | null = null;
  const forget = () => (press = null);
  const down = (e: PointerEvent) => {
    press = e.isPrimary && e.target instanceof Node ? { x: e.clientX, y: e.clientY, type: e.pointerType, target: e.target, layers: new Set(document.querySelectorAll(LAYERS)) } : null;
  };
  const release = (e: MouseEvent) => {
    // detail 0 is a click from the keyboard or from code, never the end of a press.
    if (!press || (e.type === "click" && e.detail === 0) || !(e.target instanceof Node)) return;
    const p = press;
    const opened = [...document.querySelectorAll(LAYERS)].some((l) => !p.layers.has(l));
    const onTarget = p.target.contains(e.target) || e.target.contains(p.target);
    if (blocksRelease(p, { x: e.clientX, y: e.clientY }, opened, onTarget)) {
      e.stopPropagation();
      e.preventDefault();
    }
    if (e.type === "click") forget();
  };
  const listen = [
    ["pointerdown", down],
    ["pointerup", release],
    ["click", release],
    ["pointercancel", forget],
    ["keydown", forget],
  ] as [string, EventListener][];
  for (const [type, fn] of listen) window.addEventListener(type, fn, true);
  return () => listen.forEach(([type, fn]) => window.removeEventListener(type, fn, true));
}
