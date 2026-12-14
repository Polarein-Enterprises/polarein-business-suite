/*
 * 7.2.14 Dashboards (TB-14): pure widget model + validation for Dashboard pages (`pages.kind = "dashboard"`),
 * combining linked database views, charts and KPI numbers from multiple tables in a responsive grid.
 */
import { z } from "zod";
import { DEFAULTS, parseConfig, stringifyConfig, type Config } from "./components";

export type DashboardWidget = {
  id: string;
  kind: "view" | "chart" | "kpi";
  span: 1 | 2;
  title?: string;
  viewId?: string | null;
  databaseId?: string | null;
  config?: Config;
  /** Set on the server for a viewer who can't open the widget's table; never stored. */
  denied?: boolean;
};

export const dashboardWidgetSchema = z.object({
  id: z.string().min(1).max(64),
  kind: z.enum(["view", "chart", "kpi"]),
  span: z.union([z.literal(1), z.literal(2)]).default(1),
  title: z.string().max(120).optional(),
  viewId: z.string().uuid().nullable().optional(),
  databaseId: z.string().uuid().nullable().optional(),
  config: z.unknown().optional(),
});

export const dashboardWidgetsListSchema = z.array(dashboardWidgetSchema).max(40);

export function parseDashboardWidgets(rawProps: Record<string, unknown> | null | undefined): DashboardWidget[] {
  const list = rawProps?.widgets;
  if (!Array.isArray(list)) return [];
  const out: DashboardWidget[] = [];
  for (const item of list.slice(0, 40)) {
    const res = dashboardWidgetSchema.safeParse(item);
    if (!res.success) continue;
    const w = res.data;
    out.push({
      id: w.id,
      kind: w.kind,
      span: w.span,
      ...(w.title ? { title: w.title } : {}),
      ...(w.viewId !== undefined ? { viewId: w.viewId } : {}),
      ...(w.databaseId !== undefined ? { databaseId: w.databaseId } : {}),
      config: w.config ? parseConfig(typeof w.config === "string" ? w.config : JSON.stringify(w.config)) : DEFAULTS,
    });
  }
  return out;
}

/** The stored form of a widget: validated, unknown keys dropped, config reduced to its non-default keys (L6). */
export function compactWidget(raw: unknown): z.infer<typeof dashboardWidgetSchema> {
  const w = dashboardWidgetSchema.parse(raw);
  const config = w.config === undefined ? {} : JSON.parse(stringifyConfig(parseConfig(typeof w.config === "string" ? w.config : JSON.stringify(w.config))));
  const { config: _c, ...rest } = w;
  return Object.keys(config).length ? { ...rest, config } : rest;
}

/** The table a widget reads: the linked view's table, or a chart's or number's tableId. */
export const widgetSource = (w: DashboardWidget) => w.databaseId ?? w.config?.tableId ?? null;

/** M1: a widget whose table the viewer can't open keeps only its id, kind and width, so no title or config leaks. */
export const maskDeniedWidgets = (widgets: DashboardWidget[], canOpen: (tableId: string) => boolean): DashboardWidget[] =>
  widgets.map((w) => {
    // Both ids count: a widget carrying a databaseId and a different config.tableId mustn't slip past on the first.
    const srcs = [w.databaseId, w.config?.tableId].filter((x): x is string => Boolean(x));
    return srcs.some((s) => !canOpen(s)) ? { id: w.id, kind: w.kind, span: w.span, denied: true } : w;
  });
