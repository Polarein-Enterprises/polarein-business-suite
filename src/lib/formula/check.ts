/*
 * Type check: resolves property names to ids (in place on the AST), collects dependencies, flags
 * volatile formulas (now/today) and finds the result type. Errors carry a source span, a plain-English
 * message and, where the cure is certain, a `fix`; unknown names suggest the closest match within 2 edits.
 */
import type { FType, Prop as FullProp, PropConfig } from "../props/types";
import { canon, FUNCS } from "./funcs";
import { ANY, B, D, EMPTY, list, N, P, S, typeName, unify, type ParamKind, type T } from "./functions";
import type { Node } from "./parser";

/** Any property shape with these fields works (the registry's AnyProp, the server's rows of database_props). */
export type Prop = Pick<FullProp, "id" | "name" | "type" | "options"> & { config?: PropConfig };
/** `fix`: replace text[start, end) with `text` to put it right. */
export type FormulaIssue = { start: number; end: number; message: string; fix?: { start: number; end: number; text: string } };
export type CheckOpts = {
  /** The formula's own property id: reading it, or reading something that reads it, is a cycle. */
  selfId?: string;
  /** Properties of the table each relation points at, for current.prop("X") on related pages. */
  related?: Record<string, Prop[]>;
  /** Extra names the formula may read as bare identifiers, with their types (the graph's x). */
  vars?: Record<string, T>;
  /** Page calculations: a bare name that matches a property reads it, so `Price * Qty` works like `{Price} * {Qty}`. */
  bareNames?: boolean;
  /** Page calculations: lets column() and rowCount() through. */
  page?: boolean;
  /** The formula text, so messages can quote the part that is wrong. */
  src?: string;
};
export type CheckOut = { deps: string[]; type: T; volatile: boolean; errors: FormulaIssue[] };

const FTYPE_T: Record<FType, T> = { number: N, text: S, boolean: B, date: D, person: P, page: { k: "page" }, list: list(ANY), empty: EMPTY };
export const toFType = (t: T): FType => (t.k === "any" ? "text" : t.k === "list" ? "list" : t.k);

/** The type a formula sees for a property. */
export function propType(prop: Prop): T {
  switch (prop.type) {
    case "number": case "duration": case "unique_id":
      return N;
    case "checkbox":
      return B;
    case "date": case "created_time": case "edited_time":
      return D;
    case "multi_select": case "files":
      return list(S);
    case "person":
      return prop.config?.person?.limit === 1 ? P : list(P);
    case "created_by": case "edited_by":
      return P;
    case "formula":
      return FTYPE_T[prop.config?.formula?.type ?? "empty"] ?? ANY;
    case "relation":
      return list({ k: "page", rel: prop.id });
    case "rollup": {
      const fn = prop.config?.rollup?.fn;
      if (fn === "earliest" || fn === "latest") return D;
      if (fn === "show_original" || fn === "show_unique") return list(ANY);
      return fn ? N : ANY;
    }
    case "subtable":
    case "rating": case "progress": case "currency": case "status_history": case "vote": case "sla":
      return N;
    case "button":
      return EMPTY;
    default:
      return S; // title, text, url, email, phone, select, status
  }
}

export function editDistance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0]++;
    for (let j = 1; j <= b.length; j++) {
      const cur = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
  }
  return row[b.length];
}
export function closest(name: string, candidates: string[], within = 2): string | null {
  let best: string | null = null, bestD = within + 1;
  for (const c of candidates) {
    const d = editDistance(name.toLowerCase(), c.toLowerCase());
    if (d < bestD) [best, bestD] = [c, d];
  }
  return best;
}

