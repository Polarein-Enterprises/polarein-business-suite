/*
 * Pure chart aggregation helpers (workspace-plan 3B): reuses `applyView` group calculations so chart views
 * match table group summaries exactly (e.g. Salary "Net pay trend" matches "By month" sums).
 */
import type { ChartGroup } from "@/components/charts/shared";
import type { Prop } from "@/lib/props/types";
import type { ViewResult } from "./apply";
import { kindOf, type ViewSpec } from "./spec";

export type ChartConfig = NonNullable<ViewSpec["chart"]>;

/** Picks a valid chart config for a table, filling missing axes from the table's properties. */
export function resolveChartConfig(spec: ViewSpec, props: Pick<Prop, "id" | "name" | "type" | "config">[]): ChartConfig {
  const raw = spec.chart;
  const defaultX = props.find((p) => p.type === "status" || p.type === "select" || p.type === "date" || p.type === "person") ?? props[0];
  const xProp = raw?.x?.propId ? props.find((p) => p.id === raw.x!.propId) : defaultX;
  const bucket = raw?.x?.bucket ?? (xProp && kindOf(xProp) === "date" ? "month" : undefined);
  return {
    kind: raw?.kind ?? "bar",
    x: xProp ? { propId: xProp.id, ...(bucket ? { bucket } : {}) } : undefined,
    y: raw?.y ?? { fn: "count_all" },
    split: raw?.split,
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
  const group = chart.x?.propId
    ? {
        propId: chart.x.propId,
        ...(chart.x.bucket ? { bucket: chart.x.bucket } : {}),
        hideEmpty: chart.omitZero,
        order: "asc" as const,
        collapsed: [] as string[],
      }
    : null;
  const subGroup = chart.split && chart.split !== chart.x?.propId
    ? { propId: chart.split, hideEmpty: chart.omitZero, order: "asc" as const, collapsed: [] as string[] }
    : null;
  return {
    ...spec,
    group,
    subGroup,
    calcs: calcId ? { ...spec.calcs, [calcId]: chart.y.fn } : spec.calcs,
  };
}

/** Extracts `ChartGroup[]` and total from an `applyView` result, applying `omitZero` and `cumulative`. */
export function extractChartGroups(
  res: Pick<ViewResult, "groups" | "calcs">,
  spec: ViewSpec,
  props: Pick<Prop, "id" | "name" | "type" | "options" | "config">[],
): { groups: ChartGroup[]; total: number; calcKey: string | null } {
  const chart = resolveChartConfig(spec, props);
  const calcKey = chartCalcPropId(chart, props);
  const xProp = chart.x?.propId ? props.find((p) => p.id === chart.x!.propId) : undefined;
  let running = 0;
  const groups: ChartGroup[] = [];
  for (const g of res.groups) {
    const raw = calcKey ? g.calcs[calcKey] : g.count;
    const n = typeof raw === "number" && Number.isFinite(raw) ? raw : 0;
    if (chart.omitZero && n === 0) continue;
    running += n;
    const value = chart.cumulative ? running : n;
    const opt = xProp?.options.find((o) => o.id === g.key);
    groups.push({
      key: g.key,
      label: g.label || "No value",
      color: opt?.color ?? null,
      value,
    });
  }
  const totalRaw = calcKey ? res.calcs[calcKey] : groups.reduce((s, g) => s + g.value, 0);
  const total = chart.cumulative ? running : typeof totalRaw === "number" && Number.isFinite(totalRaw) ? totalRaw : groups.reduce((s, g) => s + g.value, 0);
  return { groups, total, calcKey };
}
