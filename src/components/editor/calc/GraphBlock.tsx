"use client";

/*
 * Graph block (`/graph`, `/plot`, `/chart`): plots formulas of x, page calculations (lists) or table columns as a
 * line, bar, scatter or area chart. What to plot is configured with formulas on the page's variables; the numbers come
 * from src/lib/calc/graph.ts and Recharts draws them (lazy-loaded, so pages without a graph never download it).
 */
import { createReactBlockSpec } from "@blocknote/react";
import dynamic from "next/dynamic";
import { Popover as RP } from "radix-ui";
import { useContext, useEffect, useId, useMemo, useState } from "react";
import { Button } from "@/components/ui/Button";
import { cx } from "@/components/ui/cx";
import { IconClose, IconPlus, IconSliders } from "@/components/ui/icons";
import { fieldClass } from "@/components/ui/Input";
import { Skeleton } from "@/components/ui/Skeleton";
import type { TableSource } from "@/lib/calc";
import { buildGraph, MAX_POINTS, MAX_SERIES, parseGraph, type GraphConfig, type GraphType } from "@/lib/calc/graph";
import { toText } from "@/lib/formula";
import { listComponentSources } from "@/server/component-actions";
import { fetchTable } from "../components/data";
import { HostPageContext } from "../components/ComponentBlock";
import { ExprInput } from "./ExprInput";
import { Labeled } from "./CalcBlock";
import { usePageCalc } from "./store";

const GraphChart = dynamic(() => import("./GraphChart"), { ssr: false, loading: () => <Skeleton w="100%" style={{ height: 300 }} /> });
type Ed = Parameters<typeof usePageCalc>[0];
const field = cx(fieldClass, "h-8 border-line-input px-2.5 text-base");
const TYPES: [GraphType, string][] = [["line", "Line"], ["bar", "Bar"], ["scatter", "Scatter"], ["area", "Area"]];

function save(editor: Ed, id: string, next: GraphConfig) {
  editor.updateBlock(id, { props: { config: JSON.stringify(next) } } as never);
}

