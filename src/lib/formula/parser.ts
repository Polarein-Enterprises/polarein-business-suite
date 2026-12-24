/*
 * Pratt parser: tokens to an AST. Precedence, low to high:
 *   ? :  <  or  <  and  <  == !=  <  < <= > >=  <  + - &  <  * / %  <  ^  <  unary not -  <  call / member
 * `x.f(a)` is stored as a method call and means f(x, a). The AST is JSON and is what gets stored
 * (config.formula.ast); check.ts fills in property ids, so renaming a property never breaks a formula.
 * A leading `=` is skipped. Function names and and/or/not/true/false work in any case; a call is stored under
 * the function table's own spelling. Errors say what to change in plain words, with a `fix` where one is certain.
 */
import { canon } from "./funcs";
import { FormulaError, lex, type Tok } from "./lexer";

export type BinOp = "+" | "-" | "*" | "/" | "%" | "^" | "==" | "!=" | "<" | "<=" | ">" | ">=" | "and" | "or";
type Span = { s: number; e: number };
export type Node = Span &
  (
    | { k: "num"; v: number }
    | { k: "str"; v: string }
    | { k: "bool"; v: boolean }
    | { k: "list"; items: Node[] }
    /** id is set by check(); name is the name when compiled (fallback for render). `on`: a page, as in current.prop("X"). */
    | { k: "prop"; name: string; id?: string; on?: Node; rel?: string }
    | { k: "id"; name: string }
    | { k: "call"; name: string; args: Node[]; method?: boolean }
    /** t: "text" when + joins text (set by check()). */
    | { k: "bin"; op: BinOp; a: Node; b: Node; t?: "text"; amp?: true }
    | { k: "un"; op: "-" | "not"; a: Node }
    | { k: "cond"; c: Node; a: Node; b: Node }
  );

export const MAX_DEPTH = 64;

const BIN: Record<string, [number, BinOp]> = {
  or: [2, "or"], "||": [2, "or"],
  and: [3, "and"], "&&": [3, "and"],
  "==": [4, "=="], "=": [4, "=="], "!=": [4, "!="],
  "<": [5, "<"], "<=": [5, "<="], ">": [5, ">"], ">=": [5, ">="],
  "+": [6, "+"], "&": [6, "+"], "-": [6, "-"],
  "*": [7, "*"], "/": [7, "/"], "%": [7, "%"],
  "^": [8, "^"],
};
export const PREC: Record<BinOp, number> = Object.fromEntries(Object.values(BIN).map(([p, op]) => [op, p])) as Record<BinOp, number>;
export const UNARY = 9;

