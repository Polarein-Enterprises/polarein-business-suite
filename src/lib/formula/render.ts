/*
 * AST back to text with today's property names, so a renamed property shows its new name.
 * Adds only the parentheses precedence needs.
 */
import type { Prop } from "./check";
import { PREC, UNARY, type Node } from "./parser";

const POSTFIX = 10;
const precOf = (n: Node): number => (n.k === "bin" ? PREC[n.op] : n.k === "cond" ? 1 : n.k === "un" ? UNARY : POSTFIX);

export function render(ast: unknown, props: Prop[], related?: Record<string, Prop[]>): string {
  const byId = new Map(props.map((p) => [p.id, p.name]));
  const wrap = (n: Node, min: number) => (precOf(n) < min ? `(${go(n)})` : go(n));
  const go = (n: Node): string => {
    switch (n.k) {
      case "num":
        return String(n.v);
      case "str":
        return JSON.stringify(n.v);
      case "bool":
        return String(n.v);
      case "list":
        return `[${n.items.map(go).join(", ")}]`;
      case "id":
        return n.name;
      case "prop": {
        const name = (n.on ? related?.[n.rel ?? ""]?.find((p) => p.id === n.id)?.name : n.id && byId.get(n.id)) ?? n.name;
        const brace = !/[{}]/.test(name) && name.trim() === name && name !== "";
        if (n.on) return n.on.k === "id" || !brace ? `${wrap(n.on, POSTFIX)}.prop(${JSON.stringify(name)})` : `${wrap(n.on, POSTFIX)}.{${name}}`;
        return brace ? `{${name}}` : `prop(${JSON.stringify(name)})`;
      }
      case "call":
        if (n.method && n.args.length) return `${wrap(n.args[0], POSTFIX)}.${n.name}(${n.args.slice(1).map(go).join(", ")})`;
        return `${n.name}(${n.args.map(go).join(", ")})`;
      case "un":
        return n.op === "not" ? `not ${wrap(n.a, UNARY)}` : `-${wrap(n.a, UNARY)}`;
      case "bin": {
        const p = PREC[n.op];
        const right = n.op === "^";
        return `${wrap(n.a, right ? p + 1 : p)} ${n.amp ? "&" : n.op} ${wrap(n.b, right ? p : p + 1)}`;
      }
      case "cond":
        return `${wrap(n.c, 2)} ? ${go(n.a)} : ${wrap(n.b, 1)}`;
    }
  };
  return go(ast as Node);
}
