"use client";

/* The drawing of a Graph block, done entirely by Recharts (MIT): axes, grid, legend, tooltip and the zoom brush. Loaded on demand. */
import { Area, AreaChart, Bar, BarChart, Brush, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Scatter, ScatterChart, Tooltip, XAxis, YAxis } from "recharts";
import type { GraphConfig, GraphData } from "@/lib/calc/graph";
import { browserToday } from "@/components/drive/app-text";
import { useUserLocale } from "@/i18n/user-locale";
import { formatNumber } from "@/lib/format";

export const SERIES_COLORS = ["var(--series-1)", "var(--series-2)", "var(--series-3)", "var(--series-4)", "var(--tag-purple)", "var(--tag-orange)", "var(--tag-red)", "var(--tag-amber)"];
const tick = (v: unknown) => (typeof v === "number" ? String(Number(v.toPrecision(4))) : String(v));
const axisText = { fill: "var(--ink-3)", fontSize: 12 };

/** `num`: how a plotted value is written (the columns' own format, or the person's number style). */
export default function GraphChart({ data, cfg, height = 300, num: given }: { data: GraphData; cfg: GraphConfig; height?: number; num?: (v: number) => string }) {
  const loc = useUserLocale();
  const num = given ?? ((v: number) => formatNumber(v, loc, browserToday().locale, { maximumFractionDigits: 6 }));
  const live = data.series.filter((s) => !s.error);
  const numeric = data.xKind === "number";
  const margin = { top: 8, right: 16, bottom: cfg.xLabel ? 16 : 4, left: cfg.yLabel ? 8 : 0 };
  const xAxis = (
    <XAxis
      dataKey="x"
      type={numeric && cfg.type !== "bar" ? "number" : "category"}
      domain={numeric && cfg.type !== "bar" ? ["dataMin", "dataMax"] : undefined}
      tickFormatter={tick}
      tick={axisText}
      stroke="var(--line-strong)"
      label={cfg.xLabel ? { value: cfg.xLabel, position: "insideBottom", offset: -12, fill: "var(--ink-2)", fontSize: 12 } : undefined}
      allowDuplicatedCategory={false}
      minTickGap={24}
    />
  );
  const yAxis = (
    <YAxis
      dataKey={cfg.type === "scatter" ? "y" : undefined}
      type="number"
      tickFormatter={(v) => (typeof v === "number" ? num(v) : String(v))}
      tick={axisText}
      stroke="var(--line-strong)"
      width="auto"
      label={cfg.yLabel ? { value: cfg.yLabel, angle: -90, position: "insideLeft", offset: 4, fill: "var(--ink-2)", fontSize: 12, style: { textAnchor: "middle" } } : undefined}
    />
  );
  const common = (
    <>
      <CartesianGrid stroke="var(--line-faint)" vertical={false} />
      {xAxis}
      {yAxis}
      <Tooltip
        formatter={(v) => (typeof v === "number" ? num(v) : String(v))}
        labelFormatter={(l) => `${cfg.xLabel || "x"}: ${tick(l)}`}
        contentStyle={{ background: "var(--overlay)", border: "1px solid var(--line)", borderRadius: 8, fontSize: 13, boxShadow: "var(--shadow-md)" }}
        itemStyle={{ color: "var(--ink)" }}
        labelStyle={{ color: "var(--ink-2)" }}
        isAnimationActive={false}
      />
      {data.series.length > 1 ? <Legend wrapperStyle={{ fontSize: 13, color: "var(--ink-2)" }} /> : null}
    </>
  );
  const brush = data.rows.length > 30 && cfg.type !== "scatter" ? <Brush dataKey="x" height={20} stroke="var(--line-strong)" fill="var(--surface)" tickFormatter={tick} travellerWidth={8} /> : null;
  const colorOf = (i: number) => SERIES_COLORS[i % SERIES_COLORS.length];
  const dots = data.rows.length <= 40;

  return (
    <div style={{ height }} className="w-full">
      <ResponsiveContainer width="100%" height="100%">
        {cfg.type === "bar" ? (
          <BarChart data={data.rows} margin={margin}>
            {common}
            {live.map((s) => (
              <Bar key={s.key} dataKey={s.key} name={s.name} fill={colorOf(data.series.indexOf(s))} radius={[3, 3, 0, 0]} isAnimationActive={false} />
            ))}
            {brush}
          </BarChart>
        ) : cfg.type === "area" ? (
          <AreaChart data={data.rows} margin={margin}>
            {common}
            {live.map((s) => (
              <Area key={s.key} dataKey={s.key} name={s.name} type="monotone" stroke={colorOf(data.series.indexOf(s))} fill={colorOf(data.series.indexOf(s))} fillOpacity={0.15} strokeWidth={2} dot={dots} isAnimationActive={false} connectNulls={false} />
            ))}
            {brush}
          </AreaChart>
        ) : cfg.type === "scatter" ? (
          <ScatterChart margin={margin}>
            {common}
            {live.map((s) => (
              <Scatter key={s.key} name={s.name} data={data.rows.filter((r) => typeof r[s.key] === "number").map((r) => ({ x: r.x, y: r[s.key] }))} fill={colorOf(data.series.indexOf(s))} isAnimationActive={false} />
            ))}
          </ScatterChart>
        ) : (
          <LineChart data={data.rows} margin={margin}>
            {common}
            {live.map((s) => (
              <Line key={s.key} dataKey={s.key} name={s.name} type="monotone" stroke={colorOf(data.series.indexOf(s))} strokeWidth={2} dot={dots} isAnimationActive={false} connectNulls={false} />
            ))}
            {brush}
          </LineChart>
        )}
      </ResponsiveContainer>
    </div>
  );
}
