"use client";

/*
 * Graph block (`/graph`, `/plot`, `/chart`): plots formulas of x, page calculations (lists) or table columns as a
 * line, bar, scatter or area chart. What to plot is configured with formulas on the page's variables; the numbers come
 * from src/lib/calc/graph.ts and Recharts draws them (lazy-loaded, so pages without a graph never download it).
 */
import { createReactBlockSpec } from "@blocknote/react";
import { useTranslations } from "next-intl";
import dynamic from "next/dynamic";
import { useContext, useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { cx } from "@/components/ui/cx";
import { IconClose, IconPlus } from "@/components/ui/icons";
import { selectClass } from "@/components/ui/Input";
import { Skeleton } from "@/components/ui/Skeleton";
import type { TableSource } from "@/lib/calc";
import { buildGraph, MAX_POINTS, MAX_SERIES, OPS, parseGraph, type GraphConfig, type GraphOp, type GraphType } from "@/lib/calc/graph";
import { browserToday } from "@/components/drive/app-text";
import { useUserLocale } from "@/i18n/user-locale";
import { formatNumber as plainNumber } from "@/lib/format";
import { compile, examplesFor, toText, type FormulaProp } from "@/lib/formula";
import { formatNumber } from "@/lib/number-format";
import { numberFormatOf } from "@/lib/props/registry";
import { kindOf } from "@/lib/views/spec";
import { listComponentSources } from "@/server/component-actions";
import { fetchTable, type TableData } from "../components/data";
import { HostPageContext } from "../components/ComponentBlock";
import { ExprInput } from "./ExprInput";
import { usePageCalc } from "./store";

const GraphChart = dynamic(() => import("./GraphChart"), { ssr: false, loading: () => <Skeleton w="100%" style={{ height: 300 }} /> });
type Ed = Parameters<typeof usePageCalc>[0];
const field = selectClass;
/** How buildGraph marks an error of the data graph's calculation. */
const CALC = "Calculation: ";
const TYPES: GraphType[] = ["line", "bar", "scatter", "area"];

function save(editor: Ed, id: string, next: GraphConfig) {
  editor.updateBlock(id, { props: { config: JSON.stringify(next) } } as never);
}

/** The chosen table's columns, loaded once per table. */
function useColumns(table: string) {
  const [cols, setCols] = useState<{ table: string; list: TableData["props"] } | null>(null);
  useEffect(() => {
    if (!table) return;
    let live = true;
    void fetchTable(table).then((r) => live && setCols({ table, list: r.ok ? r.data.props : [] }));
    return () => {
      live = false;
    };
  }, [table]);
  return cols && cols.table === table ? cols.list : NONE;
}
const NONE: TableData["props"] = [];

const pill = (on: boolean) => cx("h-11 shrink-0 rounded-full px-2.5 text-sm transition-colors min-[768px]:h-7", on ? "bg-active font-medium text-ink" : "text-ink-3 hover:bg-hover hover:text-ink");
const caption = "text-xs text-ink-3";

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className={cx(caption, "flex min-w-0 flex-col gap-1")}>
      {label}
      {children}
    </label>
  );
}