/** For a bare word, only a really close name is offered: "No" is one letter from not, now and log. */
const closeTo = (name: string, candidates: string[]) => (name.length < 3 ? null : closest(name, candidates, name.length < 6 ? 1 : 2));
const KIND_NAME: Record<ParamKind, string> = { number: "a number", text: "text", boolean: "yes/no", date: "a date", person: "a person", page: "a page", list: "a list", any: "a value" };
const fits = (t: T, kinds: ParamKind[]) => t.k === "any" || t.k === "empty" || kinds.includes("any") || kinds.includes(t.k as ParamKind);
const hint = (t: T, want: string) => (t.k === "text" && want.includes("number") ? " Use toNumber() to turn text into a number." : t.k !== "text" && want === "text" ? " Use format() to turn it into text." : t.k === "date" && want.includes("number") ? " To move a date, use dateAdd(date, amount, unit); to compare dates, dateBetween()." : "");

/** Path of property ids from selfId back to itself through formula deps, or null. */
export function findCycle(props: Prop[], selfId: string, deps: string[]): string[] | null {
  const byId = new Map(props.map((p) => [p.id, p]));
  const seen = new Set<string>();
  const walk = (id: string, path: string[]): string[] | null => {
    if (id === selfId) return [...path, id];
    if (seen.has(id)) return null;
    seen.add(id);
    const next = byId.get(id)?.config?.formula?.deps ?? [];
    for (const d of next) {
      const found = walk(d, [...path, id]);
      if (found) return found;
    }
    return null;
  };
  for (const d of deps) {
    const found = walk(d, [selfId]);
    if (found) return found;
  }
  return null;
}
export function cycleMessage(props: Prop[], path: string[]): string {
  const name = (id: string) => props.find((p) => p.id === id)?.name ?? id;
  if (path.length <= 2) return `{${name(path[0])}} can't read itself.`;
  return `{${name(path[0])}} reads itself through ${path.slice(1, -1).map((i) => `{${name(i)}}`).join(", ")}: ${path.map(name).join(" > ")}.`;
}

