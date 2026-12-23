"use client";

/*
 * 7.2 chart view (TB-3, PBS-7.2.3, workspace-plan 3B): vertical bar, horizontal bar, line, donut and number
 * views rendered through the shared SVG chart primitives (src/components/charts/*) using `applyView` group
 * calculations computed on the server (src/server/views.ts + src/lib/views/charts.ts).
 */
import { useTranslations } from "next-intl";
import { groupLabel } from "./labels";
import { useUserLocale } from "@/i18n/user-locale";
import { Popover as RP } from "radix-ui";
import { useMemo } from "react";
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
import { extractChartGroups, resolveChartConfig, splitProp, type ChartConfig } from "@/lib/views/charts";
import { kindOf, type Bucket, type ViewSpec } from "@/lib/views/spec";
import type { ViewProps } from "../DatabaseView";
import { checkClass, popClass, selectClass } from "../toolbar/styles";
import { ViewBar } from "./cards";
import { useSettled } from "./use-settled";

const HEIGHT_PX: Record<ChartConfig["height"], number> = { s: 140, m: 220, l: 300, xl: 400 };
const Y_FNS: CalcFn[] = ["count_all", "sum", "average", "median", "min", "max", "count_values", "count_unique", "checked"];
const DATE_BUCKETS = ["day", "week", "month", "quarter", "year"] as const;

