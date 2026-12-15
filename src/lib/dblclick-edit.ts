/** Double-click to edit (PageMode.tsx): what a double-click on `t` may do in Present mode. */
type El = { closest?: (s: string) => unknown; tagName?: string; readOnly?: boolean; isContentEditable?: boolean };

const INTERACTIVE = "a,button,select,summary,[role=button],[role=switch],[role=menuitem],[role=tab],[role=separator],[role=dialog],[role=menu],[role=listbox],[data-no-dblclick]";

/** True when a double-click here should switch Present to Edit: not on links, buttons, menus or a live input. */
export function shouldEditOnDblClick(t: El | null | undefined): boolean {
  if (!t?.closest) return false;
  if (t.closest(INTERACTIVE)) return false;
  const tag = t.tagName?.toUpperCase();
  if ((tag === "INPUT" || tag === "TEXTAREA") && !t.readOnly) return false; // already typing there (the read-only title is fine)
  return !t.isContentEditable;
}
