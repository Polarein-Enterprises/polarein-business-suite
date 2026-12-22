"use client";

/*
 * Graph block (`/graph`, `/plot`, `/chart`): plots formulas of x, page calculations (lists) or table columns as a
 * line, bar, scatter or area chart. What to plot is configured with formulas on the page's variables; the numbers come
 * from src/lib/calc/graph.ts and Recharts draws them (lazy-loaded, so pages without a graph never download it).
 */
import { createReactBlockSpec } from "@blocknote/react";
import { useTranslations } from "next-intl";
import dynamic from "next/dynamic";
import { useContext, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/Button";
import { cx } from "@/components/ui/cx";
import { IconClose, IconPlus } from "@/components/ui/icons";
import { fieldClass, selectClass } from "@/components/ui/Input";
import { Skeleton } from "@/components/ui/Skeleton";
import type { TableSource } from "@/lib/calc";
import { buildGraph, MAX_POINTS, MAX_SERIES, OPS, parseGraph, type GraphConfig, type GraphOp, type GraphType } from "@/lib/calc/graph";
import { toText } from "@/lib/formula";
import { listComponentSources } from "@/server/component-actions";
import { fetchTable } from "../components/data";
import { HostPageContext } from "../components/ComponentBlock";
import { ExprInput } from "./ExprInput";
import { usePageCalc } from "./store";

const GraphChart = dynamic(() => import("./GraphChart"), { ssr: false, loading: () => <Skeleton w="100%" style={{ height: 300 }} /> });
type Ed = Parameters<typeof usePageCalc>[0];
const field = selectClass;
const TYPES: GraphType[] = ["line", "bar", "scatter", "area"];

function save(editor: Ed, id: string, next: GraphConfig) {
  editor.updateBlock(id, { props: { config: JSON.stringify(next) } } as never);
}

/** The chosen table's columns, loaded once per table. */
function useColumns(table: string) {
  const [cols, setCols] = useState<{ table: string; list: { name: string; type: string }[] } | null>(null);
  useEffect(() => {
    if (!table) return;
    let live = true;
    void fetchTable(table).then((r) => live && setCols({ table, list: r.ok ? r.data.props.map((p) => ({ name: p.name, type: p.type })) : [] }));
    return () => {
      live = false;
    };
  }, [table]);
  return cols && cols.table === table ? cols.list : [];
}

const pill = (on: boolean) => cx("h-7 shrink-0 rounded-full px-2.5 text-sm transition-colors", on ? "bg-active font-medium text-ink" : "text-ink-3 hover:bg-hover hover:text-ink");

/** Data graph, edited where it sits: table, x column, the y columns (any number), an operation and an optional calculation. */
function DataControls({ cfg, set }: { cfg: GraphConfig; set: (c: GraphConfig) => void }) {
  const t = useTranslations("editor.graph");
  const tOp = useTranslations("labels.graphOp");
  const host = useContext(HostPageContext);
  const [tables, setTables] = useState<TableSource[] | null>(null);
  useEffect(() => void listComponentSources().then((r) => setTables(r.ok ? r.data.tables : [])), []);
  const src = cfg.source;
  const cols = useColumns(src.table);
  const put = (patch: Partial<GraphConfig["source"]>) => set({ ...cfg, source: { ...src, ...patch } });
  const ordered = tables ? [...tables.filter((x) => x.parentId === host), ...tables.filter((x) => x.parentId !== host)] : [];
  const numeric = cols.filter((c) => ["number", "currency", "duration", "rating", "progress", "formula", "rollup"].includes(c.type));
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label={t("table")} value={src.table} onChange={(e) => put({ table: e.target.value, x: "", ys: [], expr: "" })} className={cx(field, "w-auto! max-w-56")}>
          <option value="">{tables ? t("tablePick") : t("loading")}</option>
          {ordered.map((x) => (
            <option key={x.id} value={x.id}>
              {x.title}
            </option>
          ))}
        </select>
        {src.table ? (
          <>
            <select aria-label={t("labels")} value={src.x} onChange={(e) => put({ x: e.target.value })} className={cx(field, "w-auto! max-w-44")}>
              <option value="">{t("rowNumber")}</option>
              {cols.map((c) => (
                <option key={c.name}>{c.name}</option>
              ))}
            </select>
            <select aria-label={t("operation")} value={src.op} onChange={(e) => put({ op: e.target.value as GraphOp })} className={cx(field, "w-auto!")}>
              {OPS.map(([v]) => (
                <option key={v} value={v}>
                  {tOp(v)}
                </option>
              ))}
            </select>
          </>
        ) : null}
      </div>
      {src.table ? (
        <div role="group" aria-label={t("columns")} className="flex flex-wrap items-center gap-1">
          {(numeric.length ? numeric : cols).map((c) => (
            <button key={c.name} type="button" aria-pressed={src.ys.includes(c.name)} onClick={() => put({ ys: src.ys.includes(c.name) ? src.ys.filter((y) => y !== c.name) : [...src.ys, c.name].slice(0, MAX_SERIES) })} className={pill(src.ys.includes(c.name))}>
              {c.name}
            </button>
          ))}
          <input aria-label={t("calculation")} defaultValue={src.expr} key={src.table} placeholder="{Price} * {Qty}" maxLength={500} onBlur={(e) => e.target.value !== src.expr && put({ expr: e.target.value })} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} className={cx(field, "num w-44!")} />
        </div>
      ) : null}
    </div>
  );
}

