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
import { FormulaError } from "./lexer";
import { parse, type Node } from "./parser";

export const MAX_LENGTH = 2000;

export type Compiled = { text: string; ast: Node | null; deps: string[]; type: FType; volatile: boolean; errors: FormulaIssue[] };

export function compile(text: string, props: Prop[], opts: CheckOpts = {}): Compiled {
  const fail = (errors: FormulaIssue[]): Compiled => ({ text, ast: null, deps: [], type: "empty", volatile: false, errors });
  if (!text.trim()) return fail([{ start: 0, end: 0, message: "Type a formula." }]);
  if (text.length > MAX_LENGTH) return fail([{ start: MAX_LENGTH, end: text.length, message: `Formulas can be up to ${MAX_LENGTH} characters.` }]);
  let ast: Node;
  try {
    ast = parse(text);
  } catch (e) {
    if (e instanceof FormulaError) return fail([{ start: e.start, end: e.end, message: e.message }]);
    throw e;
  }
  const out = check(ast, props, { ...opts, src: text });
  return { text, ast: out.errors.length ? null : ast, deps: out.deps, type: toFType(out.type), volatile: out.volatile, errors: out.errors };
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
