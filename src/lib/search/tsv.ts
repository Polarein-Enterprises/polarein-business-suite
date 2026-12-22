import { normalizeSearchText, splitWords } from "./normalize";

const MAX_POSITION = 16383; // Postgres tsvector position limit
const MAX_POSITIONS_PER_WORD = 256;
const MAX_WORD_CHARS = 200; // far under the 2046-byte lexeme limit, even at 4 bytes a character

export type TsWeight = "A" | "B" | "C" | "D";

/**
 * A tsvector literal built in the app: `'word':1,5A 'other':2`. Pass it as ONE query parameter
 * and cast it (`$1::tsvector`), never splice it into SQL. No stemming, so Hindi and English
 * behave the same; the query side adds `:*` for prefixes.
 */
export function buildTsvLiteral(text: string, weight?: TsWeight): string {
  const words = splitWords(normalizeSearchText(text));
  const positions = new Map<string, number[]>();
  for (let i = 0; i < words.length && i < MAX_POSITION; i++) {
    const w = words[i].slice(0, MAX_WORD_CHARS);
    const list = positions.get(w) ?? [];
    if (list.length < MAX_POSITIONS_PER_WORD) list.push(i + 1);
    positions.set(w, list);
  }
  const w = weight && weight !== "D" ? weight : "";
  return [...positions].map(([word, ps]) => `${quoteLexeme(word)}:${ps.map((p) => p + w).join(",")}`).join(" ");
}

/** Single-quoted lexeme with ' and \ doubled, the form tsvector and tsquery both accept. */
export const quoteLexeme = (w: string) => `'${w.replace(/\\/g, "\\\\").replace(/'/g, "''")}'`;
