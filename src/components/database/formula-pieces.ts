/* Small pure helpers of the formula editor's text box (FormulaEditor.tsx). */

export type Painted = { start: number; end: number; kind: string };
export type Piece = { start: number; end: number; kind: string; error: boolean };

/** The painted runs of a formula cut at the edges of its error spans, so the mirror can ink and underline in one pass. */
export function pieces(length: number, painted: Painted[], errors: { start: number; end: number }[]): Piece[] {
  // An error at one point (the end of the text, say) marks the letter before it, or nothing in an empty text.
  const marks = errors.map((e) => (e.end > e.start ? e : { start: Math.max(e.start - 1, 0), end: e.start })).map((e) => ({ start: Math.min(e.start, length), end: Math.min(e.end, length) }));
  const cuts = [...new Set([0, length, ...painted.flatMap((p) => [p.start, p.end]), ...marks.flatMap((m) => [m.start, m.end])])].filter((n) => n >= 0 && n <= length).sort((a, b) => a - b);
  const out: Piece[] = [];
  for (let i = 0; i + 1 < cuts.length; i++) {
    const start = cuts[i], end = cuts[i + 1];
    out.push({ start, end, kind: painted.find((p) => p.start <= start && end <= p.end)?.kind ?? "plain", error: marks.some((m) => m.start <= start && end <= m.end) });
  }
  return out;
}

/** Whether typing ")" at `caret` should step over the ")" already there: only when every bracket has its partner. */
export function stepsOver(text: string, caret: number): boolean {
  if (text[caret] !== ")") return false;
  let depth = 0;
  // ponytail: brackets inside "quoted text" are counted too; the worst case is one doubled bracket, use paint() runs if it matters
  for (const ch of text) {
    if (ch === "(") depth++;
    else if (ch === ")" && --depth < 0) return false;
  }
  return depth === 0;
}

/** A function picked from the list: `name()` with the caret inside, around the selected text when there is some. */
export function wrapCall(fn: { insert: string; caret: number }, selected: string): { insert: string; caret: number } {
  if (!selected || fn.caret >= fn.insert.length) return fn; // no selection, or a function that takes nothing
  return { insert: fn.insert.slice(0, fn.caret) + selected + fn.insert.slice(fn.caret), caret: fn.caret + selected.length };
}

type Box = HTMLInputElement | HTMLTextAreaElement;
/** Replaces the box's text[start, end) the way typing would, so ⌘Z takes it back. False where the browser can't: set the text directly then. */
export function typeInto(el: Box, start: number, end: number, ins: string): boolean {
  const next = el.value.slice(0, start) + ins + el.value.slice(end);
  el.focus();
  el.setSelectionRange(start, end);
  try {
    if (next !== el.value) document.execCommand(ins ? "insertText" : "delete", false, ins); // fires the input event
  } catch {
    /* the caller's fallback */
  }
  return el.value === next;
}

/** Typing ")" where one already stands steps over it. On beforeinput, which phone keyboards send too (their keydown names no key). Returns the undo. */
export function stepOverBrackets(el: Box, moved: (caret: number) => void): () => void {
  const h = (e: Event) => {
    const at = el.selectionStart ?? 0;
    if ((e as InputEvent).inputType !== "insertText" || (e as InputEvent).data !== ")" || at !== el.selectionEnd || !stepsOver(el.value, at)) return;
    e.preventDefault();
    el.setSelectionRange(at + 1, at + 1);
    moved(at + 1);
  };
  el.addEventListener("beforeinput", h);
  return () => el.removeEventListener("beforeinput", h);
}
