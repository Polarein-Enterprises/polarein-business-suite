/*
 * Pure chart aggregation helpers (workspace-plan 3B): reuses `applyView` group calculations so chart views
 * match table group summaries exactly (e.g. Salary "Net pay trend" matches "By month" sums).
 */
import type { ChartGroup, Series } from "@/components/charts/shared";
import type { Prop } from "@/lib/props/types";
import { addDays, applyView, dateIn, type ViewResult } from "./apply";
import { defaultSpec, kindOf, type ViewSpec } from "./spec";

export type ChartConfig = NonNullable<ViewSpec["chart"]>;

/** Picks a valid chart config for a table, filling missing axes from the table's properties. */
export function resolveChartConfig(spec: ViewSpec, props: Pick<Prop, "id" | "name" | "type" | "config">[]): ChartConfig {
  const raw = spec.chart;
  const defaultX = props.find((p) => p.type === "status") ?? props.find((p) => p.type === "select" || p.type === "date" || p.type === "person") ?? props[0];
  const xProp = raw?.x?.propId ? props.find((p) => p.id === raw.x!.propId) : defaultX;
  const bucket = raw?.x?.bucket ?? (xProp && kindOf(xProp) === "date" ? "month" : undefined);
  return {
    kind: raw?.kind ?? "bar",
    x: xProp ? { propId: xProp.id, ...(bucket ? { bucket } : {}) } : undefined,
    y: raw?.y ?? { fn: "count_all" },
    split: raw?.split,
    compare: raw?.compare,
    cumulative: raw?.cumulative ?? false,
    omitZero: raw?.omitZero ?? false,
    height: raw?.height ?? "m",
    labels: raw?.labels ?? true,
    grid: raw?.grid ?? true,
  };
}

/** Which property id `applyView` writes the chart's Y calculation under. */
export function chartCalcPropId(chart: ChartConfig, props: Pick<Prop, "id" | "type">[]): string | null {
  return chart.y.propId ?? props.find((p) => p.type === "title")?.id ?? props[0]?.id ?? null;
}

/**
 * Rewrites a chart view's `ViewSpec` so `applyView` groups by the chart's X axis and runs the Y calculation
 * per group across all filtered rows.
 */
export function chartApplySpec(spec: ViewSpec, props: Pick<Prop, "id" | "name" | "type" | "config">[]): ViewSpec {
  const chart = resolveChartConfig(spec, props);
  const calcId = chartCalcPropId(chart, props);
  // L4: "Omit zero values" drops zero bars in extractChartGroups; it isn't the group's "hide empty groups".
  const group = chart.x?.propId
    ? {
        propId: chart.x.propId,
        ...(chart.x.bucket ? { bucket: chart.x.bucket } : {}),
        hideEmpty: false,
        order: "asc" as const,
        collapsed: [] as string[],
      }
    : null;
  const by = (propId: string, bucket?: NonNullable<ViewSpec["group"]>["bucket"]) => ({ propId, ...(bucket ? { bucket } : {}), hideEmpty: false, order: "asc" as const, collapsed: [] as string[] });
  const split = splitProp(chart, props);
  // A number compared with the period before is grouped by that period; comparisonOf reads the two groups.
  const compare = chart.kind === "number" ? chart.compare : undefined;
  return {
    ...spec,
    group: compare ? by(compare.propId, compare.period) : group,
    subGroup: split ? by(split.id, kindOf(split) === "date" ? "month" : undefined) : null,
    calcs: calcId ? { ...spec.calcs, [calcId]: chart.y.fn } : spec.calcs,
  };
}

/** The column a bar, horizontal bar or line chart is split by. Pies, donuts and numbers aren't split. */
export function splitProp<P extends Pick<Prop, "id" | "type" | "config">>(chart: ChartConfig, props: P[]): P | undefined {
  if (!["bar", "hbar", "line"].includes(chart.kind) || chart.split === chart.x?.propId) return undefined;
  return props.find((p) => p.id === chart.split);
}