export function ChartView({ spec, setSpec, state, specReadOnly }: ViewProps) {
  const t = useTranslations("databaseViews");
  const loc = useUserLocale();
  // L2: an unsaved chart shows its defaults; only a change in the settings saves the spec.
  const chart = useMemo(() => resolveChartConfig(spec, state.props), [spec, state.props]);

  const sig = JSON.stringify([chart.x, chart.y, splitProp(chart, state.props)?.id]);
  const { shown, applying } = useSettled(sig, state.data, { spec, chart, data: state.data });
  const drawn = applying ? { ...chart, x: shown.chart.x, y: shown.chart.y, split: shown.chart.split } : chart;
  const drawnX = drawn.x?.propId ? state.props.find((p) => p.id === drawn.x!.propId) : undefined;
  const xProp = chart.x?.propId ? state.props.find((p) => p.id === chart.x!.propId) : undefined;
  const yProp = chart.y.propId ? state.props.find((p) => p.id === chart.y.propId) : undefined;
  const numFmt = yProp ? numberFormatOf(yProp) : undefined;
  const format = useMemo(
    () => (n: number | null) => (n === null ? "–" : numFmt && chart.y.fn !== "count_all" && chart.y.fn !== "count_values" && chart.y.fn !== "count_unique" ? formatNumber(n, numFmt) : fmt(n, loc)),
    [numFmt, chart.y.fn, loc],
  );

  // Headings in the language files' words; the groups' own labels stay English (src/lib/views/apply.ts).
  const second = splitProp(drawn, state.props);
  const { groups, series, total, sum } = useMemo(() => {
    const res = extractChartGroups(shown.data, shown.spec, state.props);
    const raw = new Map(shown.data.groups.map((g) => [g.key, g]));
    const subs = shown.data.groups.flatMap((g) => g.sub ?? []);
    const name = (key: string) => {
      const s = subs.find((x) => x.key === key);
      return s?.label ? groupLabel(t, s, second, second && kindOf(second) === "date" ? "month" : undefined) : t("group.noValue");
    };
    return {
      ...res,
      groups: res.groups.map((g) => ({ ...g, label: raw.get(g.key)?.label ? groupLabel(t, raw.get(g.key)!, drawnX, drawn.x?.bucket) : t("group.noValue") })),
      series: res.series.map((s) => ({ ...s, label: name(s.key) })),
    };
  }, [shown.data, shown.spec, state.props]); // eslint-disable-line react-hooks/exhaustive-deps
  const setChart = (patch: Partial<ChartConfig>) => setSpec({ chart: { ...chart, ...patch } });
  const numericProps = state.props.filter((p) => kindOf(p) === "number");
  const needProp = chart.y.fn !== "count_all";

  const caption = chart.y.fn === "count_all" ? t("chart.countRows") : t("chart.calcOf", { calc: t(`calc.${chart.y.fn}`), name: yProp?.name ?? "…" });

  return (
    <div className="flex flex-col gap-3">
      <ViewBar>
        <span className="mr-auto min-w-0 truncate text-sm font-medium text-ink-2">
          {xProp && chart.kind !== "number" ? t("chart.by", { caption, name: xProp.name }) : caption}
        </span>
        <ChartSettings chart={chart} setChart={setChart} props={state.props} numericProps={numericProps} xProp={xProp} needProp={needProp} disabled={specReadOnly} />
      </ViewBar>

      <div aria-busy={applying} className={applying ? "opacity-50 transition-opacity" : "transition-opacity"}>
      {chart.kind === "number" ? (
        <div className="py-4">
          <BigNumber key={`${chart.y.fn}:${chart.y.propId ?? ""}`} value={total} format={format}>
            {caption}
          </BigNumber>
        </div>
      ) : !groups.length ? (
        <p className="py-4 text-sm text-ink-3">{t("chart.noData")}</p>
      ) : (
        <div className="py-2">
          {chart.kind === "bar" ? (
            <Columns groups={groups} series={series} height={HEIGHT_PX[chart.height]} labels={chart.labels} grid={chart.grid} format={format} />
          ) : chart.kind === "hbar" ? (
            <Bars groups={groups} series={series} total={sum} format={format} />
          ) : chart.kind === "line" ? (
            <Line groups={groups} series={series} format={format} labels={chart.labels} grid={chart.grid} />
          ) : (
            <Donut groups={groups} total={sum} format={format} pie={chart.kind === "pie"} labels={chart.labels} />
          )}
        </div>
      )}
      </div>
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
  const t = useTranslations("databaseViews");
  const isDate = xProp && kindOf(xProp) === "date";
  return (
    <RP.Root>
      <RP.Trigger asChild>
        <IconButton label={t("chart.options")} icon={<IconSliders size={15} />} size="sm" disabled={disabled} />
      </RP.Trigger>
      <RP.Portal>
        <RP.Content align="end" sideOffset={4} collisionPadding={12} className={popClass} aria-label={t("chart.options")}>
          <div className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-2 text-sm text-ink-2">
            <label htmlFor="ch-kind">{t("chart.type")}</label>
            <select id="ch-kind" value={chart.kind} onChange={(e) => setChart({ kind: e.target.value as ChartConfig["kind"] })} className={selectClass}>
              <option value="bar">{t("chart.bar")}</option>
              <option value="hbar">{t("chart.hbar")}</option>
              <option value="line">{t("chart.line")}</option>
              <option value="pie">{t("chart.pie")}</option>
              <option value="donut">{t("chart.donut")}</option>
              <option value="number">{t("chart.number")}</option>
            </select>
            {chart.kind !== "number" ? (
              <>
                <label htmlFor="ch-x">{t("chart.xAxis")}</label>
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
                    <label htmlFor="ch-bucket">{t("chart.groupDate")}</label>
                    <select
                      id="ch-bucket"
                      value={typeof chart.x?.bucket === "string" ? chart.x.bucket : "month"}
                      onChange={(e) => chart.x && setChart({ x: { ...chart.x, bucket: e.target.value as Exclude<Bucket, { size: number }> } })}
                      className={selectClass}
                    >
                      {DATE_BUCKETS.map((k) => (
                        <option key={k} value={k}>
                          {t(`bucket.${k}`)}
                        </option>
                      ))}
                    </select>
                  </>
                ) : null}
              </>
            ) : null}
            {["bar", "hbar", "line"].includes(chart.kind) ? (
              <>
                <label htmlFor="ch-split">{t("chart.splitBy")}</label>
                <select id="ch-split" value={splitProp(chart, props)?.id ?? ""} onChange={(e) => setChart({ split: e.target.value || undefined })} className={selectClass}>
                  <option value="">{t("chart.noSplit")}</option>
                  {props
                    .filter((p) => p.id !== chart.x?.propId)
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                </select>
              </>
            ) : null}
            <label htmlFor="ch-fn">{t("chart.yAxis")}</label>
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
                  {t(`calc.${fn}`)}
                </option>
              ))}
            </select>
            {needProp ? (
              <>
                <label htmlFor="ch-yprop">{t("chart.valueColumn")}</label>
                <select id="ch-yprop" value={chart.y.propId ?? ""} onChange={(e) => setChart({ y: { ...chart.y, propId: e.target.value || undefined } })} className={selectClass}>
                  {(["sum", "average", "median", "min", "max"].includes(chart.y.fn) ? numericProps : props).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </>
            ) : null}
            <label htmlFor="ch-height">{t("chart.height")}</label>
            <select id="ch-height" value={chart.height} onChange={(e) => setChart({ height: e.target.value as ChartConfig["height"] })} className={selectClass}>
              <option value="s">{t("chart.small")}</option>
              <option value="m">{t("chart.medium")}</option>
              <option value="l">{t("chart.large")}</option>
              <option value="xl">{t("chart.extraLarge")}</option>
            </select>
            <label htmlFor="ch-cum" className="col-span-2 flex items-center gap-2">
              <input id="ch-cum" type="checkbox" checked={chart.cumulative} onChange={(e) => setChart({ cumulative: e.target.checked })} className={checkClass} />
              {t("chart.cumulative")}
            </label>
            <label htmlFor="ch-omit" className="col-span-2 flex items-center gap-2">
              <input id="ch-omit" type="checkbox" checked={chart.omitZero} onChange={(e) => setChart({ omitZero: e.target.checked })} className={checkClass} />
              {t("chart.omitZero")}
            </label>
            <label htmlFor="ch-labels" className="col-span-2 flex items-center gap-2">
              <input id="ch-labels" type="checkbox" checked={chart.labels} onChange={(e) => setChart({ labels: e.target.checked })} className={checkClass} />
              {t("chart.labels")}
            </label>
            <label htmlFor="ch-grid" className="col-span-2 flex items-center gap-2">
              <input id="ch-grid" type="checkbox" checked={chart.grid} onChange={(e) => setChart({ grid: e.target.checked })} className={checkClass} />
              {t("chart.gridLines")}
            </label>
          </div>
        </RP.Content>
      </RP.Portal>
    </RP.Root>
  );
}
