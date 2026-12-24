/*
 * Formula engine (Notion Formulas 2.0). Pure: runs on the server (authoritative, stores results) and on
 * the client (editor preview, optimistic recompute).
 *
 *   const c = compile('prop("Hours") * 2', props, { selfId });   // c.errors empty → c.ast is safe to store
 *   const v = evaluate(c.ast, { row, props, people, now });     // FValue | { error }
 *   render(c.ast, props)                                         // text with today's property names
 */
import type { FType, NumberFormat, PropConfig } from "../props/types";
import { check, toFType, type CheckOpts, type FormulaIssue, type Prop } from "./check";
import { FormulaError, scan } from "./lexer";
import { parse, type Node } from "./parser";

export const MAX_LENGTH = 2000;

export type Compiled = { text: string; ast: Node | null; deps: string[]; type: FType; volatile: boolean; errors: FormulaIssue[] };

type Run = Compiled & { /** 0: the text didn't parse; 1: it parsed and was checked. */ stage: 0 | 1 };
function run(text: string, props: Prop[], opts: CheckOpts): Run {
  const fail = (errors: FormulaIssue[]): Run => ({ text, ast: null, deps: [], type: "empty", volatile: false, errors, stage: 0 });
  if (!text.trim()) return fail([{ start: 0, end: 0, message: "Type a formula." }]);
  if (text.length > MAX_LENGTH) return fail([{ start: MAX_LENGTH, end: text.length, message: `Formulas can be up to ${MAX_LENGTH} characters.` }]);
  let ast: Node;
  try {
    ast = parse(text);
  } catch (e) {
    if (e instanceof FormulaError) return fail([e.fix ? { start: e.start, end: e.end, message: e.message, fix: e.fix } : { start: e.start, end: e.end, message: e.message }]);
    throw e;
  }
  const out = check(ast, props, { ...opts, src: text });
  return { text, ast: out.errors.length ? null : ast, deps: out.deps, type: toFType(out.type), volatile: out.volatile, errors: out.errors, stage: 1 };
}

const isWord = (c: string | undefined) => !!c && /[\p{L}\p{N}_]/u.test(c);
/**
 * Column names typed without braces (`qty * unit price`) and option names typed without quotes (`= in progress`),
 * outside quotes and braces: one fix that braces and quotes them all. A column name wins over an option's.
 */
