/*
 * "@" in a plain text input (table cells, titles, small text boxes): when it opens the people picker, what picking
 * writes, and which "@Name" runs show as chips. The value stays a plain string ("@Aman Raj"), so filters, sorts,
 * search, formulas and CSV export read the person's name with no change.
 * ponytail: a chip is "@" + a current workspace person's exact name; renaming the person turns old chips back into
 * text. Store ids beside the text if that matters.
 */
export type AtPerson = { id: string; name: string; email?: string | null };

/** A character that makes "@" part of a word (an email address), not a mention. */
const WORD = /[\p{L}\p{N}._%+-]/u;
const norm = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "");

/** The "@query" the caret sits in, or null. `a@b.com`, "@ " and a query past three words or 40 characters are plain text. */
export function atQuery(text: string, caret: number): { start: number; query: string } | null {
  const start = text.lastIndexOf("@", caret - 1);
  if (start < 0 || (start > 0 && WORD.test(text[start - 1]))) return null;
  const query = text.slice(start + 1, caret);
  if (query.length > 40 || /^\s|\n/.test(query) || query.trim().split(/\s+/).length > 3) return null;
  return { start, query };
}

/** People whose name or email contains the query, as the page editor's picker matches them. */
export function matchPeople<P extends AtPerson>(people: P[], query: string, max = 6): P[] {
  const q = norm(query.trim());
  return people.filter((p) => !q || norm(p.name).includes(q) || (p.email ? norm(p.email).includes(q) : false)).slice(0, max);
}

/** Replaces the "@query" (from `start` to the caret) with "@Name " and says where the caret goes. */
export function applyMention(text: string, start: number, caret: number, name: string): { text: string; caret: number } {
  const after = text.slice(caret);
  const ins = `@${name}${after.startsWith(" ") ? "" : " "}`;
  return { text: text.slice(0, start) + ins + after, caret: start + name.length + 2 };
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Splits text into plain runs and "@Name" mentions of the given names (longest name first, whole names only). */
export function mentionParts(text: string, names: string[]): { text: string; mention: boolean }[] {
  const list = [...new Set(names.filter(Boolean))].sort((a, b) => b.length - a.length);
  if (!list.length || !text.includes("@")) return [{ text, mention: false }];
  const re = new RegExp(`(?<![\\p{L}\\p{N}._%+-])@(?:${list.map(esc).join("|")})(?![\\p{L}\\p{N}])`, "gu");
  const out: { text: string; mention: boolean }[] = [];
  let at = 0;
  for (const m of text.matchAll(re)) {
    if (m.index > at) out.push({ text: text.slice(at, m.index), mention: false });
    out.push({ text: m[0], mention: true });
    at = m.index + m[0].length;
  }
  if (at < text.length || !out.length) out.push({ text: text.slice(at), mention: false });
  return out;
}