/** Data graph, edited where it sits: table, x column, the y columns (any number), an operation and an optional calculation. */
function DataControls({ cfg, cols, calcError, set }: { cfg: GraphConfig; cols: TableData["props"]; /** The engine's error for the calculation, if it has one. */ calcError?: string; set: (c: GraphConfig) => void }) {
  const t = useTranslations("editor.graph");
  const tOp = useTranslations("labels.graphOp");
  const id = useId();
  const host = useContext(HostPageContext);
  const [tables, setTables] = useState<TableSource[] | null>(null);
  useEffect(() => void listComponentSources().then((r) => setTables(r.ok ? r.data.tables : [])), []);
  const src = cfg.source;
  const put = (patch: Partial<GraphConfig["source"]>) => set({ ...cfg, source: { ...src, ...patch } });
  const ordered = tables ? [...tables.filter((x) => x.parentId === host), ...tables.filter((x) => x.parentId !== host)] : [];
  const numbers = cols.filter((c) => kindOf(c) === "number");
  // A calculation the engine refuses is checked again against the table's own columns, so the message and its fix speak of them.
  const issue = calcError ? (compile(src.expr, cols as FormulaProp[]).errors[0] ?? { message: calcError }) : null;
  const select = cx(field, "min-[640px]:w-auto! min-[640px]:max-w-56");
  return (
    <div className="flex flex-col gap-2">
      <div className="grid grid-cols-2 gap-2 min-[640px]:flex min-[640px]:flex-wrap">
        <div className="col-span-2 min-w-0">
          <Field label={t("table")}>
            <select value={src.table} onChange={(e) => put({ table: e.target.value, x: "", ys: [], expr: "" })} className={select}>
              <option value="">{tables ? t("tablePick") : t("loading")}</option>
              {ordered.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.title}
                </option>
              ))}
            </select>
          </Field>
        </div>
        {src.table ? (
          <>
            <Field label={t("labels")}>
              <select value={src.x} onChange={(e) => put({ x: e.target.value })} className={select}>
                <option value="">{t("rowNumber")}</option>
                {cols.map((c) => (
                  <option key={c.name}>{c.name}</option>
                ))}
              </select>
            </Field>
            <Field label={t("operation")}>
              <select value={src.op} onChange={(e) => put({ op: e.target.value as GraphOp })} className={select}>
                {OPS.map(([v]) => (
                  <option key={v} value={v}>
                    {tOp(v)}
                  </option>
                ))}
              </select>
            </Field>
          </>
        ) : null}
      </div>
      {src.table ? (
        <>
          <div className="flex flex-col gap-1">
            <span id={`${id}-cols`} className={caption}>
              {t("columns")}
            </span>
            <div role="group" aria-labelledby={`${id}-cols`} className="flex flex-wrap items-center gap-1">
              {cols
                .filter((c) => numbers.includes(c) || src.ys.includes(c.name))
                .map((c) => (
                  <button key={c.name} type="button" aria-pressed={src.ys.includes(c.name)} onClick={() => put({ ys: src.ys.includes(c.name) ? src.ys.filter((y) => y !== c.name) : [...src.ys, c.name].slice(0, MAX_SERIES) })} className={pill(src.ys.includes(c.name))}>
                    {c.name}
                  </button>
                ))}
            </div>
          </div>
          <div className="flex flex-col gap-1">
            <span className={caption}>{t("calculation")}</span>
            <ExprInput key={src.table} value={src.expr} braced names={numbers.map((c) => c.name)} where={tables?.find((x) => x.id === src.table)?.title ?? ""} label={t("calculation")} placeholder={examplesFor(numbers as FormulaProp[]).find((x) => x.key === "math")?.text} maxLength={500} issue={issue} onCommit={(expr) => put({ expr })} />
          </div>
        </>
      ) : null}
    </div>
  );
}

/** Function graph (older graphs, and the Function option): x range and the equations, inline. */
function FunctionControls({ cfg, names, series, set }: { cfg: GraphConfig; names: string[]; series: ReturnType<typeof buildGraph>["series"]; set: (c: GraphConfig) => void }) {
  const t = useTranslations("editor.graph");
  const setSeries = (i: number, patch: Partial<GraphConfig["series"][number]>) => set({ ...cfg, series: cfg.series.map((s, j) => (j === i ? { ...s, ...patch } : s)) });
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-end gap-2">
        <div role="radiogroup" aria-label={t("xValues")} className="flex gap-0.5 rounded-full bg-active p-0.5">
          {([["range", t("range")], ["list", t("list")]] as const).map(([v, label]) => (
            <button key={v} type="button" role="radio" aria-checked={cfg.x.mode === v} onClick={() => set({ ...cfg, x: { ...cfg.x, mode: v } })} className={cx("h-7 rounded-full px-2.5 text-sm font-medium transition-colors", cfg.x.mode === v ? "bg-surface-raised text-ink shadow-sm" : "text-ink-3 hover:text-ink")}>
              {label}
            </button>
          ))}
        </div>
        {cfg.x.mode === "range" ? (
          <>
            <span className="flex items-center gap-1.5 text-sm text-ink-3">
              {t("xFrom")} <ExprInput className="w-20" value={cfg.x.min} names={names} label={t("xFrom")} onCommit={(min) => set({ ...cfg, x: { ...cfg.x, min } })} />
              {t("to")} <ExprInput className="w-20" value={cfg.x.max} names={names} label={t("xTo")} onCommit={(max) => set({ ...cfg, x: { ...cfg.x, max } })} />
            </span>
            <input aria-label={t("points")} type="number" min={2} max={MAX_POINTS} value={cfg.x.points} onChange={(e) => e.target.valueAsNumber >= 2 && set({ ...cfg, x: { ...cfg.x, points: Math.min(MAX_POINTS, Math.floor(e.target.valueAsNumber)) } })} className={cx(field, "num w-20!")} />
          </>
        ) : (
          <ExprInput className="min-w-48 flex-1" value={cfg.x.expr} names={names} label={t("xList")} placeholder="sequence(1, 10)" onCommit={(expr) => set({ ...cfg, x: { ...cfg.x, expr } })} />
        )}
      </div>
      {cfg.series.map((s, i) => (
        <div key={i} className="flex items-start gap-1.5">
          <span className="w-6 shrink-0 text-right text-sm leading-8 text-ink-3">y{cfg.series.length > 1 ? i + 1 : ""} =</span>
          <ExprInput className="min-w-0 flex-1" value={s.y} names={names} extra={[{ label: "x", help: cfg.x.mode === "range" ? t("xValue") : t("xValueList"), insert: "x" }]} label={t("seriesFormula", { number: String(i + 1) })} placeholder={cfg.x.mode === "range" ? "A * sin(x)" : "map(x, current ^ 2)"} issue={series[i]?.error && !series[i].error!.includes("Loading") ? { message: series[i].error!, fix: series[i].fix } : null} onCommit={(y) => setSeries(i, { y })} />
          {cfg.series.length > 1 ? (
            <button type="button" aria-label={t("removeSeries", { number: String(i + 1) })} onClick={() => set({ ...cfg, series: cfg.series.filter((_, j) => j !== i) })} className="inline-flex size-8 shrink-0 items-center justify-center rounded-sm text-ink-4 hover:bg-hover hover:text-ink-2">
              <IconClose size={14} />
            </button>
          ) : null}
        </div>
      ))}
      {cfg.series.length < MAX_SERIES ? (
        <Button size="sm" variant="ghost" className="self-start" onClick={() => set({ ...cfg, series: [...cfg.series, { name: "", y: "" }] })}>
          <IconPlus size={14} /> {t("addSeries")}
        </Button>
      ) : null}
    </div>
  );
}

