/*
 * Page calculations: the pure part. Each Calculation block on a page is a named value, either typed in (number, slider,
 * toggle, text) or a formula in the same language as table Formula columns. Blocks read each other by name
 * (`Price * Qty`, `{Unit price}` or `prop("Unit price")`), which makes a chain: change an input and everything
 * downstream is worked out again. solveCalcs() finds the order, flags cycles and returns each block's value or error.
 *
 * It reuses the table engine: the page is a pretend row whose "properties" are the blocks (inputs are number / text /
 * checkbox properties, formulas are formula properties whose computed value is the result), so type checking,
 * dependency tracking and evaluation are the formula engine's own. Nothing here evals JavaScript.
 */
import { compile, evaluate, isError, type FormulaAst, type FormulaIssue, type FormulaProp, type FormulaRow, type FValue } from "../formula";
import type { Cx } from "../formula/functions";
import type { FType, NumberFormat } from "../props/types";
import { formatNumber } from "../number-format";
import { toText } from "../formula";

export type InputKind = "number" | "slider" | "toggle" | "text";
export type CalcConfig = {
  /** The variable name other blocks use. */
  name: string;
  /** A caption shown instead of the name (optional). */
  label: string;
  mode: "input" | "formula";
  input: InputKind;
  /** The input's value. */
  value: number | string | boolean;
  formula: string;
  min: number;
  max: number;
  step: number;
  format?: NumberFormat;
  unit: string;
  /** The last result worked out, kept so the server render and exports have something to show. */
  last?: FValue | { error: string };
};
export type CalcBlock = { id: string; cfg: CalcConfig };
export type CalcResult = { value: FValue; error: string | null; /** The engine's one-click fix for the error, as places in the formula text. */ fix?: FormulaIssue["fix"]; deps: string[]; type: FType; tables: string[] };

export const DEFAULT_CALC: CalcConfig = { name: "", label: "", mode: "input", input: "number", value: 0, formula: "", min: 0, max: 100, step: 1, unit: "" };
const num = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? v : d);
const str = (v: unknown, d: string, max = 2000) => (typeof v === "string" ? v.slice(0, max) : d);

/** Reads a block's config JSON; anything missing or wrong takes its default, so a damaged block still opens. */
export function parseCalc(raw: string | undefined): CalcConfig {
  let j: Record<string, unknown> = {};
  try {
    const x = JSON.parse(raw || "{}");
    if (x && typeof x === "object" && !Array.isArray(x)) j = x as Record<string, unknown>;
  } catch {}
  const input = (["number", "slider", "toggle", "text"] as const).find((k) => k === j.input) ?? "number";
  const base = { ...DEFAULT_CALC, input };
  const value = input === "toggle" ? j.value === true : input === "text" ? str(j.value, "") : num(j.value, 0);
  const cfg: CalcConfig = {
    name: str(j.name, "", 60).trim(),
    label: str(j.label, "", 120),
    mode: j.mode === "formula" ? "formula" : "input",
    input,
    value,
    formula: str(j.formula, ""),
    min: num(j.min, base.min),
    max: num(j.max, base.max),
    step: num(j.step, base.step) > 0 ? num(j.step, base.step) : 1,
    unit: str(j.unit, "", 20),
  };
  if (j.format && typeof j.format === "object") cfg.format = j.format as NumberFormat;
  if (j.last !== undefined) cfg.last = j.last as CalcConfig["last"];
  return cfg;
}
export const stringifyCalc = (c: CalcConfig) => JSON.stringify(c);

/** "Calc1", "Calc2"… the first name no block on the page has. */
export function nextName(taken: string[]): string {
  const t = new Set(taken.map((n) => n.toLowerCase()));
  for (let i = 1; ; i++) if (!t.has(`calc${i}`)) return `Calc${i}`;
}

export type TableSource = { id: string; title: string; where?: string; parentId?: string | null };
const lc = (s: string) => s.trim().toLowerCase();
/** A table reference is its id (what the graph picker writes) or, for older formulas, its title if only one table has it. */
export function resolveTable<T extends { id: string; title: string }>(sources: T[], ref: string): { table: T } | { error: string } | null {
  const byId = sources.find((s) => lc(s.id) === lc(ref));
  if (byId) return { table: byId };
  const hits = sources.filter((s) => lc(s.title) === lc(ref));
  if (hits.length === 1) return { table: hits[0] };
  if (hits.length > 1) return { error: `More than one table is called ${ref.trim()} — pick it from the list.` };
  return null;
}

