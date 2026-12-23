import { Tooltip } from "@/components/ui/Tooltip";
import { Legend } from "./Legend";
import { colorOf, fmt, type ChartGroup, type Series } from "./shared";

export function Line({ groups, series, format = fmt, labels = true, grid = false }: { groups: ChartGroup[]; series?: Series[]; format?: (n: number | null) => string; labels?: boolean; grid?: boolean }) {
  const W = 640, H = 160, P = 24;
  const split = series?.length ? series : null;
  const max = Math.max(...groups.flatMap((g) => g.parts ?? [g.value]), 0) || 1;
  const x = (i: number) => (groups.length === 1 ? W / 2 : P + (i * (W - 2 * P)) / (groups.length - 1));
  const y = (v: number) => H - P - (v / max) * (H - 2 * P);
  // One line, or one per series of a split chart.
  const lines = split
    ? split.map((s, j) => ({ key: s.key, name: s.label, color: colorOf(s, j), values: groups.map((g) => g.parts![j]) }))
    : [{ key: "", name: "", color: "var(--series-1)", values: groups.map((g) => g.value) }];
  const said = (g: ChartGroup, name: string, v: number) => `${g.label}${name ? `, ${name}` : ""}: ${format(v)}`;
  const chart = (
    <svg viewBox={`0 0 ${W} ${H + 20}`} className="num h-auto w-full" role="img" aria-label={lines.flatMap((l) => groups.map((g, i) => said(g, l.name, l.values[i]))).join(", ")}>
      {grid ? [0.25, 0.5, 0.75, 1].map((f) => <line key={f} x1={P} x2={W - P} y1={y(max * f)} y2={y(max * f)} stroke="var(--line-faint)" />) : null}
      <line x1={P} x2={W - P} y1={H - P} y2={H - P} stroke="var(--line)" />
      {lines.map((l) => (
        <g key={l.key}>
          <polyline points={l.values.map((v, i) => `${x(i)},${y(v)}`).join(" ")} fill="none" stroke={l.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          {groups.map((g, i) => (
            <g key={g.key}>
              <circle cx={x(i)} cy={y(l.values[i])} r={3.5} fill="var(--canvas)" stroke={l.color} strokeWidth={2} />
              <Tooltip content={said(g, l.name, l.values[i])} delay={0}>
                <circle cx={x(i)} cy={y(l.values[i])} r={12} fill="transparent" />
              </Tooltip>
              {labels ? (
                <text x={x(i)} y={y(l.values[i]) - 10} textAnchor="middle" fontSize={12} fill="var(--ink-2)">
                  {format(l.values[i])}
                </text>
              ) : null}
            </g>
          ))}
        </g>
      ))}
      {groups.map((g, i) => (
        <g key={g.key}>
          <text x={x(i)} y={H} textAnchor="middle" fontSize={12} fill="var(--ink-3)">
            {g.label.length > 12 ? `${g.label.slice(0, 11)}…` : g.label}
          </text>
        </g>
      ))}
    </svg>
  );
  return split ? (
    <div className="flex flex-col gap-1.5">
      <Legend series={split} />
      {chart}
    </div>
  ) : (
    chart
  );
}
