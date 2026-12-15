/*
 * The data behind a Graph block: x values and one y list per series, all worked out with the page's formula engine.
 * Drawing is left to the chart library (components/editor/calc/GraphChart.tsx); this file only produces rows.
 *
 *   x "range":  x is one number sweeping min..max in `points` steps; each series y is a formula of x and page names,
 *               like `A * sin(x)`. A y that gives a whole list (a page calculation like `Sales`) is plotted as is.
 *   x "list":   x is a list (a page calculation, `sequence(1, 10)`, `column("Expenses", "Month")`); each series y is a
 *               formula that gives a list of the same length, where `x` is that list: `map(x, current ^ 2)`.
 */
import { compile, evaluate, isError, toText, type FValue } from "../formula";
import { ANY, N, list } from "../formula/functions";
import type { Cx } from "../formula/functions";
import { parse } from "../formula/parser";
import { pageScope, tableRefs, type CalcBlock, type Solved } from "./index";

export type GraphType = "line" | "bar" | "scatter" | "area";
export type GraphSeries = { name: string; y: string };
export type GraphConfig = {
  title: string;
  type: GraphType;
  xLabel: string;
  yLabel: string;
  x: { mode: "range" | "list"; min: string; max: string; points: number; expr: string };
  series: GraphSeries[];
};
export const MAX_POINTS = 500;
export const MAX_SERIES = 8;

export const DEFAULT_GRAPH: GraphConfig = {
  title: "",
  type: "line",
  xLabel: "",
  yLabel: "",
  x: { mode: "range", min: "-10", max: "10", points: 200, expr: "" },
  series: [{ name: "", y: "sin(x)" }],
};

const s = (v: unknown, d: string, max = 2000) => (typeof v === "string" ? v.slice(0, max) : d);
export function parseGraph(raw: string | undefined): GraphConfig {
  let j: Record<string, unknown> = {};
  try {
    const x = JSON.parse(raw || "{}");
    if (x && typeof x === "object" && !Array.isArray(x)) j = x as Record<string, unknown>;
  } catch {}
  const x = (j.x && typeof j.x === "object" ? j.x : {}) as Record<string, unknown>;
  const d = DEFAULT_GRAPH;
  const series = Array.isArray(j.series) ? (j.series as Record<string, unknown>[]).slice(0, MAX_SERIES).map((r) => ({ name: s(r?.name, "", 80), y: s(r?.y, "") })) : d.series;
  return {
    title: s(j.title, "", 120),
    type: (["line", "bar", "scatter", "area"] as const).find((t) => t === j.type) ?? "line",
    xLabel: s(j.xLabel, "", 80),
    yLabel: s(j.yLabel, "", 80),
    x: {
      mode: x.mode === "list" ? "list" : "range",
      min: s(x.min, d.x.min, 200),
      max: s(x.max, d.x.max, 200),
      points: typeof x.points === "number" && x.points >= 2 ? Math.min(MAX_POINTS, Math.floor(x.points)) : d.x.points,
      expr: s(x.expr, ""),
    },
    series: series.length ? series : d.series,
  };
}

export type GraphData = {
  /** "number": x is numeric (a real axis); "category": labels. */
  xKind: "number" | "category";
  rows: ({ x: number | string } & Record<string, number | null | string>)[];
  series: { key: string; name: string; error: string | null }[];
  error: string | null;
  /** Table names the graph reads, so the page can load them. */
  tables: string[];
};

const seriesName = (g: GraphSeries, i: number) => g.name.trim() || g.y.trim() || `Series ${i + 1}`;