export function parse(src: string): Node {
  const toks = lex(src);
  let i = toks[0].t === "op" && toks[0].v === "=" ? 1 : 0; // "=A*B", as in a spreadsheet
  let depth = 0;
  const txt = (t: Tok) => src.slice(t.s, t.e);
  const kw = (t: Tok) => (t.t === "id" ? t.v.toLowerCase() : "");
  const startsValue = (t: Tok) => t.t === "num" || t.t === "str" || t.t === "brace" || t.t === "id" || isOp(t, "(") || isOp(t, "[");
  const closeAtEnd = { start: src.length, end: src.length, text: ")" };
  /** toks[k] stands where an operator, a comma or a closing bracket should be: the reason, when there is a clear one. */
  const stray = (k: number, inCall: boolean): FormulaError | null => {
    const t = toks[k], prev = toks[k - 1], after = toks[k + 1];
    if (isOp(t, ";")) {
      const all = toks.filter((x) => isOp(x, ";"));
      const text = all.reduce((out, x, n) => out + "," + src.slice(x.e, all[n + 1]?.s ?? x.e), "");
      return new FormulaError(t.s, t.e, "Use a comma between values, not a semicolon.", { start: all[0].s, end: all[all.length - 1].e, text });
    }
    if (!prev) return null;
    if (kw(t) === "x" && startsValue(after)) return new FormulaError(t.s, t.e, "Use * to multiply.", { start: t.s, end: t.e, text: "*" });
    if (isOp(t, ",") && !inCall)
      return prev.t === "num" && after.t === "num" && prev.e === t.s && after.s === t.e && after.e - after.s === 3
        ? new FormulaError(prev.s, after.e, `Write numbers without a comma: ${txt(prev)}${txt(after)}.`, { start: t.s, end: t.e, text: "" })
        : new FormulaError(t.s, t.e, "A comma only goes between the values inside a function's brackets.");
    if (!startsValue(t)) return null;
    const where = isOp(prev, ")") || isOp(prev, "]") ? `before ${txt(t)}` : `between ${txt(prev)} and ${txt(t)}`;
    return new FormulaError(t.s, t.e, `${inCall ? "A comma or an" : "An"} operator such as + - * / or & is missing ${where}.`);
  };
  const peek = () => toks[i];
  const next = () => toks[i++];
  const isOp = (t: Tok, v: string) => t.t === "op" && t.v === v;
  const expect = (v: string, open?: Tok) => {
    const t = next();
    if (isOp(t, v)) return t;
    if (t.t !== "eof" && v !== ":") {
      const why = stray(i - 1, false);
      if (why) throw why;
    }
    if (open) throw new FormulaError(open.s, t.e, `Missing ${v} to close the ${open.v} here.`, v === ")" ? closeAtEnd : undefined);
    throw new FormulaError(t.s, t.e, "A ? needs a : and a second result, as in a ? b : c.");
  };
  const binOf = (t: Tok) => (t.t === "op" ? BIN[t.v] : kw(t) === "and" || kw(t) === "or" ? BIN[kw(t)] : undefined);

  const args = (open: Tok, fname?: string): Node[] => {
    const out: Node[] = [];
    if (isOp(peek(), ")")) {
      next();
      return out;
    }
    for (;;) {
      out.push(expr(0));
      const t = next();
      if (isOp(t, ")")) return out;
      if (isOp(t, ",")) continue;
      if (t.t === "eof") throw new FormulaError(open.s, t.e, `A closing bracket is missing after ${fname ? fname + "(" : "("} near character ${t.s}.`, closeAtEnd);
      throw stray(i - 1, true) ?? new FormulaError(t.s, t.e, `A comma or a closing bracket is missing before ${txt(t)}.`);
    }
  };

  const prefix = (): Node => {
    const t = next();
    switch (t.t) {
      case "num":
        return { k: "num", v: t.v, s: t.s, e: t.e };
      case "str":
        return { k: "str", v: t.v, s: t.s, e: t.e };
      case "brace":
        if (!t.v) throw new FormulaError(t.s, t.e, "Put a field name inside { }.");
        return { k: "prop", name: t.v, s: t.s, e: t.e };
      case "eof": {
        const prev = toks[i - 2];
        throw new FormulaError(t.s, t.e, prev ? `Something is missing after ${txt(prev)}.` : "Type a formula.");
      }
      case "id": {
        if (kw(t) === "true" || kw(t) === "false") return { k: "bool", v: kw(t) === "true", s: t.s, e: t.e };
        if (kw(t) === "not") {
          const a = expr(UNARY);
          return { k: "un", op: "not", a, s: t.s, e: a.e };
        }
        if (isOp(peek(), "(")) {
          const open = next();
          const a = args(open, t.v);
          const e = toks[i - 1].e;
          const name = canon(t.v);
          if (name === "prop") return propNode(a, t.s, e);
          return { k: "call", name, args: a, s: t.s, e };
        }
        return { k: "id", name: t.v, s: t.s, e: t.e };
      }
      case "op": {
        if (t.v === "-" || t.v === "!") {
          const a = expr(UNARY);
          return { k: "un", op: t.v === "-" ? "-" : "not", a, s: t.s, e: a.e };
        }
        if (t.v === "+") return expr(UNARY);
        if (t.v === "(") {
          const inner = expr(0);
          const close = expect(")", t);
          return { ...inner, s: t.s, e: close.e };
        }
        if (t.v === "[") {
          const items: Node[] = [];
          if (!isOp(peek(), "]")) {
            for (;;) {
              items.push(expr(0));
              if (isOp(peek(), ",")) next();
              else break;
            }
          }
          const close = expect("]", t);
          return { k: "list", items, s: t.s, e: close.e };
        }
        throw (isOp(t, ";") && stray(i - 1, false)) || new FormulaError(t.s, t.e, `Something is missing before ${txt(t)}.`);
      }
    }
  };

  const propNode = (a: Node[], s: number, e: number, on?: Node): Node => {
    if (a.length !== 1 || a[0].k !== "str") throw new FormulaError(s, e, 'prop() takes one property name in quotes, like prop("Hours").');
    return on ? { k: "prop", name: a[0].v, on, s, e } : { k: "prop", name: a[0].v, s, e };
  };

  function expr(minBp: number): Node {
    if (++depth > MAX_DEPTH) throw new FormulaError(peek().s, peek().e, `This formula is nested too deeply (limit ${MAX_DEPTH}).`);
    let left = prefix();
    for (;;) {
      const t = peek();
      if (isOp(t, ".")) {
        next();
        const name = next();
        if (name.t === "brace") {
          if (!name.v) throw new FormulaError(name.s, name.e, "Put a field name inside { }.");
          left = { k: "prop", name: name.v, on: left, s: left.s, e: name.e };
          continue;
        }
        if (name.t !== "id") throw new FormulaError(name.s, name.e, "Expected a function name after the dot.");
        let a: Node[] = [];
        if (isOp(peek(), "(")) a = args(next());
        const e = toks[i - 1].e;
        const fn = canon(name.v);
        left = fn === "prop" ? propNode(a, left.s, e, left) : { k: "call", name: fn, args: [left, ...a], method: true, s: left.s, e };
        continue;
      }
      if (isOp(t, "?")) {
        if (minBp > 1) break;
        next();
        const a = expr(0);
        expect(":");
        const b = expr(1); // right-associative
        left = { k: "cond", c: left, a, b, s: left.s, e: b.e };
        continue;
      }
      const bin = binOf(t);
      if (!bin) break;
      const [bp, op] = bin;
      const prev = toks[i - 1], after = toks[i + 1];
      if (t.v === "%" && prev.t === "num" && !startsValue(after) && !(after.t === "op" && "+-!".includes(after.v)))
        throw new FormulaError(prev.s, t.e, `% gives the remainder of a division. For ${txt(prev)} percent write ${Number((prev.v / 100).toPrecision(12))}.`, { start: prev.s, end: t.e, text: String(Number((prev.v / 100).toPrecision(12))) });
      if (bp <= minBp) break;
      next();
      const b = expr(op === "^" ? bp - 0.5 : bp); // ^ is right-associative
      left = t.v === "&" ? { k: "bin", op, a: left, b, amp: true, s: left.s, e: b.e } : { k: "bin", op, a: left, b, s: left.s, e: b.e };
    }
    depth--;
    return left;
  }

  const root = expr(0);
  const t = peek();
  if (t.t !== "eof")
    throw stray(i, false) ?? (isOp(t, ")") ? new FormulaError(t.s, t.e, "This ) has no matching (.", { start: t.s, end: t.e, text: "" }) : new FormulaError(t.s, t.e, `"${txt(t)}" can't be used here.`));
  return root;
}