function unbraced(text: string, props: Prop[], opts: CheckOpts): { issue: FormulaIssue; spans: [number, number][] } | null {
  const segs = scan(text).filter((g) => text.slice(g.start, g.end).trim());
  if (segs.some((g) => g.open)) return null;
  const at = (i: number) => (segs[i] ? text.slice(segs[i].start, segs[i].end) : "");
  const taken = new Set(["and", "or", "not", "true", "false", ...Object.keys(opts.vars ?? {}).map((v) => v.toLowerCase())]);
  segs.forEach((g, i) => {
    if (g.kind !== "word" || !/^lets?$/i.test(at(i)) || at(i + 1) !== "(") return;
    // the names a let() gives: a single word in every other place
    for (let j = i + 2, depth = 1, arg = 0; j < segs.length && depth > 0; j++) {
      const c = segs[j].kind === "other" ? at(j) : "";
      if (c === "(" || c === "[") depth++;
      else if (c === ")" || c === "]") depth--;
      else if (c === "," && depth === 1) arg++;
      else if (depth === 1 && arg % 2 === 0 && segs[j].kind === "word" && /^[(,]$/.test(at(j - 1)) && at(j + 1) === ",") taken.add(at(j).toLowerCase());
    }
  });
  const usable = (n: string) => /^[\p{L}_]/u.test(n) && n.trim() === n && !taken.has(n.toLowerCase());
  // Where bare names are allowed (page calculations) only a name of several words needs its braces.
  const cols = props.map((p) => p.name).filter((n) => usable(n) && !/[{}]/.test(n) && !(opts.bareNames && /^[\p{L}\p{N}_]+$/u.test(n)));
  const texts = opts.bareNames ? [] : props.flatMap((p) => (p.options ?? []).map((o) => o.name)).filter(usable);
  const names = [...cols, ...texts].sort((a, b) => b.length - a.length); // stable: of two the same, the column comes first
  const spans: [number, number][] = [], found: string[] = [], quoted: string[] = [];
  let out = "";
  for (const g of segs) {
    if (g.kind !== "word" || text[g.start - 1] === "." || g.start < (spans.at(-1)?.[1] ?? 0)) continue;
    const name = names.find((n) => {
      const end = g.start + n.length;
      return text.slice(g.start, end).toLowerCase() === n.toLowerCase() && !isWord(text[end]) && !/^\s*\(/.test(text.slice(end)) && !segs.some((x) => x.start < end && x.end > g.start && (x.kind === "text" || x.kind === "brace"));
    });
    if (!name) continue;
    const col = cols.some((n) => n.toLowerCase() === name.toLowerCase());
    const as = col ? `{${name}}` : JSON.stringify(name);
    out += (spans.length ? text.slice(spans.at(-1)![1], g.start) : "") + as;
    spans.push([g.start, g.start + name.length]);
    if (!(col ? found : quoted).includes(as)) (col ? found : quoted).push(as);
  }
  if (!spans.length) return null;
  const [start, end] = [spans[0][0], spans.at(-1)![1]];
  const message = [found.length && `Column names go in braces: ${found.join(", ")}.`, quoted.length && `Text goes in double quotes: ${quoted.join(", ")}.`].filter(Boolean).join(" ");
  return { issue: { start, end, message, fix: { start, end, text: out } }, spans };
}

/** ₹500, $500, Rs 500 outside quotes and braces: one fix that leaves the plain numbers. */
function amounts(text: string): ReturnType<typeof unbraced> {
  const closed = scan(text).filter((g) => g.kind === "text" || g.kind === "brace");
  const hits = [...text.matchAll(/(?:[₹$€£]|\b(?:Rs\.?|INR)) *(\d[\d,]*(?:\.\d+)?)/giu)].filter((m) => !closed.some((g) => g.start <= m.index && m.index < g.end));
  if (!hits.length) return null;
  const spans = hits.map((m): [number, number] => [m.index, m.index + m[0].length]);
  const num = (m: RegExpMatchArray) => m[1].replace(/,/g, "");
  const [start, end] = [spans[0][0], spans.at(-1)![1]];
  const out = hits.reduce((o, m, i) => o + num(m) + text.slice(spans[i][1], spans[i + 1]?.[0] ?? spans[i][1]), "");
  return { issue: { start, end, message: `Write amounts as plain numbers: ${num(hits[0])}.`, fix: { start, end, text: out } }, spans };
}

/** A `{` that was never closed, when a column name follows it. */
function closeBrace(text: string, props: Prop[]): FormulaIssue["fix"] {
  const g = scan(text).at(-1);
  if (!g?.open || g.kind !== "brace") return undefined;
  const rest = text.slice(g.start + 1);
  const name = props.map((p) => p.name).sort((a, b) => b.length - a.length).find((n) => rest.trimStart().toLowerCase().startsWith(n.toLowerCase()) && !isWord(rest.trimStart()[n.length]));
  return name ? { start: g.start, end: g.start + 1 + (rest.length - rest.trimStart().length) + name.length, text: `{${name}}` } : undefined;
}

export function compile(text: string, props: Prop[], opts: CheckOpts = {}): Compiled {
  const { stage, ...c } = run(text, props, opts);
  if (!c.errors.length) return c;
  const apply = (f: NonNullable<FormulaIssue["fix"]>) => run(text.slice(0, f.start) + f.text + text.slice(f.end), props, opts);
  /** A fix is only offered when it gets the formula further: it parses now, or has fewer errors. */
  const helps = (f: NonNullable<FormulaIssue["fix"]>, message: string) => {
    const after = apply(f);
    return !after.errors.length || after.stage > stage || (after.stage === stage && (stage ? after.errors.length < c.errors.length : after.errors[0].message !== message));
  };
  if (!stage && !c.errors[0].fix) c.errors[0].fix = closeBrace(text, props);
  let errors = c.errors.map((e) => {
    const { fix, ...rest } = e;
    return !fix || helps(fix, e.message) ? e : rest;
  });
  const first: FormulaIssue[] = [];
  for (const x of [amounts(text), unbraced(text, props, opts)])
    if (x && helps(x.issue.fix!, c.errors[0].message)) {
      first.push(x.issue);
      errors = stage ? errors.filter((e) => !x.spans.some(([s, end]) => e.start < end && e.end > s)) : [];
    }
  return { ...c, errors: [...first, ...errors] };
}

/** The config to store on a formula property (config.formula). */
export function formulaConfig(c: Compiled, format?: NumberFormat, latex?: boolean): NonNullable<PropConfig["formula"]> {
  const cfg: NonNullable<PropConfig["formula"]> = { text: c.text, ast: c.ast, deps: c.deps, type: c.type, volatile: c.volatile, error: c.errors[0]?.message ?? null };
  if (format) cfg.format = format;
  if (latex) cfg.latex = true;
  return cfg;
}

export { evaluate, isError, propValue, DEFAULT_TZ, type EvalCtx, type Row as FormulaRow } from "./eval";
export { render } from "./render";
export { findCycle, cycleMessage, propType, type FormulaIssue, type CheckOpts, type Prop as FormulaProp } from "./check";
export { FUNCS } from "./funcs";
export { KEYWORDS, toText, type FValue, type FResult, type FDate, type FRich, type Run, type FPerson, type FPage } from "./functions";
export type { Node as FormulaAst } from "./parser";
export { suggest, callAt, splitHelp, examplesFor, paint, functionInsert, type Suggestion } from "./assist";
