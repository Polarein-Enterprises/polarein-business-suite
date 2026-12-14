"use client";

/*
 * 7.2 chart view (TB-3, PBS-7.2.3, workspace-plan 3B): vertical bar, horizontal bar, line, donut and number
 * views rendered through the shared SVG chart primitives (src/components/charts/*) using `applyView` group
 * calculations computed on the server (src/server/views.ts + src/lib/views/charts.ts).
 */
import { Popover as RP } from "radix-ui";
import { useEffect, useMemo } from "react";
import { Bars, Columns } from "@/components/charts/Bars";
import { Donut } from "@/components/charts/Donut";
import { Line } from "@/components/charts/Line";
import { BigNumber } from "@/components/charts/Number";
import { fmt } from "@/components/charts/shared";
import { IconButton } from "@/components/ui/Button";
import { IconSliders } from "@/components/ui/icons";
import { formatNumber } from "@/lib/number-format";
import { numberFormatOf } from "@/lib/props/registry";
import type { CalcFn, Prop } from "@/lib/props/types";
import { extractChartGroups, resolveChartConfig, type ChartConfig } from "@/lib/views/charts";
import { CALC_LABEL, kindOf, type Bucket, type ViewSpec } from "@/lib/views/spec";
import type { ViewProps } from "../DatabaseView";
import { checkClass, popClass, selectClass } from "../toolbar/styles";
import { ViewBar } from "./cards";

const HEIGHT_PX: Record<ChartConfig["height"], number> = { s: 140, m: 220, l: 300, xl: 400 };
const Y_FNS: CalcFn[] = ["count_all", "sum", "average", "median", "min", "max", "count_values", "count_unique", "checked"];
const DATE_BUCKETS: [Exclude<Bucket, { size: number }>, string][] = [
  ["day", "Day"],
  ["week", "Week"],
  ["month", "Month"],
  ["quarter", "Quarter"],
  ["year", "Year"],
];

export function ChartView({ spec, setSpec, state, specReadOnly }: ViewProps) {
  const chart = useMemo(() => resolveChartConfig(spec, state.props), [spec, state.props]);
  useEffect(() => {
    if (!spec.chart && !specReadOnly) setSpec({ chart });
  }, [spec.chart, specReadOnly]); // eslint-disable-line react-hooks/exhaustive-deps

  const xProp = chart.x?.propId ? state.props.find((p) => p.id === chart.x!.propId) : undefined;
  const yProp = chart.y.propId ? state.props.find((p) => p.id === chart.y.propId) : undefined;
  const numFmt = yProp ? numberFormatOf(yProp) : undefined;
  const format = useMemo(
    () => (n: number | null) => (n === null ? "–" : numFmt && chart.y.fn !== "count_all" && chart.y.fn !== "count_values" && chart.y.fn !== "count_unique" ? formatNumber(n, numFmt) : fmt(n)),
    [numFmt, chart.y.fn],
  );

  const { groups, total } = useMemo(() => extractChartGroups(state.data, spec, state.props), [state.data, spec, state.props]);
  const setChart = (patch: Partial<ChartConfig>) => setSpec({ chart: { ...chart, ...patch } });
  const numericProps = state.props.filter((p) => kindOf(p) === "number");
  const needProp = chart.y.fn !== "count_all";

  const caption =
    chart.y.fn === "count_all"
      ? "Count of rows"
      : `${CALC_LABEL[chart.y.fn]} of ${yProp?.name ?? "…"}`;

  return (
    <div className="flex flex-col gap-3">
      <ViewBar>
        <span className="mr-auto text-sm text-ink-3">
          {caption}
          {xProp && chart.kind !== "number" ? ` by ${xProp.name}` : ""}
        </span>
        <ChartSettings chart={chart} setChart={setChart} props={state.props} numericProps={numericProps} xProp={xProp} needProp={needProp} disabled={specReadOnly} />
      </ViewBar>

      {chart.kind === "number" ? (
        <div className="border-y border-line py-6">
          <BigNumber value={format(total)}>{caption}</BigNumber>
        </div>
      ) : !groups.length ? (
        <p className="border-y border-line py-4 text-sm text-ink-3">No data matches the current filters.</p>
      ) : (
        <div className="border-y border-line py-4">
          {chart.kind === "bar" ? (
            <Columns groups={groups} height={HEIGHT_PX[chart.height]} labels={chart.labels} grid={chart.grid} format={format} />
          ) : chart.kind === "hbar" ? (
            <Bars groups={groups} total={total} format={format} />
          ) : chart.kind === "line" ? (
            <Line groups={groups} format={format} labels={chart.labels} grid={chart.grid} />
          ) : (
            <Donut groups={groups} total={total} format={format} pie={chart.kind === "pie"} />
          )}
        </div>
      )}
    </div>
  );
}

