/*
 * Pratt parser: tokens to an AST. Precedence, low to high:
 *   ? :  <  or  <  and  <  == !=  <  < <= > >=  <  + - &  <  * / %  <  ^  <  unary not -  <  call / member
 * `x.f(a)` is stored as a method call and means f(x, a). The AST is JSON and is what gets stored
 * (config.formula.ast); check.ts fills in property ids, so renaming a property never breaks a formula.
 */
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
  let i = 0;
  let depth = 0;
  const peek = () => toks[i];
  const next = () => toks[i++];
  const isOp = (t: Tok, v: string) => t.t === "op" && t.v === v;
  const expect = (v: string, open?: Tok) => {
    const t = next();
    if (isOp(t, v)) return t;
    if (open) throw new FormulaError(open.s, t.e, `Missing ${v} to close the ${open.v} here.`);
    throw new FormulaError(t.s, t.e, t.t === "eof" ? `The formula ends early: expected ${v}.` : `Expected ${v} here.`);
  };
  const binOf = (t: Tok) => (t.t === "op" || (t.t === "id" && (t.v === "and" || t.v === "or")) ? BIN[t.v] : undefined);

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
      if (!isOp(t, ",")) throw new FormulaError(open.s, t.e, t.t === "eof" ? `A closing bracket is missing after ${fname ? fname + "(" : "("} near character ${t.s}.` : "Expected , or ) here.");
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
      case "eof":
        throw new FormulaError(t.s, t.e, "The formula ends early.");
      case "id": {
        if (t.v === "true" || t.v === "false") return { k: "bool", v: t.v === "true", s: t.s, e: t.e };
        if (t.v === "not") {
          const a = expr(UNARY);
          return { k: "un", op: "not", a, s: t.s, e: a.e };
        }
        if (isOp(peek(), "(")) {
          const open = next();
          const a = args(open, t.v);
          const e = toks[i - 1].e;
          if (t.v === "prop") return propNode(a, t.s, e);
          return { k: "call", name: t.v, args: a, s: t.s, e };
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
        throw new FormulaError(t.s, t.e, `"${t.v}" can't start an expression.`);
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
        left = name.v === "prop" ? propNode(a, left.s, e, left) : { k: "call", name: name.v, args: [left, ...a], method: true, s: left.s, e };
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
  if (t.t !== "eof") throw new FormulaError(t.s, t.e, isOp(t, ")") ? "This ) has no matching (." : "Expected an operator or the end of the formula here.");
  return root;
}
