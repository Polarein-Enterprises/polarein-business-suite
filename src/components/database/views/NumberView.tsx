"use client";

/*
 * 7.2 Number view (TB-3, PBS-7.2.3): displays a single count, sum, average, median, min or max figure
 * from the filtered table rows using `BigNumber` and duration/currency formatting.
 */
import { Popover as RP } from "radix-ui";
import { useEffect, useMemo } from "react";
import { BigNumber } from "@/components/charts/Number";
import { fmt } from "@/components/charts/shared";
import { IconButton } from "@/components/ui/Button";
import { IconSliders } from "@/components/ui/icons";
import { formatDuration, formatNumber } from "@/lib/number-format";
import { numberFormatOf } from "@/lib/props/registry";
import type { CalcFn } from "@/lib/props/types";
import { chartCalcPropId, resolveChartConfig, type ChartConfig } from "@/lib/views/charts";
import { CALC_LABEL, kindOf } from "@/lib/views/spec";
import type { ViewProps } from "../DatabaseView";
import { popClass, selectClass } from "../toolbar/styles";
import { ViewBar } from "./cards";

const FNS: CalcFn[] = ["count_all", "sum", "average", "median", "min", "max", "count_values", "count_unique", "checked"];

export function NumberView({ spec, setSpec, state, specReadOnly }: ViewProps) {
  const chart = useMemo(() => ({ ...resolveChartConfig(spec, state.props), kind: "number" as const, x: undefined }), [spec, state.props]);
  useEffect(() => {
    if ((!spec.chart || spec.chart.kind !== "number") && !specReadOnly) setSpec({ chart });
  }, [spec.chart, specReadOnly]); // eslint-disable-line react-hooks/exhaustive-deps

  const calcId = chartCalcPropId(chart, state.props);
  const yProp = chart.y.propId ? state.props.find((p) => p.id === chart.y.propId) : undefined;
  const rawVal = calcId ? state.data.calcs[calcId] : state.data.total;
  const numVal = typeof rawVal === "number" ? rawVal : state.data.total;
  const numericProps = state.props.filter((p) => kindOf(p) === "number");
  const needProp = chart.y.fn !== "count_all";

  const display = useMemo(() => {
    if (chart.y.fn === "count_all" || chart.y.fn === "count_values" || chart.y.fn === "count_unique") return fmt(numVal);
    if (yProp?.type === "duration") return formatDuration(Math.round(numVal));
    const nf = yProp ? numberFormatOf(yProp) : undefined;
    return nf ? formatNumber(numVal, nf) : fmt(numVal);
  }, [chart.y.fn, numVal, yProp]);

  const caption = chart.y.fn === "count_all" ? `Rows (${state.data.total})` : `${CALC_LABEL[chart.y.fn]} of ${yProp?.name ?? "…"}`;
  const setChart = (patch: Partial<ChartConfig>) => setSpec({ chart: { ...chart, ...patch, kind: "number", x: undefined } });

  return (
    <div className="flex flex-col gap-3">
      <ViewBar>
        <span className="mr-auto text-sm text-ink-3">{caption}</span>
        <RP.Root>
          <RP.Trigger asChild>
            <IconButton label="Number options" icon={<IconSliders size={15} />} size="sm" disabled={specReadOnly} />
          </RP.Trigger>
          <RP.Portal>
            <RP.Content align="end" sideOffset={4} collisionPadding={12} className={popClass} aria-label="Number view options">
              <div className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-2 text-sm text-ink-2">
                <label htmlFor="nv-fn">Calculate</label>
                <select id="nv-fn" value={chart.y.fn} onChange={(e) => setChart({ y: { fn: e.target.value as CalcFn, propId: chart.y.propId ?? numericProps[0]?.id } })} className={selectClass}>
                  {FNS.map((fn) => (
                    <option key={fn} value={fn}>
                      {CALC_LABEL[fn]}
                    </option>
                  ))}
                </select>
                {needProp ? (
                  <>
                    <label htmlFor="nv-prop">Field</label>
                    <select id="nv-prop" value={chart.y.propId ?? numericProps[0]?.id ?? ""} onChange={(e) => setChart({ y: { fn: chart.y.fn, propId: e.target.value } })} className={selectClass}>
                      {numericProps.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </>
                ) : null}
              </div>
            </RP.Content>
          </RP.Portal>
        </RP.Root>
      </ViewBar>
      <div className="border-y border-(--row-line) py-8">
        <BigNumber value={display}>{caption}</BigNumber>
      </div>
    </div>
  );
}