export function check(ast: Node, props: Prop[], opts: CheckOpts = {}): CheckOut {
  const errors: FormulaIssue[] = [];
  const deps = new Set<string>();
  const depSpan = new Map<string, Node>();
  let volatile = false;
  const show = (n: Node) => (opts.src ? opts.src.slice(n.s, n.e) : "this");
  const err = (n: Node, message: string, fix?: string | FormulaIssue["fix"]): T => {
    const f = typeof fix === "string" ? { start: n.s, end: n.e, text: fix } : fix;
    errors.push(f && opts.src ? { start: n.s, end: n.e, message, fix: f } : { start: n.s, end: n.e, message });
    return ANY;
  };

  const resolve = (n: Node & { k: "prop" }, among: Prop[]): Prop | null => {
    const hit = among.find((p) => p.name === n.name) ?? among.find((p) => p.name.toLowerCase() === n.name.toLowerCase());
    if (hit) return hit;
    const near = closest(n.name, among.map((p) => p.name));
    const at = opts.src?.[n.e - 1] === "}" ? opts.src.lastIndexOf("{", n.e) : -1; // the {Name} itself, also after {Relation}.
    err(n, `There is no field called {${n.name}}.${near ? ` Did you mean {${near}}?` : ""}`, near && at >= n.s && !/[{}]/.test(near) ? { start: at, end: n.e, text: `{${near}}` } : undefined);
    return null;
  };

  const walk = (n: Node, scope: Map<string, T>): T => {
    switch (n.k) {
      case "num":
        return N;
      case "str":
        return S;
      case "bool":
        return B;
      case "list":
        return list(n.items.map((x) => walk(x, scope)).reduce<T>((a, t) => unify(a, t) ?? ANY, EMPTY));
      case "prop": {
        if (n.on) {
          const on = walk(n.on, scope);
          if (on.k === "any") return ANY;
          const pageT = on.k === "list" && on.of.k === "page" ? on.of : on; // {Rel}.{Col}: one value per linked row
          if (pageT.k !== "page") return err(n, `Only a relation has fields to pull, but this is ${typeName(on)}.`);
          const rel = (pageT as { rel?: string }).rel;
          const among = rel ? opts.related?.[rel] : undefined;
          if (!among) return err(n, "The related table's fields aren't available here.");
          const p = resolve(n, among);
          if (!p) return ANY;
          n.id = p.id;
          n.rel = rel;
          const pt = propType(p);
          return on.k === "list" ? (pt.k === "list" ? pt : list(pt)) : pt;
        }
        const p = resolve(n, props);
        if (!p) return ANY;
        n.id = p.id;
        if (!deps.has(p.id)) depSpan.set(p.id, n);
        deps.add(p.id);
        if (p.id === opts.selfId) return err(n, `${p.name} can't read itself.`);
        return propType(p);
      }
      case "id": {
        const t = scope.get(n.name);
        if (t) return t;
        const v = opts.vars?.[n.name];
        if (v) return v;
        if (opts.bareNames) {
          const hit = props.find((x) => x.name === n.name) ?? props.find((x) => x.name.toLowerCase() === n.name.toLowerCase());
          if (hit && n.name !== "current" && n.name !== "index") {
            Object.assign(n, { k: "prop", id: hit.id });
            if (!deps.has(hit.id)) depSpan.set(hit.id, n);
            deps.add(hit.id);
            if (hit.id === opts.selfId) return err(n, `${hit.name} can't read itself.`);
            return propType(hit);
          }
        }
        if (n.name === "current" || n.name === "index") return err(n, `${n.name} only works inside map, filter and the other list functions.`);
        const fn = canon(n.name);
        if (Object.hasOwn(FUNCS, fn)) return err(n, `${fn} is a function: write ${fn}(…).`, FUNCS[fn].params.length ? undefined : `${fn}()`);
        const names = props.map((p) => p.name);
        const known = closest(n.name, [...scope.keys(), ...Object.keys(opts.vars ?? {})], 1) ?? (opts.bareNames ? closeTo(n.name, names) : null);
        if (known) return err(n, `There is nothing called "${n.name}". Did you mean ${known}?`, known);
        const col = closeTo(n.name, names);
        if (col) return err(n, `There is no field called ${n.name}. Did you mean {${col}}?`, /[{}]/.test(col) ? undefined : `{${col}}`);
        const near = closeTo(n.name, Object.keys(FUNCS));
        if (near) return err(n, `There is nothing called "${n.name}". Did you mean ${near}()?`);
        return err(n, `There is nothing called "${n.name}". If it is text, put it in double quotes: "${n.name}".`, `"${n.name}"`);
      }
      case "call":
        return call(n, scope);
      case "bin": {
        const op = n.op;
        // {Paid} = yes: a checkbox is already yes or no
        const word = (x: Node) => x.k === "id" && /^(yes|no|checked|unchecked)$/i.test(x.name) && !scope.has(x.name) && !opts.vars?.[x.name] && !(opts.bareNames && props.some((p) => p.name.toLowerCase() === x.name.toLowerCase()));
        if ((op === "==" || op === "!=") && word(n.a) !== word(n.b)) {
          const [box, w] = word(n.b) ? [n.a, n.b as Node & { k: "id" }] : [n.b, n.a as Node & { k: "id" }];
          if (walk(box, scope).k === "boolean") {
            const text = (/^(yes|checked)$/i.test(w.name) === (op === "==") ? "" : "not ") + show(box);
            err(n, `${show(box)} is already yes or no, so write ${text}.`, text);
          } else walk(w, scope);
          return B;
        }
        const a = walk(n.a, scope), b = walk(n.b, scope);
        if (op === "==" || op === "!=") return B;
        if (op === "and" || op === "or") {
          for (const [t, x] of [[a, n.a], [b, n.b]] as const) if (!fits(t, ["boolean"])) err(x, `${op} needs yes/no values, but this is ${typeName(t)}.`);
          return B;
        }
        if (op === "+" && (a.k === "text" || b.k === "text")) {
          n.t = "text";
          if (!n.amp) // no silent conversion: + adds numbers, & joins text
            for (const [t, o, x] of [[a, b, n.a], [b, a, n.b]] as const)
              if (t.k !== "text" && t.k !== "any" && t.k !== "empty" && o.k === "text") {
                const at = opts.src ? n.a.e + opts.src.slice(n.a.e, n.b.s).indexOf("+") : -1;
                err(x, `You can't add ${typeName(t)} to text with +: ${show(x)} is ${typeName(t)}. Use & to join them: ${show(n.a)} & ${show(n.b)}.`, at >= n.a.e ? { start: at, end: at + 1, text: "&" } : undefined);
              }
          return S;
        }
        if (op === "<" || op === "<=" || op === ">" || op === ">=") {
          const u = unify(a, b);
          const quoted = a.k === "date" && n.b.k === "str" ? n.b : b.k === "date" && n.a.k === "str" ? n.a : null;
          if (quoted) err(quoted, `Write the date as date(${show(quoted)}).`, `date(${show(quoted)})`);
          else if (!u || u.k === "list" || u.k === "person" || u.k === "page")
            err(n, `Can't compare ${typeName(a)} with ${typeName(b)}.${a.k === "text" || b.k === "text" ? " Use toNumber() to turn text into a number." : ""}`);
          return B;
        }
        if ((op === "+" || op === "-") && (a.k === "date" || b.k === "date")) {
          const A = show(n.a), Z = show(n.b);
          if (op === "-" && a.k === "date" && b.k === "date") {
            const text = `dateBetween(${A}, ${Z}, "days")`;
            return (err(n, `To count the days between two dates, use dateBetween: ${text}.`, text), N);
          }
          const text = a.k === "date" && b.k === "number" ? `${op === "+" ? "dateAdd" : "dateSubtract"}(${A}, ${Z}, "days")` : op === "+" && a.k === "number" ? `dateAdd(${Z}, ${A}, "days")` : "";
          if (text) return (err(n, `To move a date by some days, use ${text.split("(")[0]}: ${text}.`, text), D);
        }
        for (const [t, x] of [[a, n.a], [b, n.b]] as const)
          if (!fits(t, ["number"])) {
            const fix = t.k === "text" ? ` If it holds a number, use toNumber(${show(x)}).` : "";
            err(x, op === "-" && x === n.b && t.k === "text" ? `You can't subtract text from a number: ${show(x)} is text.${fix}` : `You can't use ${op} on ${typeName(t)}: ${show(x)} is ${typeName(t)}.${fix}`);
          }
        return N;
      }
      case "un": {
        const a = walk(n.a, scope);
        if (n.op === "-") {
          if (!fits(a, ["number"])) err(n.a, `- works on numbers, but this is ${typeName(a)}.${hint(a, "a number")}`);
          return N;
        }
        if (!fits(a, ["boolean"])) err(n.a, `not needs a yes/no value, but this is ${typeName(a)}.`);
        return B;
      }
      case "cond": {
        const c = walk(n.c, scope);
        if (!fits(c, ["boolean"])) err(n.c, `The condition before ? should be yes/no, but this is ${typeName(c)}.`);
        const a = walk(n.a, scope), b = walk(n.b, scope);
        return unify(a, b) ?? err(n, `Both results of ? : should be the same type, but one is ${typeName(a)} and the other is ${typeName(b)}.`);
      }
    }
  };

  const call = (n: Node & { k: "call" }, scope: Map<string, T>): T => {
    const label = n.method ? `.${n.name}()` : `${n.name}()`;
    if (n.name === "let" || n.name === "lets") {
      if (n.args.length < 3 || n.args.length % 2 === 0)
        return err(n, n.name === "let" ? "let needs a name, a value and an expression: let(name, value, expression)." : "lets needs name, value pairs and then an expression: lets(a, 1, b, 2, a + b).");
      if (n.name === "let" && n.args.length !== 3) return err(n, "let takes one name and value; use lets for several.");
      const inner = new Map(scope);
      for (let i = 0; i + 1 < n.args.length; i += 2) {
        const name = n.args[i];
        if (name.k !== "id") return err(name, `${n.name} needs a plain name here, like x.`);
        inner.set(name.name, walk(n.args[i + 1], inner));
      }
      return walk(n.args[n.args.length - 1], inner);
    }
    const fn = Object.hasOwn(FUNCS, n.name) ? FUNCS[n.name] : undefined;
    if (!fn) {
      const near = closeTo(n.name, [...Object.keys(FUNCS), "let", "lets"]);
      return err(n, `There is no function called "${n.name}".${near ? ` Did you mean ${near}?` : ""}`, near && !n.method ? { start: n.s, end: n.s + n.name.length, text: near } : undefined);
    }
    if (fn.pageOnly && !opts.page) return err(n, `${n.name}() reads page tables, so it only works in page calculations.`);
    if (fn.volatile) volatile = true;
    const usage = `${n.name}(${fn.params.map((p) => p.name + (fn.variadic && p === fn.params.at(-1) ? ", …" : "")).join(", ")})`;
    const required = fn.params.filter((p) => !p.optional).length;
    const gave = n.args.length - (n.method ? 1 : 0);
    const want = (k: number) => `${n.name} needs ${k} ${k === 1 ? "value" : "values"}: ${fn.params.slice(0, k).map((q) => `${/^([aeio]|u(?!ni))/i.test(q.name) ? "an" : "a"} ${q.name}${q.name === "unit" ? ' such as "days"' : ""}`).join(", ").replace(/, ([^,]*)$/, " and $1")}. You gave ${gave}.`;
    if (n.args.length < required) return err(n, want(required));
    if (!fn.variadic && n.args.length > fn.params.length) return err(n, want(fn.params.length));
    const types: T[] = [];
    n.args.forEach((a, i) => {
      const p = fn.params[Math.min(i, fn.params.length - 1)];
      if (p.lambda) {
        const inner = new Map(scope);
        const l = types[0];
        inner.set("current", l?.k === "list" ? l.of : ANY);
        inner.set("index", N);
        types.push(walk(a, inner));
        return;
      }
      const t = walk(a, scope);
      types.push(t);
      const want = p.t.map((k) => KIND_NAME[k]).join(" or ");
      if (!fits(t, p.t)) err(a, `${label} needs ${want} for its ${p.name}, but this is ${typeName(t)}.${hint(t, want)}`);
    });
    if (n.name === "group") {
      const a = n.args[0];
      const pr = a.k === "prop" && !a.on ? props.find((x) => x.id === a.id) : undefined;
      if (!pr || pr.type !== "status") return err(a, `group() needs a status field, as in group({Status}).`);
    }
    if (n.name === "ifs")
      n.args.forEach((a, i) => {
        if (i % 2 === 0 && i < n.args.length - 1 && !fits(types[i], ["boolean"])) err(a, `ifs() needs a yes/no condition here, but this is ${typeName(types[i])}.`);
      });
    if (n.name === "if" && types.length === 3 && !unify(types[1], types[2]))
      return err(n, `Both results of if() should be the same type, but one is ${typeName(types[1])} and the other is ${typeName(types[2])}.`);
    return fn.returns(types);
  };

  const type = walk(ast, new Map());
  const depList = [...deps];
  if (opts.selfId && !errors.length) {
    const path = findCycle(props, opts.selfId, depList);
    if (path) {
      const at = depSpan.get(path[1]) ?? ast;
      errors.push({ start: at.s, end: at.e, message: cycleMessage(props, path) });
    }
  }
  return { deps: depList, type, volatile, errors };
}