/** Fills the x list and a series from a table: pick the table, the column for the labels and the column for the values. */
function TablePicker({ onPick }: { onPick: (table: string, x: string, y: string) => void }) {
  const host = useContext(HostPageContext);
  const [tables, setTables] = useState<TableSource[] | null>(null);
  const [table, setTable] = useState(""); // table id
  const [props, setProps] = useState<{ name: string; type: string }[]>([]);
  const [x, setX] = useState("");
  const [y, setY] = useState("");
  const tid = useId();
  useEffect(() => {
    void listComponentSources().then((r) => setTables(r.ok ? r.data.tables : []));
  }, []);
  useEffect(() => {
    if (!table) return setProps([]);
    void fetchTable(table).then((r) => {
      if (!r.ok) return setProps([]);
      setProps(r.data.props.map((p) => ({ name: p.name, type: p.type })));
      const first = r.data.props[0]?.name ?? "";
      const num = r.data.props.find((p) => p.type === "number" || p.type === "currency")?.name ?? "";
      setX(first);
      setY(num);
    });
  }, [table]);
  return (
    <div className="flex flex-col gap-2 rounded-sm border border-line p-2.5">
      <p className="text-sm font-medium text-ink-2">Plot a table column</p>
      <select id={tid} aria-label="Table" value={table} onChange={(e) => setTable(e.target.value)} className={field}>
        <option value="">{tables ? "Choose a table…" : "Loading tables…"}</option>
        {tables && host && tables.some((t) => t.parentId === host) ? (
          <>
            <optgroup label="On this page">{tables.filter((t) => t.parentId === host).map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}</optgroup>
            <optgroup label="Elsewhere">{tables.filter((t) => t.parentId !== host).map((t) => <option key={t.id} value={t.id}>{t.title} — {t.where}</option>)}</optgroup>
          </>
        ) : (
          tables?.map((t) => (
            <option key={t.id} value={t.id}>
              {t.title} — {t.where}
            </option>
          ))
        )}
      </select>
      {table ? (
        <div className="grid grid-cols-2 gap-2">
          <label className="flex flex-col gap-1 text-sm text-ink-2">
            Labels (x)
            <select value={x} onChange={(e) => setX(e.target.value)} className={field}>
              {props.map((p) => (
                <option key={p.name}>{p.name}</option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-sm text-ink-2">
            Values (y)
            <select value={y} onChange={(e) => setY(e.target.value)} className={field}>
              {props.map((p) => (
                <option key={p.name}>{p.name}</option>
              ))}
            </select>
          </label>
        </div>
      ) : null}
      <Button size="sm" variant="secondary" disabled={!table || !x || !y} onClick={() => onPick(table, x, y)}>
        Use these columns
      </Button>
    </div>
  );
}

function Settings({ cfg, names, set }: { cfg: GraphConfig; names: string[]; set: (c: GraphConfig) => void }) {
  const setSeries = (i: number, patch: Partial<GraphConfig["series"][number]>) => set({ ...cfg, series: cfg.series.map((s, j) => (j === i ? { ...s, ...patch } : s)) });
  return (
    <div className="flex flex-col gap-3">
      <div role="radiogroup" aria-label="Chart type" className="grid grid-cols-4 gap-0.5 rounded-sm bg-hover p-0.5">
        {TYPES.map(([v, t]) => (
          <button key={v} type="button" role="radio" aria-checked={cfg.type === v} onClick={() => set({ ...cfg, type: v })} className={cx("h-7 rounded-xs px-2 text-sm font-medium transition-colors", cfg.type === v ? "bg-surface-raised text-ink shadow-xs" : "text-ink-3 hover:text-ink")}>
            {t}
          </button>
        ))}
      </div>
      <Labeled label="Title">{(id) => <input id={id} defaultValue={cfg.title} maxLength={120} onBlur={(e) => e.target.value !== cfg.title && set({ ...cfg, title: e.target.value })} className={field} />}</Labeled>
      <Labeled label="x axis label">{(id) => <input id={id} defaultValue={cfg.xLabel} maxLength={80} onBlur={(e) => e.target.value !== cfg.xLabel && set({ ...cfg, xLabel: e.target.value })} className={field} />}</Labeled>
      <Labeled label="y axis label">{(id) => <input id={id} defaultValue={cfg.yLabel} maxLength={80} onBlur={(e) => e.target.value !== cfg.yLabel && set({ ...cfg, yLabel: e.target.value })} className={field} />}</Labeled>

      <p className="mt-1 text-sm font-medium text-ink-2">x values</p>
      <div role="radiogroup" aria-label="x values" className="grid grid-cols-2 gap-0.5 rounded-sm bg-hover p-0.5">
        {([["range", "A range of numbers"], ["list", "A list"]] as const).map(([v, t]) => (
          <button key={v} type="button" role="radio" aria-checked={cfg.x.mode === v} onClick={() => set({ ...cfg, x: { ...cfg.x, mode: v } })} className={cx("h-7 rounded-xs px-2 text-sm font-medium transition-colors", cfg.x.mode === v ? "bg-surface-raised text-ink shadow-xs" : "text-ink-3 hover:text-ink")}>
            {t}
          </button>
        ))}
      </div>
      {cfg.x.mode === "range" ? (
        <div className="grid grid-cols-3 gap-2">
          <label className="flex flex-col gap-1 text-sm text-ink-2">
            From
            <ExprInput value={cfg.x.min} names={names} label="x from" onCommit={(min) => set({ ...cfg, x: { ...cfg.x, min } })} />
          </label>
          <label className="flex flex-col gap-1 text-sm text-ink-2">
            To
            <ExprInput value={cfg.x.max} names={names} label="x to" onCommit={(max) => set({ ...cfg, x: { ...cfg.x, max } })} />
          </label>
          <label className="flex flex-col gap-1 text-sm text-ink-2">
            Points
            <input type="number" min={2} max={MAX_POINTS} value={cfg.x.points} onChange={(e) => e.target.valueAsNumber >= 2 && set({ ...cfg, x: { ...cfg.x, points: Math.min(MAX_POINTS, Math.floor(e.target.valueAsNumber)) } })} className={cx(field, "num")} />
          </label>
        </div>
      ) : (
        <ExprInput value={cfg.x.expr} names={names} label="x list" placeholder="sequence(1, 10), or a list on this page" onCommit={(expr) => set({ ...cfg, x: { ...cfg.x, expr } })} />
      )}

      <p className="mt-1 text-sm font-medium text-ink-2">y series</p>
      {cfg.series.map((s, i) => (
        <div key={i} className="flex items-start gap-1.5">
          <div className="grid min-w-0 flex-1 grid-cols-[96px_minmax(0,1fr)] gap-1.5">
            <input aria-label={`Name of series ${i + 1}`} placeholder="Name" defaultValue={s.name} maxLength={80} onBlur={(e) => e.target.value !== s.name && setSeries(i, { name: e.target.value })} className={field} />
            <ExprInput value={s.y} names={names} extra={[{ label: "x", help: cfg.x.mode === "range" ? "the x value" : "the list of x values", insert: "x" }]} label={`y formula of series ${i + 1}`} placeholder={cfg.x.mode === "range" ? "A * sin(x)" : "map(x, current ^ 2)"} onCommit={(y) => setSeries(i, { y })} />
          </div>
          <button type="button" aria-label={`Remove series ${i + 1}`} disabled={cfg.series.length === 1} onClick={() => set({ ...cfg, series: cfg.series.filter((_, j) => j !== i) })} className="inline-flex size-8 items-center justify-center rounded-sm text-ink-4 hover:bg-hover hover:text-ink-2 disabled:opacity-40">
            <IconClose size={14} />
          </button>
        </div>
      ))}
      <Button size="sm" variant="ghost" className="self-start" disabled={cfg.series.length >= MAX_SERIES} onClick={() => set({ ...cfg, series: [...cfg.series, { name: "", y: "" }] })}>
        <IconPlus size={14} /> Add a series
      </Button>
      <TablePicker
        onPick={(table, x, y) =>
          set({
            ...cfg,
            type: cfg.type === "line" ? "bar" : cfg.type,
            x: { ...cfg.x, mode: "list", expr: `column(${JSON.stringify(table)}, ${JSON.stringify(x)})` },
            series: [{ name: y, y: `column(${JSON.stringify(table)}, ${JSON.stringify(y)})` }],
          })
        }
      />
    </div>
  );
}

function DataTable({ data }: { data: ReturnType<typeof buildGraph> }) {
  const cols = data.series.filter((s) => !s.error);
  return (
    <div className="max-h-60 overflow-auto rounded-sm border border-line">
      <table className="num w-full border-collapse text-sm">
        <caption className="sr-only">Plotted values</caption>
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
      {data.rows.length > 200 ? <p className="px-2.5 py-1.5 text-xs text-ink-3">Showing the first 200 of {data.rows.length} rows.</p> : null}
    </div>
  );
}

function GraphView({ editor, id, raw }: { editor: Ed; id: string; raw: string }) {
  const cfg = useMemo(() => parseGraph(raw), [raw]);
  const snap = usePageCalc(editor);
  const data = useMemo(() => buildGraph(cfg, snap.blocks, snap.solved, snap.tables), [cfg, snap]);
  const [table, setTable] = useState(false);
  const editable = editor.isEditable;
  const names = snap.blocks.filter((b) => b.cfg.name).map((b) => b.cfg.name);
  const errors = [data.error, ...data.series.map((s) => (s.error ? `${s.name}: ${s.error}` : null))].filter((e): e is string => Boolean(e) && !e!.includes("Loading"));
  const loading = data.series.some((s) => s.error?.includes("Loading")) || data.error?.includes("Loading");
  const drawn = data.rows.length > 0 && data.series.some((s) => !s.error);
  const summary = `${TYPES.find((t) => t[0] === cfg.type)?.[1]} chart${cfg.title ? ` “${cfg.title}”` : ""}: ${data.series.filter((s) => !s.error).map((s) => s.name).join(", ") || "no series"}. ${data.rows.length} points${data.rows.length ? `, x from ${toText(data.rows[0].x as never)} to ${toText(data.rows[data.rows.length - 1].x as never)}` : ""}.`;
  const set = (next: GraphConfig) => save(editor, id, next);

  return (
    <figure contentEditable={false} aria-label={summary} className="my-1.5 flex w-full min-w-0 flex-col gap-2 rounded-md border border-line bg-surface px-3 py-3">
      <div className="flex items-center gap-2">
        <figcaption className="min-w-0 flex-1 truncate text-md font-semibold text-ink">{cfg.title || <span className="font-normal text-ink-3">Graph</span>}</figcaption>
        <Button size="sm" variant="ghost" aria-pressed={table} onClick={() => setTable((t) => !t)}>
          Data table
        </Button>
        {editable ? (
          <RP.Root>
            <RP.Trigger asChild>
              <button type="button" aria-label="Graph settings" className="inline-flex size-7 items-center justify-center rounded-sm text-ink-4 transition-colors hover:bg-hover hover:text-ink-2 aria-expanded:bg-hover">
                <IconSliders size={14} />
              </button>
            </RP.Trigger>
            <RP.Portal>
              <RP.Content align="end" sideOffset={6} collisionPadding={12} className="pop-in z-50 max-h-[75dvh] w-[420px] max-w-[calc(100vw-24px)] overflow-y-auto rounded-md bg-overlay p-3 text-sm text-ink shadow-md">
                <Settings cfg={cfg} names={names} set={set} />
              </RP.Content>
            </RP.Portal>
          </RP.Root>
        ) : null}
      </div>
      {drawn ? <GraphChart data={data} cfg={cfg} /> : loading ? <Skeleton w="100%" style={{ height: 300 }} /> : <p className="py-10 text-center text-sm text-ink-3">{editable ? "Open the settings (the sliders) to choose what to plot." : "Nothing to plot yet."}</p>}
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
