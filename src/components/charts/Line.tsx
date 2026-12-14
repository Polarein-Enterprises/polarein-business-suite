import { Tooltip } from "@/components/ui/Tooltip";
import { fmt, type ChartGroup } from "./shared";

export function Line({ groups, format = fmt, labels = true, grid = false }: { groups: ChartGroup[]; format?: (n: number | null) => string; labels?: boolean; grid?: boolean }) {
  const W = 640, H = 160, P = 24;
  const max = Math.max(...groups.map((g) => g.value), 0) || 1;
  const x = (i: number) => (groups.length === 1 ? W / 2 : P + (i * (W - 2 * P)) / (groups.length - 1));
  const y = (v: number) => H - P - (v / max) * (H - 2 * P);
  const pts = groups.map((g, i) => `${x(i)},${y(g.value)}`).join(" ");
  return (
    <svg viewBox={`0 0 ${W} ${H + 20}`} className="num h-auto w-full" role="img" aria-label={groups.map((g) => `${g.label}: ${format(g.value)}`).join(", ")}>
      {grid ? [0.25, 0.5, 0.75, 1].map((f) => <line key={f} x1={P} x2={W - P} y1={y(max * f)} y2={y(max * f)} stroke="var(--line-faint)" />) : null}
      <line x1={P} x2={W - P} y1={H - P} y2={H - P} stroke="var(--line)" />
      <polyline points={pts} fill="none" stroke="var(--series-1)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
      {groups.map((g, i) => (
        <g key={g.key}>
          <circle cx={x(i)} cy={y(g.value)} r={3.5} fill="var(--canvas)" stroke="var(--series-1)" strokeWidth={2} />
          <Tooltip content={`${g.label}: ${format(g.value)}`} delay={0}>
            <circle cx={x(i)} cy={y(g.value)} r={12} fill="transparent" />
          </Tooltip>
          {labels ? (
            <text x={x(i)} y={y(g.value) - 10} textAnchor="middle" fontSize={12} fill="var(--ink-2)">
              {format(g.value)}
            </text>
          ) : null}
          <text x={x(i)} y={H} textAnchor="middle" fontSize={12} fill="var(--ink-3)">
            {g.label.length > 12 ? `${g.label.slice(0, 11)}…` : g.label}
          </text>
        </g>
      ))}
    </svg>
  );
}
