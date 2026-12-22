"use client";

/*
 * 7.2 Number view (TB-3, PBS-7.2.3): displays a single count, sum, average, median, min or max figure
 * from the filtered table rows using `BigNumber` and duration/currency formatting.
 */
import { useTranslations } from "next-intl";
import { useUserLocale } from "@/i18n/user-locale";
import { Popover as RP } from "radix-ui";
import { useMemo } from "react";
import { BigNumber } from "@/components/charts/Number";
import { fmt } from "@/components/charts/shared";
import { IconButton } from "@/components/ui/Button";
import { IconSliders } from "@/components/ui/icons";
import { formatDuration, formatNumber } from "@/lib/number-format";
import { numberFormatOf } from "@/lib/props/registry";
import type { CalcFn } from "@/lib/props/types";
import { chartCalcPropId, resolveChartConfig, type ChartConfig } from "@/lib/views/charts";
import { calcsFor } from "@/lib/views/spec";
import type { ViewProps } from "../DatabaseView";
import { popClass, selectClass } from "../toolbar/styles";
import { ViewBar } from "./cards";

const FNS: CalcFn[] = ["count_all", "sum", "average", "median", "min", "max", "count_values", "count_unique", "checked"];

export function NumberView({ spec, setSpec, state, specReadOnly }: ViewProps) {
  const t = useTranslations("databaseViews");
  const loc = useUserLocale();
  const chart = useMemo(() => ({ ...resolveChartConfig(spec, state.props), kind: "number" as const, x: undefined }), [spec, state.props]);

  const calcId = chartCalcPropId(chart, state.props);
  const yProp = chart.y.propId ? state.props.find((p) => p.id === chart.y.propId) : undefined;
  const rawVal = chart.y.fn === "count_all" ? state.data.total : calcId ? state.data.calcs[calcId] : undefined;
  // M6: a calculation with no numeric result (no values, or a column it doesn't apply to) shows a dash, never the row count.
  const numVal = typeof rawVal === "number" && Number.isFinite(rawVal) ? rawVal : null;
  /** M7: the columns this calculation applies to (checkbox for Checked, any column for Count values, and so on). */
  const propsFor = (fn: CalcFn) => state.props.filter((p) => calcsFor(p).includes(fn));
  const fieldProps = propsFor(chart.y.fn);
  const needProp = chart.y.fn !== "count_all";

  const format = useMemo(() => {
    if (chart.y.fn === "count_all" || chart.y.fn === "count_values" || chart.y.fn === "count_unique" || chart.y.fn === "checked") return (n: number | null) => fmt(n, loc);
    if (yProp?.type === "duration") return (n: number) => formatDuration(Math.round(n));
    const nf = yProp ? numberFormatOf(yProp) : undefined;
    return nf ? (n: number) => formatNumber(n, nf) : (n: number | null) => fmt(n, loc);
  }, [chart.y.fn, yProp, loc]);

  const caption = chart.y.fn === "count_all" ? t("number.rows", { count: state.data.total }) : t("chart.calcOf", { calc: t(`calc.${chart.y.fn}`), name: yProp?.name ?? "…" });
  const setChart = (patch: Partial<ChartConfig>) => setSpec({ chart: { ...chart, ...patch, kind: "number", x: undefined } });

  return (
    <div className="flex flex-col gap-3">
      <ViewBar>
        <span className="num mr-auto min-w-0 truncate text-sm font-medium text-ink-2">{caption}</span>
        <RP.Root>
          <RP.Trigger asChild>
            <IconButton label={t("number.options")} icon={<IconSliders size={15} />} size="sm" disabled={specReadOnly} />
          </RP.Trigger>
          <RP.Portal>
            <RP.Content align="end" sideOffset={4} collisionPadding={12} className={popClass} aria-label={t("number.viewOptions")}>
              <div className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-2 text-sm text-ink-2">
                <label htmlFor="nv-fn">{t("number.calculate")}</label>
                <select
                  id="nv-fn"
                  value={chart.y.fn}
                  onChange={(e) => {
                    const fn = e.target.value as CalcFn;
                    const ok = propsFor(fn);
                    setChart({ y: { fn, propId: ok.some((p) => p.id === chart.y.propId) ? chart.y.propId : ok[0]?.id } });
                  }}
                  className={selectClass}
                >
                  {FNS.map((fn) => (
                    <option key={fn} value={fn}>
                      {t(`calc.${fn}`)}
                    </option>
                  ))}
                </select>
                {needProp ? (
                  <>
                    <label htmlFor="nv-prop">{t("number.field")}</label>
                    <select id="nv-prop" value={chart.y.propId ?? ""} onChange={(e) => setChart({ y: { fn: chart.y.fn, propId: e.target.value } })} className={selectClass}>
                      {!fieldProps.some((p) => p.id === chart.y.propId) ? <option value="">{t("number.chooseColumn")}</option> : null}
                      {fieldProps.map((p) => (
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
      <div className="py-6">
        <BigNumber key={`${chart.y.fn}:${chart.y.propId ?? ""}`} value={numVal ?? "–"} format={format}>
          {caption}
        </BigNumber>
      </div>
    </div>
  );
}
