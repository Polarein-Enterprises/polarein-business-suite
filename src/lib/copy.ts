/**
 * The one way to copy text. Over plain http (PBS opened at an IP address on the office Wi-Fi) there is no
 * navigator.clipboard, and a browser may refuse it: then the text is copied the old way, through a selection.
 * True only when it was copied. When nothing works, `byHand` is shown with the text selected, and it is false.
 */
export async function copyText(value: string, byHand: string): Promise<boolean> {
  if (navigator.clipboard) {
    const ok = await navigator.clipboard.writeText(value).then(() => true, () => false);
    if (ok) return true;
  }
  if (copyBySelection(value)) return true;
  window.prompt(byHand, value); // the browser's own box shows the text already selected
  return false;
}

function copyBySelection(value: string): boolean {
  const was = document.activeElement as HTMLElement | null;
  const area = document.createElement("textarea");
  area.value = value;
  area.setAttribute("readonly", "");
  Object.assign(area.style, { position: "fixed", opacity: "0", pointerEvents: "none" });
  // Inside an open dialog or menu, or its focus trap takes the selection away.
  (was?.closest('[role="dialog"], [role="menu"]') ?? document.body).appendChild(area);
  let put = false;
  // Writing in the copy event works even if the selection was lost.
  const onCopy = (e: ClipboardEvent) => {
    e.preventDefault();
    e.stopImmediatePropagation();
    e.clipboardData?.setData("text/plain", value);
    put = true;
  };
  document.addEventListener("copy", onCopy, true);
  try {
    area.focus({ preventScroll: true });
    area.select();
    return document.execCommand("copy") && put;
  } catch {
    return false;
  } finally {
    document.removeEventListener("copy", onCopy, true);
    area.remove();
    was?.focus({ preventScroll: true });
  }
}
