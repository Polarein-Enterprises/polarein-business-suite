import { MAX_QUERY_CHARS, MAX_QUERY_WORDS, normalizeSearchText, splitWords } from "./normalize";
import { quoteLexeme } from "./tsv";

export type QueryTerm = { words: string[]; phrase: boolean };
export type ParsedQuery = {
  terms: QueryTerm[];
  /** Flat list of normalised words, for snippets and the spelling fallback. */
  words: string[];
  /** Pass as a parameter: `to_tsquery('simple', $1)`. Empty string when there is nothing to search. */
  tsquery: string;
  /** Normalised words joined by spaces, for the trigram "Similar spelling" fallback. */
  normalized: string;
  truncated: boolean;
};

/**
 * Turns what a person typed into a tsquery STRING (a parameter, never SQL text). Every word is
 * quoted, so operators typed by the user (& | ! ( ) :) are only ever letters. Plain words match
 * as prefixes; "quoted words" match side by side, exactly. Limits: 200 characters, 8 words.
 */
export function parseSearchQuery(raw: string): ParsedQuery {
  const input = raw.slice(0, MAX_QUERY_CHARS);
  let truncated = raw.length > MAX_QUERY_CHARS;
  const terms: QueryTerm[] = [];
  let count = 0;
  for (const m of input.matchAll(/"([^"]*)"|([^\s"]+)/g)) {
    const phrase = m[1] !== undefined;
    let words = splitWords(normalizeSearchText(m[1] ?? m[2]));
    if (!words.length) continue;
    if (count + words.length > MAX_QUERY_WORDS) {
      words = words.slice(0, MAX_QUERY_WORDS - count);
      truncated = true;
    }
    if (!words.length) break;
    terms.push({ words, phrase: phrase && words.length > 1 });
    count += words.length;
    if (count >= MAX_QUERY_WORDS) {
      if (input.slice((m.index ?? 0) + m[0].length).trim()) truncated = true;
      break;
    }
  }
  const tsquery = terms
    .map((t) =>
      t.phrase
        ? "(" + t.words.map(quoteLexeme).join(" <-> ") + ")"
        : t.words.map((w) => quoteLexeme(w) + ":*").join(" & "),
    )
    .join(" & ");
  const words = terms.flatMap((t) => t.words);
  return { terms, words, tsquery, normalized: words.join(" "), truncated };
}