/** TB-3: the Y figure for the period that holds `now` and for the one before it. `data` is the view run with chartApplySpec. */
export function comparisonOf(
  data: Pick<ViewResult, "groups">,
  spec: ViewSpec,
  props: Pick<Prop, "id" | "name" | "type" | "options" | "config">[],
  now: Date,
  timeZone: string,
): { current: number | null; previous: number | null } | null {
  const chart = resolveChartConfig(spec, props);
  const by = props.find((p) => p.id === chart.compare?.propId);
  if (!by || !chart.compare) return null;
  const { period } = chart.compare;
  const today = dateIn(now, timeZone);
  const [y, m] = [Number(today.slice(0, 4)), Number(today.slice(5, 7))];
  const monthsBack = (n: number) => new Date(Date.UTC(y, m - 1 - n, 1)).toISOString().slice(0, 10);
  const before = period === "day" ? addDays(today, -1) : period === "week" ? addDays(today, -7) : period === "month" ? monthsBack(1) : period === "quarter" ? monthsBack(3) : `${y - 1}-01-01`;
  // The group key of a day, from the same code that grouped the rows.
  const keyOf = (day: string) => {
    const at = `${day}T12:00:00Z`;
    const probe = { id: "p", title: "", props: { [by.id]: day }, meta: { createdAt: at, editedAt: at } };
    const spec = { ...defaultSpec(), group: { propId: by.id, bucket: period, hideEmpty: true, order: "asc" as const, collapsed: [] } };
    return applyView([probe], [by], spec, { me: "", timeZone, weekStart: "monday", now }).groups[0].key;
  };
  // Data not grouped by this period yet (the server's answer is still on its way).
  const shape = period === "month" ? /^\d{4}-\d{2}$/ : period === "quarter" ? /^\d{4}-Q[1-4]$/ : period === "year" ? /^\d{4}$/ : /^\d{4}-\d{2}-\d{2}$/;
  if (data.groups.some((g) => g.key !== "" && !shape.test(g.key))) return null;
  const calcId = chartCalcPropId(chart, props);
  // No rows in a period: a count or a sum is nothing; an average, median, lowest or highest has no value.
  const none = ["average", "median", "min", "max"].includes(chart.y.fn) ? null : 0;
  const read = (day: string) => {
    const g = data.groups.find((x) => x.key === keyOf(day));
    const v = g && calcId ? g.calcs[calcId] : undefined;
    return typeof v === "number" && Number.isFinite(v) ? v : none;
  };
  return { current: read(today), previous: read(before) };
}

/**
 * Extracts `ChartGroup[]` from an `applyView` result, applying `omitZero` and `cumulative`. `total` is the Y
 * calculation over all the rows (the number chart; for an average it is the rows' average, not a sum of group
 * averages); `sum` adds up the bars shown, the whole a donut or bar share is a part of.
 */
export function extractChartGroups(
  res: Pick<ViewResult, "groups" | "calcs">,
  spec: ViewSpec,
  props: Pick<Prop, "id" | "name" | "type" | "options" | "config">[],
): { groups: ChartGroup[]; series: Series[]; total: number; sum: number; calcKey: string | null } {
  const chart = resolveChartConfig(spec, props);
  const calcKey = chartCalcPropId(chart, props);
  const xProp = chart.x?.propId ? props.find((p) => p.id === chart.x!.propId) : undefined;
  const second = splitProp(chart, props);
  const read = (g: ViewResult["groups"][number]) => {
    const raw = calcKey ? g.calcs[calcKey] : g.count;
    return typeof raw === "number" && Number.isFinite(raw) ? raw : 0;
  };
  const series: Series[] = [];
  if (second)
    for (const g of res.groups)
      for (const s of g.sub ?? []) if (!series.some((x) => x.key === s.key)) series.push({ key: s.key, label: s.label || "No value", color: second.options.find((o) => o.id === s.key)?.color ?? null });
  const runningParts = series.map(() => 0);
  let running = 0;
  const groups: ChartGroup[] = [];
  for (const g of res.groups) {
    const n = read(g);
    const parts = second
      ? series.map((s, i) => {
          const sub = g.sub?.find((x) => x.key === s.key);
          const v = sub ? read(sub) : 0;
          return chart.cumulative ? (runningParts[i] += v) : v;
        })
      : undefined;
    if (chart.omitZero && n === 0) continue;
    running += n;
    const value = chart.cumulative ? running : n;
    const opt = xProp?.options.find((o) => o.id === g.key);
    groups.push({
      key: g.key,
      label: g.label || "No value",
      color: opt?.color ?? null,
      value,
      ...(parts ? { parts } : {}),
    });
  }
  const sum = groups.reduce((s, g) => s + g.value, 0);
  const totalRaw = calcKey ? res.calcs[calcKey] : undefined;
  const total = typeof totalRaw === "number" && Number.isFinite(totalRaw) ? totalRaw : chart.cumulative ? running : sum;
  // A split series nothing fell into is left out of the legend and the bars.
  const used = series.map((_, i) => groups.some((g) => g.parts?.[i]));
  return { groups: series.length ? groups.map((g) => ({ ...g, parts: g.parts!.filter((_, i) => used[i]) })) : groups, series: series.filter((_, i) => used[i]), total, sum, calcKey };
}
