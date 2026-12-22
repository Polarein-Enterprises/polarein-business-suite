import { normalizeSearchText } from "./normalize";

export type Snippet = { text: string; /** UTF-16 ranges into `text` to show bold. Plain text, never HTML. */ bold: { start: number; end: number }[] };

const TOKEN = /[\p{L}\p{M}\p{N}\u200c\u200d]+/gu;

/** A short plain-text excerpt around the first hit, with bold ranges for every matching word. */
export function makeSnippet(text: string, words: string[], radius = 80): Snippet {
  const hits: { start: number; end: number }[] = [];
  if (words.length) {
    for (const m of text.matchAll(TOKEN)) {
      const n = normalizeSearchText(m[0]);
      if (n && words.some((w) => n.startsWith(w))) hits.push({ start: m.index!, end: m.index! + m[0].length });
    }
  }
  let from = hits.length ? Math.max(0, hits[0].start - radius) : 0;
  let to = Math.min(text.length, (hits.length ? hits[0].start : 0) + radius * 2);
  // do not cut a surrogate pair in half
  if (from > 0 && /[\udc00-\udfff]/.test(text[from])) from++;
  if (to < text.length && /[\ud800-\udbff]/.test(text[to - 1])) to--;
  const head = from > 0 ? "…" : "";
  const out = head + text.slice(from, to).replace(/\s+/g, " ") + (to < text.length ? "…" : "");
  // whitespace collapsing can shift offsets, so locate ranges only when nothing collapsed
  const body = text.slice(from, to);
  if (body.replace(/\s+/g, " ").length !== body.length) return { text: out, bold: rescan(out, words) };
  const bold = hits
    .filter((h) => h.start >= from && h.end <= to)
    .map((h) => ({ start: h.start - from + head.length, end: h.end - from + head.length }));
  return { text: out, bold };
}

function rescan(s: string, words: string[]) {
  const bold: { start: number; end: number }[] = [];
  for (const m of s.matchAll(TOKEN)) {
    const n = normalizeSearchText(m[0]);
    if (n && words.some((w) => n.startsWith(w))) bold.push({ start: m.index!, end: m.index! + m[0].length });
  }
  return bold;
}