/** Table names a compiled formula reads through column() and rowCount(), so the page can load them first. */
export function tableRefs(ast: unknown, out = new Set<string>()): string[] {
  if (Array.isArray(ast)) ast.forEach((a) => tableRefs(a, out));
  else if (ast && typeof ast === "object") {
    const n = ast as { k?: string; name?: string; args?: { k?: string; v?: string }[] };
    if (n.k === "call" && (n.name === "column" || n.name === "rowCount") && n.args?.[0]?.k === "str") out.add(n.args[0].v ?? "");
    for (const v of Object.values(ast)) if (v && typeof v === "object") tableRefs(v, out);
  }
  return [...out];
}

const typeOf = (c: CalcConfig): FormulaProp["type"] => (c.mode === "formula" ? "formula" : c.input === "toggle" ? "checkbox" : c.input === "text" ? "text" : "number");
const propOf = (b: CalcBlock, ftype: FType, deps: string[]): FormulaProp => ({
  id: b.id,
  name: b.cfg.name,
  type: typeOf(b.cfg),
  options: [],
  config: b.cfg.mode === "formula" ? { formula: { text: b.cfg.formula, ast: null, deps, type: ftype, volatile: false, error: null } } : {},
});

const COMPILE = { bareNames: true, page: true } as const;
export type Solved = Map<string, CalcResult>;

/**
 * Works out every block. `tables` supplies column() and rowCount(). Blocks with no name can't be read by others
 * but still work; a name used twice belongs to the first block, and the later one shows an error.
 */
