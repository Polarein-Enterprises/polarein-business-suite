/** True when a key event's target is somewhere the user is typing (input, textarea, select, contenteditable); shortcuts must ignore those. */
export function isTypingTarget(t: EventTarget | null): boolean {
  const el = t as { tagName?: string; isContentEditable?: boolean; type?: string } | null;
  if (!el?.tagName) return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName.toUpperCase();
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  return tag === "INPUT" && el.type !== "checkbox" && el.type !== "radio" && el.type !== "button";
}
