/*
 * Display-only LaTeX for a formula (the cell can show it next to the result; nothing is calculated from it).
 * Walks the same AST the engine runs, so renamed properties follow and nothing is parsed twice.
 */
import type { Node } from "./parser";

const esc = (s: string) => s.replace(/[\\{}$&#_%^~]/g, (c) => (c === "\\" ? "\\textbackslash{}" : `\\${c}`));
const BIN: Record<string, string> = { "+": "+", "-": "-", "*": "\\cdot", "%": "\\bmod", "==": "=", "!=": "\\ne", "<": "<", "<=": "\\le", ">": ">", ">=": "\\ge", and: "\\land", or: "\\lor" };
const PREC: Record<string, number> = { or: 2, and: 3, "==": 4, "!=": 4, "<": 5, "<=": 5, ">": 5, ">=": 5, "+": 6, "-": 6, "*": 7, "%": 7, "/": 7, "^": 8 };
const ID: Record<string, string> = { pi: "\\pi", e: "e" };

export function formulaToLatex(n: Node, names?: (id: string) => string | undefined): string {
  const go = (x: Node, parent = 0): string => {
    switch (x.k) {
      case "num":
        return String(x.v);
      case "str":
        return `\\text{"${esc(x.v)}"}`;
      case "bool":
        return `\\text{${x.v}}`;
      case "list":
        return `\\left[${x.items.map((i) => go(i)).join(",\\,")}\\right]`;
      case "prop":
        return `\\text{${esc((x.id && names?.(x.id)) || x.name)}}`;
      case "id":
        return ID[x.name] ?? `\\text{${esc(x.name)}}`;
      case "un":
        return x.op === "not" ? `\\lnot ${go(x.a, 9)}` : `-${go(x.a, 9)}`;
      case "cond":
        return `\\begin{cases}${go(x.a)} & \\text{if } ${go(x.c)}\\\\ ${go(x.b)} & \\text{otherwise}\\end{cases}`;
      case "bin": {
        if (x.op === "/") return `\\frac{${go(x.a)}}{${go(x.b)}}`;
        if (x.op === "^") return `${go(x.a, 9)}^{${go(x.b)}}`;
        const p = PREC[x.op];
        const s = `${go(x.a, p)} ${BIN[x.op]} ${go(x.b, p + 1)}`;
        return p < parent ? `\\left(${s}\\right)` : s;
      }
      case "call": {
        const a = x.args.map((i) => go(i));
        if (x.name === "sqrt" && a.length === 1) return `\\sqrt{${a[0]}}`;
        if (x.name === "abs" && a.length === 1) return `\\left|${a[0]}\\right|`;
        if (["sin", "cos", "tan", "ln", "exp", "min", "max", "gcd"].includes(x.name)) return `\\${x.name === "gcd" ? "gcd" : x.name}\\left(${a.join(",\\,")}\\right)`;
        return `\\operatorname{${esc(x.name)}}\\left(${a.join(",\\,")}\\right)`;
      }
    }
  };
  return go(n);
}