export function solveCalcs(blocks: CalcBlock[], tables?: Cx["tables"]): Solved {
  const out: Solved = new Map();
  const seen = new Map<string, string>();
  const dup = new Set<string>();
  for (const b of blocks) {
    const key = b.cfg.name.toLowerCase();
    if (!key) continue;
    if (seen.has(key)) dup.add(b.id);
    else seen.set(key, b.id);
  }
  // Blocks that others can read: named, and not a repeat of an earlier name.
  const named = blocks.filter((b) => b.cfg.name && !dup.has(b.id));
  const fail = (b: CalcBlock, error: string, deps: string[] = []) => out.set(b.id, { value: null, error, deps, type: "empty", tables: [] });

  // Pass 1: the dependencies of every formula, with every formula typed "empty" (fits anything).
  const props0 = named.map((b) => propOf(b, "empty", []));
  const deps = new Map<string, string[]>();
  const early = new Map<string, string>();
  for (const b of blocks) {
    if (b.cfg.mode !== "formula") continue;
    const c = compile(b.cfg.formula, props0, { ...COMPILE, selfId: b.id });
    deps.set(b.id, c.deps);
    if (c.errors.length) early.set(b.id, c.errors[0].message);
  }

  // Cycles: a depth-first walk over formula dependencies; every block on a loop gets the loop as its error.
  const nameOf = (id: string) => blocks.find((b) => b.id === id)?.cfg.name || "?";
  const cyclic = new Map<string, string>();
  const state = new Map<string, 1 | 2>();
  const stack: string[] = [];
  const walk = (id: string) => {
    state.set(id, 1);
    stack.push(id);
    for (const d of deps.get(id) ?? []) {
      if (state.get(d) === 1) {
        const loop = stack.slice(stack.indexOf(d));
        const msg = loop.length === 1 ? `${nameOf(d)} can't read itself.` : `These blocks read each other in a circle: ${[...loop, d].map(nameOf).join(" › ")}.`;
        for (const x of loop) cyclic.set(x, msg);
      } else if (!state.has(d)) walk(d);
    }
    stack.pop();
    state.set(id, 2);
  };
  for (const id of deps.keys()) if (!state.has(id)) walk(id);

  // Order: dependencies first (post-order over the same walk), skipping blocks on a loop.
  const order: string[] = [];
  const done = new Set<string>();
  const place = (id: string) => {
    if (done.has(id)) return;
    done.add(id);
    for (const d of deps.get(id) ?? []) place(d);
    order.push(id);
  };
  for (const b of blocks) place(b.id);

  // Pass 2: in order, with the types and values of what has been worked out so far.
  const props: FormulaProp[] = named.map((b) => propOf(b, "empty", deps.get(b.id) ?? []));
  const row: FormulaRow = { id: "page", title: "", props: {}, computed: {} };
  for (const b of named) if (b.cfg.mode === "input") row.props[b.id] = b.cfg.input === "toggle" ? b.cfg.value === true : b.cfg.value;
  const byId = new Map(blocks.map((b) => [b.id, b]));
  for (const id of order) {
    const b = byId.get(id)!;
    const publish = (r: CalcResult) => {
      out.set(id, r);
      const p = props.find((x) => x.id === id);
      if (!p) return;
      row.computed![id] = r.error ? { error: r.error } : r.value;
      if (p.config?.formula) p.config.formula.type = r.type;
    };
    if (dup.has(id)) {
      publish({ value: null, error: `Another block is already called ${b.cfg.name}. Names must be different.`, deps: [], type: "empty", tables: [] });
      continue;
    }
    if (b.cfg.mode === "input") {
      const v = b.cfg.value;
      publish({ value: v, error: null, deps: [], type: typeof v === "number" ? "number" : typeof v === "boolean" ? "boolean" : "text", tables: [] });
      continue;
    }
    if (cyclic.has(id)) {
      publish({ value: null, error: cyclic.get(id)!, deps: deps.get(id) ?? [], type: "empty", tables: [] });
      continue;
    }
    if (!b.cfg.formula.trim()) {
      publish({ value: null, error: "Type a formula, or switch this block to an input.", deps: [], type: "empty", tables: [] });
      continue;
    }
    const c = compile(b.cfg.formula, props, { ...COMPILE, selfId: id });
    if (c.errors.length || !c.ast) {
      publish({ value: null, error: c.errors[0]?.message ?? early.get(id) ?? "This formula has an error.", fix: c.errors[0]?.fix, deps: c.deps, type: "empty", tables: [] });
      continue;
    }
    const v = evaluate(c.ast, { row, props, tables });
    publish(isError(v) ? { value: null, error: v.error, deps: c.deps, type: "empty", tables: tableRefs(c.ast) } : { value: v, error: null, deps: c.deps, type: c.type, tables: tableRefs(c.ast) });
  }
  for (const b of blocks) if (!out.has(b.id)) fail(b, dup.has(b.id) ? `Another block is already called ${b.cfg.name}. Names must be different.` : "This block has no result.");
  return out;
}

/** What a graph needs to read page values: the properties and the row. Same shape the solver used. */
export function pageScope(blocks: CalcBlock[], solved: Solved): { props: FormulaProp[]; row: FormulaRow } {
  const seen = new Set<string>();
  const named = blocks.filter((b) => {
    const k = b.cfg.name.toLowerCase();
    if (!k || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const row: FormulaRow = { id: "page", title: "", props: {}, computed: {} };
  const props = named.map((b) => {
    const r = solved.get(b.id);
    const p = propOf(b, r?.type ?? "empty", r?.deps ?? []);
    if (b.cfg.mode === "input") row.props[b.id] = b.cfg.input === "toggle" ? b.cfg.value === true : b.cfg.value;
    else row.computed![b.id] = r?.error ? { error: r.error } : (r?.value ?? null);
    return p;
  });
  return { props, row };
}

/** A result as the block shows it: numbers in their format, lists as a few items, errors as their message. */
export function showValue(v: FValue | undefined, cfg: Pick<CalcConfig, "format" | "unit">): string {
  const one = (x: FValue): string => (typeof x === "number" ? formatNumber(x, cfg.format) : typeof x === "boolean" ? (x ? "Yes" : "No") : toText(x));
  if (v === null || v === undefined) return "";
  if (Array.isArray(v)) return `[${v.slice(0, 6).map(one).join(", ")}${v.length > 6 ? `, … ${v.length} items` : ""}]`;
  return one(v) + (typeof v === "number" && cfg.unit ? ` ${cfg.unit}` : "");
}
export type { FormulaAst };