export function buildGraph(cfg: GraphConfig, blocks: CalcBlock[], solved: Solved, tables?: Cx["tables"]): GraphData {
  const out: GraphData = { xKind: "number", rows: [], series: cfg.series.map((g, i) => ({ key: `s${i}`, name: seriesName(g, i), error: null })), error: null, tables: [] };
  const { props, row } = pageScope(blocks, solved);
  const base = { bareNames: true, page: true } as const;
  const refs = new Set<string>();
  const run = (text: string, vars: Record<string, FValue>, types: Record<string, ReturnType<typeof list> | typeof N>) => {
    const c = compile(text, props, { ...base, vars: types });
    if (c.errors.length || !c.ast) return { error: c.errors[0]?.message ?? "This formula has an error.", c };
    tableRefs(c.ast).forEach((t) => refs.add(t));
    return { c, run: (v: Record<string, FValue>) => evaluate(c.ast, { row, props, vars: v, tables }) };
  };
  const scalar = (text: string, what: string): number | null => {
    const r = run(text, {}, {});
    if (!r.run) return (out.error = `${what}: ${r.error}`), null;
    const v = r.run({});
    if (isError(v)) return (out.error = `${what}: ${v.error}`), null;
    return typeof v === "number" ? v : ((out.error = `${what} needs a number.`), null);
  };

  const started = Date.now();
  let xs: (number | string)[] = [];
  if (cfg.x.mode === "range") {
    const lo = scalar(cfg.x.min, "Start of x"), hi = scalar(cfg.x.max, "End of x");
    if (lo === null || hi === null) return finish(out, refs);
    if (lo === hi) return (out.error = "The start and end of x are the same."), finish(out, refs);
    const n = Math.max(2, Math.min(MAX_POINTS, cfg.x.points));
    xs = Array.from({ length: n }, (_, i) => lo + ((hi - lo) * i) / (n - 1));
  } else {
    const r = run(cfg.x.expr, {}, {});
    if (!r.run) return (out.error = `x values: ${r.error}`), finish(out, refs);
    const v = r.run({});
    if (isError(v)) return (out.error = `x values: ${v.error}`), finish(out, refs);
    if (!Array.isArray(v)) return (out.error = "x values must be a list, like sequence(1, 10) or a list on this page."), finish(out, refs);
    xs = v.slice(0, MAX_POINTS).map((x) => (typeof x === "number" ? x : toText(x)));
  }
  out.xKind = xs.every((x) => typeof x === "number") ? "number" : "category";
  const rows: GraphData["rows"] = xs.map((x) => ({ x }));

  cfg.series.forEach((g, si) => {
    const key = `s${si}`, meta = out.series[si];
    if (!g.y.trim()) return void (meta.error = "Type a formula for y.");
    if (cfg.x.mode === "list") {
      const r = run(g.y, {}, { x: list(ANY) });
      if (!r.run) return void (meta.error = r.error ?? null);
      const v = r.run({ x: xs });
      if (isError(v)) return void (meta.error = v.error);
      if (!Array.isArray(v)) return void (meta.error = "y must be a list the same length as x, like map(x, current * 2).");
      if (v.length !== xs.length) return void (meta.error = `y has ${v.length} values but x has ${xs.length}.`);
      v.forEach((y, i) => (rows[i][key] = typeof y === "number" && Number.isFinite(y) ? y : null));
      return;
    }
    const r = run(g.y, {}, { x: N });
    if (!r.run) return void (meta.error = r.error ?? null);
    let firstError: string | null = null, good = 0;
    for (let i = 0; i < xs.length; i++) {
      if (Date.now() - started > 3000) return void (meta.error = "This graph took too long to work out. Use fewer points or a simpler formula.");
      const v = r.run({ x: xs[i] as number });
      if (Array.isArray(v)) {
        // The whole y is a list on the page: plot it once, against x if the lengths match, else against 1, 2, 3…
        const ys = v.slice(0, MAX_POINTS);
        if (ys.length !== rows.length) {
          rows.length = 0;
          ys.forEach((_, j) => rows.push({ x: j + 1 }));
        }
        ys.forEach((y, j) => (rows[j][key] = typeof y === "number" && Number.isFinite(y) ? y : null));
        return;
      }
      if (isError(v) || typeof v !== "number" || !Number.isFinite(v)) {
        firstError ??= isError(v) ? v.error : "Not a number here.";
        rows[i][key] = null;
      } else (rows[i][key] = v), good++;
    }
    if (!good) meta.error = firstError ?? "No points to draw.";
  });
  out.rows = rows;
  return finish(out, refs);
}

function finish(out: GraphData, refs: Set<string>) {
  out.tables = [...refs];
  return out;
}

/** Table names a graph config reads, found in the formula text alone (the page loads these before the first draw). */
export function graphTableRefs(cfg: GraphConfig): string[] {
  const refs = new Set<string>();
  for (const t of [cfg.x.mode === "list" ? cfg.x.expr : "", ...cfg.series.map((g) => g.y)])
    if (t.trim())
      try {
        tableRefs(parse(t), refs);
      } catch {}
  return [...refs];
}