/** Function graph (older graphs, and the Function option): x range and the equations, inline. */
function FunctionControls({ cfg, names, set }: { cfg: GraphConfig; names: string[]; set: (c: GraphConfig) => void }) {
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
        <div key={i} className="flex items-center gap-1.5">
          <span className="w-6 shrink-0 text-right text-sm text-ink-3">y{cfg.series.length > 1 ? i + 1 : ""} =</span>
          <ExprInput className="min-w-0 flex-1" value={s.y} names={names} extra={[{ label: "x", help: cfg.x.mode === "range" ? t("xValue") : t("xValueList"), insert: "x" }]} label={t("seriesFormula", { number: String(i + 1) })} placeholder={cfg.x.mode === "range" ? "A * sin(x)" : "map(x, current ^ 2)"} onCommit={(y) => setSeries(i, { y })} />
          {cfg.series.length > 1 ? (
            <button type="button" aria-label={t("removeSeries", { number: String(i + 1) })} onClick={() => set({ ...cfg, series: cfg.series.filter((_, j) => j !== i) })} className="inline-flex size-7 items-center justify-center rounded-sm text-ink-4 hover:bg-hover hover:text-ink-2">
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

function DataTable({ data }: { data: ReturnType<typeof buildGraph> }) {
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
                  {typeof r[c.key] === "number" ? Number((r[c.key] as number).toPrecision(8)) : ""}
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
  const data = useMemo(() => buildGraph(cfg, snap.blocks, snap.solved, snap.tables), [cfg, snap]);
  const [table, setTable] = useState(false);
  const editable = editor.isEditable;
  const names = snap.blocks.filter((b) => b.cfg.name).map((b) => b.cfg.name);
  const errors = [data.error, ...data.series.map((s) => (s.error ? `${s.name}: ${s.error}` : null))].filter((e): e is string => Boolean(e) && !e!.includes("Loading"));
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
      {editable ? cfg.mode === "data" ? <DataControls cfg={cfg} set={set} /> : <FunctionControls cfg={cfg} names={names} set={set} /> : null}
      {drawn ? <GraphChart data={data} cfg={cfg} /> : loading ? <Skeleton w="100%" style={{ height: 300 }} /> : <p className="py-10 text-center text-sm text-ink-3">{editable ? (cfg.mode === "data" ? t("choose") : t("typeFormula")) : t("nothing")}</p>}
      {table && drawn ? <DataTable data={data} /> : null}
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