function DataTable({ data, num }: { data: ReturnType<typeof buildGraph>; num: (v: number) => string }) {
  const t = useTranslations("editor.graph");
  const cols = data.series.filter((s) => !s.error);
  return (
    <div className="max-h-60 overflow-auto rounded-sm border border-line">
      <table className="num w-full border-collapse text-sm">
        <caption className="sr-only">{t("plotted")}</caption>
        <thead className="sticky top-0 bg-surface">
          <tr>
            <th scope="col" className="px-2.5 py-1.5 text-left font-medium text-ink-3">x</th>
            {cols.map((c) => (
              <th key={c.key} scope="col" className="px-2.5 py-1.5 text-right font-medium text-ink-3">
                {c.name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.rows.slice(0, 200).map((r, i) => (
            <tr key={i} className="border-t border-line-faint">
              <th scope="row" className="px-2.5 py-1 text-left font-normal text-ink-2">
                {typeof r.x === "number" ? Number(r.x.toPrecision(6)) : r.x}
              </th>
              {cols.map((c) => (
                <td key={c.key} className="px-2.5 py-1 text-right">
                  {typeof r[c.key] === "number" ? num(r[c.key] as number) : ""}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {data.rows.length > 200 ? <p className="px-2.5 py-1.5 text-xs text-ink-3">{t("first200", { count: String(data.rows.length) })}</p> : null}
    </div>
  );
}

function GraphView({ editor, id, raw }: { editor: Ed; id: string; raw: string }) {
  const t = useTranslations("editor.graph");
  const cfg = useMemo(() => parseGraph(raw), [raw]);
  const snap = usePageCalc(editor);
  const editable = editor.isEditable;
  const data = useMemo(() => buildGraph(cfg, snap.blocks, snap.solved, snap.tables), [cfg, snap]);
  const [table, setTable] = useState(false);
  const names = snap.blocks.filter((b) => b.cfg.name).map((b) => b.cfg.name);
  const cols = useColumns(cfg.mode === "data" ? cfg.source.table : "");
  // Numbers as the app writes them; in the columns' own format (₹, %) when every plotted column has the same one.
  const loc = useUserLocale();
  const src = cfg.source;
  const formats = cfg.mode === "data" && src.op !== "count" && !src.expr.trim() ? src.ys.map((y) => JSON.stringify(cols.filter((c) => c.name === y).map(numberFormatOf)[0] ?? null)) : [];
  const format = formats.length && formats.every((f) => f === formats[0]) ? JSON.parse(formats[0]) : null;
  const num = (v: number) => (format ? formatNumber(v, format) : plainNumber(v, loc, browserToday().locale, { maximumFractionDigits: 6 }));
  // While editing, a formula's own error sits under its field (ExprInput), with its fix.
  const errors = [editable && data.error?.startsWith(CALC) ? null : data.error, ...(editable && cfg.mode === "function" ? [] : data.series.map((s) => (s.error ? `${s.name}: ${s.error}` : null)))].filter((e): e is string => Boolean(e) && !e!.includes("Loading"));
  const loading = data.series.some((s) => s.error?.includes("Loading")) || data.error?.includes("Loading");
  const drawn = data.rows.length > 0 && data.series.some((s) => !s.error);
  const summary = t("summary", {
    type: t(`type.${cfg.type}`),
    titled: cfg.title ? "yes" : "no",
    title: cfg.title,
    names: data.series.filter((s) => !s.error).map((s) => s.name).join(", ") || t("noSeries"),
    points: String(data.rows.length),
    ranged: data.rows.length ? "yes" : "no",
    from: data.rows.length ? toText(data.rows[0].x as never) : "",
    to: data.rows.length ? toText(data.rows[data.rows.length - 1].x as never) : "",
  });
  const set = (next: GraphConfig) => save(editor, id, next);

  return (
    <figure contentEditable={false} aria-label={summary} className="my-1.5 flex w-full min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        {editable ? (
          <input aria-label={t("title")} defaultValue={cfg.title} maxLength={120} placeholder={t("title")} onBlur={(e) => e.target.value !== cfg.title && set({ ...cfg, title: e.target.value })} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} className="h-8 min-w-0 flex-1 bg-transparent text-md font-semibold text-ink outline-none placeholder:font-normal placeholder:text-ink-4" />
        ) : (
          <figcaption className="min-w-0 flex-1 truncate text-md font-semibold text-ink">{cfg.title}</figcaption>
        )}
        {editable ? (
          <>
            <div role="radiogroup" aria-label={t("plot")} className="flex gap-0.5 rounded-full bg-active p-0.5">
              {([["data", t("data")], ["function", t("function")]] as const).map(([v, label]) => (
                <button key={v} type="button" role="radio" aria-checked={cfg.mode === v} onClick={() => set({ ...cfg, mode: v })} className={cx("h-7 rounded-full px-2.5 text-sm font-medium transition-colors", cfg.mode === v ? "bg-surface-raised text-ink shadow-sm" : "text-ink-3 hover:text-ink")}>
                  {label}
                </button>
              ))}
            </div>
            <div role="radiogroup" aria-label={t("chartType")} className="flex gap-0.5 rounded-full bg-active p-0.5">
              {TYPES.map((v) => (
                <button key={v} type="button" role="radio" aria-checked={cfg.type === v} onClick={() => set({ ...cfg, type: v })} className={cx("h-7 rounded-full px-2.5 text-sm font-medium transition-colors", cfg.type === v ? "bg-surface-raised text-ink shadow-sm" : "text-ink-3 hover:text-ink")}>
                  {t(`type.${v}`)}
                </button>
              ))}
            </div>
          </>
        ) : null}
        <Button size="sm" variant="ghost" aria-pressed={table} onClick={() => setTable((on) => !on)}>
          {t("dataTable")}
        </Button>
      </div>
      {editable ? cfg.mode === "data" ? <DataControls cfg={cfg} cols={cols} calcError={data.error?.startsWith(CALC) ? data.error.slice(CALC.length) : undefined} set={set} /> : <FunctionControls cfg={cfg} names={names} series={data.series} set={set} /> : null}
      {drawn ? <GraphChart data={data} cfg={cfg} num={num} /> : loading ? <Skeleton w="100%" style={{ height: 300 }} /> : <p className="py-10 text-center text-sm text-ink-3">{editable ? (cfg.mode === "data" ? t("choose") : t("typeFormula")) : t("nothing")}</p>}
      {table && drawn ? <DataTable data={data} num={num} /> : null}
      {errors.length ? (
        <ul role="alert" className="flex flex-col gap-0.5">
          {errors.map((e, i) => (
            <li key={i} className="text-sm text-danger-ink">
              {e}
            </li>
          ))}
        </ul>
      ) : null}
    </figure>
  );
}

export const graphBlock = createReactBlockSpec(
  { type: "graph", propSchema: { config: { default: "{}" } }, content: "none" },
  {
    render: ({ block, editor }) => <GraphView editor={editor as unknown as Ed} id={block.id} raw={block.props.config} />,
    toExternalHTML: ({ block }) => {
      const c = parseGraph(block.props.config);
      return <p data-pbs-graph>{`Graph${c.title ? `: ${c.title}` : ""} (${c.series.map((s) => s.name || s.y).join(", ")})`}</p>;
    },
  },
);