function ChartSettings({
  chart,
  setChart,
  props,
  numericProps,
  xProp,
  needProp,
  disabled,
}: {
  chart: ChartConfig;
  setChart: (p: Partial<ChartConfig>) => void;
  props: Prop[];
  numericProps: Prop[];
  xProp: Prop | undefined;
  needProp: boolean;
  disabled: boolean;
}) {
  const isDate = xProp && kindOf(xProp) === "date";
  return (
    <RP.Root>
      <RP.Trigger asChild>
        <IconButton label="Chart options" icon={<IconSliders size={15} />} size="sm" disabled={disabled} />
      </RP.Trigger>
      <RP.Portal>
        <RP.Content align="end" sideOffset={4} collisionPadding={12} className={popClass} aria-label="Chart options">
          <div className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-2 text-sm text-ink-2">
            <label htmlFor="ch-kind">Chart type</label>
            <select id="ch-kind" value={chart.kind} onChange={(e) => setChart({ kind: e.target.value as ChartConfig["kind"] })} className={selectClass}>
              <option value="bar">Vertical bar</option>
              <option value="hbar">Horizontal bar</option>
              <option value="line">Line</option>
              <option value="pie">Pie</option>
              <option value="donut">Donut</option>
              <option value="number">Number</option>
            </select>
            {chart.kind !== "number" ? (
              <>
                <label htmlFor="ch-x">X axis</label>
                <select
                  id="ch-x"
                  value={chart.x?.propId ?? ""}
                  onChange={(e) => {
                    const p = props.find((x) => x.id === e.target.value);
                    setChart({ x: p ? { propId: p.id, ...(kindOf(p) === "date" ? { bucket: "month" } : {}) } : undefined });
                  }}
                  className={selectClass}
                >
                  {props.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
                {isDate ? (
                  <>
                    <label htmlFor="ch-bucket">Group date by</label>
                    <select
                      id="ch-bucket"
                      value={typeof chart.x?.bucket === "string" ? chart.x.bucket : "month"}
                      onChange={(e) => chart.x && setChart({ x: { ...chart.x, bucket: e.target.value as Exclude<Bucket, { size: number }> } })}
                      className={selectClass}
                    >
                      {DATE_BUCKETS.map(([k, l]) => (
                        <option key={k} value={k}>
                          {l}
                        </option>
                      ))}
                    </select>
                  </>
                ) : null}
              </>
            ) : null}
            <label htmlFor="ch-fn">Y axis</label>
            <select
              id="ch-fn"
              value={chart.y.fn}
              onChange={(e) => {
                const fn = e.target.value as CalcFn;
                const propId = fn === "count_all" ? undefined : (chart.y.propId ?? numericProps[0]?.id ?? props[0]?.id);
                setChart({ y: { fn, ...(propId ? { propId } : {}) } });
              }}
              className={selectClass}
            >
              {Y_FNS.map((fn) => (
                <option key={fn} value={fn}>
                  {CALC_LABEL[fn]}
                </option>
              ))}
            </select>
            {needProp ? (
              <>
                <label htmlFor="ch-yprop">Value column</label>
                <select id="ch-yprop" value={chart.y.propId ?? ""} onChange={(e) => setChart({ y: { ...chart.y, propId: e.target.value || undefined } })} className={selectClass}>
                  {(["sum", "average", "median", "min", "max"].includes(chart.y.fn) ? numericProps : props).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </>
            ) : null}
            <label htmlFor="ch-height">Height</label>
            <select id="ch-height" value={chart.height} onChange={(e) => setChart({ height: e.target.value as ChartConfig["height"] })} className={selectClass}>
              <option value="s">Small</option>
              <option value="m">Medium</option>
              <option value="l">Large</option>
              <option value="xl">Extra large</option>
            </select>
            <label htmlFor="ch-cum" className="col-span-2 flex items-center gap-2">
              <input id="ch-cum" type="checkbox" checked={chart.cumulative} onChange={(e) => setChart({ cumulative: e.target.checked })} className={checkClass} />
              Cumulative
            </label>
            <label htmlFor="ch-omit" className="col-span-2 flex items-center gap-2">
              <input id="ch-omit" type="checkbox" checked={chart.omitZero} onChange={(e) => setChart({ omitZero: e.target.checked })} className={checkClass} />
              Omit zero values
            </label>
            <label htmlFor="ch-labels" className="col-span-2 flex items-center gap-2">
              <input id="ch-labels" type="checkbox" checked={chart.labels} onChange={(e) => setChart({ labels: e.target.checked })} className={checkClass} />
              Show data labels
            </label>
            <label htmlFor="ch-grid" className="col-span-2 flex items-center gap-2">
              <input id="ch-grid" type="checkbox" checked={chart.grid} onChange={(e) => setChart({ grid: e.target.checked })} className={checkClass} />
              Show grid lines
            </label>
          </div>
        </RP.Content>
      </RP.Portal>
    </RP.Root>
  );
}
