/*
 * 7.2.14 Dashboards (TB-14): pure widget model + validation for Dashboard pages (`pages.kind = "dashboard"`),
 * combining linked database views, charts and KPI numbers from multiple tables in a responsive grid.
 */
import { z } from "zod";
import { DEFAULTS, parseConfig, type Config } from "./components";

export type DashboardWidget = {
  id: string;
  kind: "view" | "chart" | "kpi";
  span: 1 | 2;
  title?: string;
  viewId?: string | null;
  databaseId?: string | null;
  config?: Config;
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
