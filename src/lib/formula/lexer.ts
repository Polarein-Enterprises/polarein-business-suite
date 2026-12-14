/*
 * Formula lexer: text to tokens with source offsets (s inclusive, e exclusive).
 * Handles Notion's Formulas 2.0 syntax plus `{Name}` as shorthand for prop("Name").
 */

export type Tok =
  | { t: "num"; v: number; s: number; e: number }
  | { t: "str"; v: string; s: number; e: number }
  | { t: "id"; v: string; s: number; e: number }
  | { t: "brace"; v: string; s: number; e: number } // {Name}
  | { t: "op"; v: string; s: number; e: number }
  | { t: "eof"; v: ""; s: number; e: number };

export class FormulaError extends Error {
  constructor(public start: number, public end: number, message: string) {
    super(message);
  }
}

// Longest first. `&&`, `||` and `!` are accepted as and / or / not; `=` compares like `==`.
const OPS = ["==", "!=", "<=", ">=", "&&", "||", "+", "-", "*", "/", "%", "^", "<", ">", "=", "!", "?", ":", "(", ")", "[", "]", ",", ".", "&"];
const ESC: Record<string, string> = { n: "\n", t: "\t", '"': '"', "'": "'", "\\": "\\" };
const CLOSE: Record<string, string> = { '"': '"', "'": "'", "“": "”", "‘": "’" };

export function lex(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    const s = i;
    if (/[0-9]/.test(c) || (c === "." && /[0-9]/.test(src[i + 1] ?? ""))) {
      const m = /^(\d*\.?\d+(?:[eE][+-]?\d+)?)/.exec(src.slice(i))!;
      i += m[1].length;
      out.push({ t: "num", v: Number(m[1]), s, e: i });
      continue;
    }
    if (c in CLOSE) {
      const close = CLOSE[c];
      let v = "";
      i++;
      while (i < src.length && src[i] !== close) {
        if (src[i] === "\\" && i + 1 < src.length) {
          v += ESC[src[i + 1]] ?? src[i + 1];
          i += 2;
        } else v += src[i++];
      }
      if (i >= src.length) throw new FormulaError(s, src.length, "This text is missing its closing quote.");
      i++;
      out.push({ t: "str", v, s, e: i });
      continue;
    }
    if (c === "{") {
      const j = src.indexOf("}", i);
      if (j < 0) throw new FormulaError(s, src.length, "This {property} is missing its closing }.");
      i = j + 1;
      out.push({ t: "brace", v: src.slice(s + 1, j).trim(), s, e: i });
      continue;
    }
    const id = /^[\p{L}_][\p{L}\p{N}_]*/u.exec(src.slice(i));
    if (id) {
      i += id[0].length;
      out.push({ t: "id", v: id[0], s, e: i });
      continue;
    }
    const op = OPS.find((o) => src.startsWith(o, i));
    if (!op) throw new FormulaError(s, s + 1, `"${c}" can't be used here.`);
    i += op.length;
    out.push({ t: "op", v: op, s, e: i });
  }
  out.push({ t: "eof", v: "", s: src.length, e: src.length });
  return out;
}
