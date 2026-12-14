import { Tooltip } from "@/components/ui/Tooltip";
import { colorOf, fmt, type ChartGroup } from "./shared";

/** Horizontal bars: label, bar, value per row. */
export function Bars({ groups, total, format = fmt }: { groups: ChartGroup[]; total: number; format?: (n: number | null) => string }) {
  const max = Math.max(...groups.map((g) => g.value), 0) || 1;
  return (
    <ul className="flex flex-col gap-2">
      {groups.map((g, i) => (
        <li key={g.key} className="grid grid-cols-[minmax(0,9rem)_1fr_auto] items-center gap-3 text-sm">
          <span className="truncate text-ink-2">{g.label}</span>
          <span className="h-3 overflow-hidden rounded-xs bg-hover">
            <span className="block h-full rounded-xs" style={{ width: `${Math.max(0.5, (100 * g.value) / max)}%`, background: colorOf(g, i) }} />
          </span>
          <span className="num text-right text-ink" title={total ? `${Math.round((100 * g.value) / total)}%` : undefined}>
            {format(g.value)}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Vertical bars (the chart view's "bar"): one column per group, value on top, label below. `height` in px. */
export function Columns({ groups, height, labels = true, grid = false, format = fmt }: { groups: ChartGroup[]; height: number; labels?: boolean; grid?: boolean; format?: (n: number | null) => string }) {
  const max = Math.max(...groups.map((g) => g.value), 0) || 1;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="relative flex items-end gap-2 border-b border-line" style={{ height }} role="img" aria-label={groups.map((g) => `${g.label}: ${format(g.value)}`).join(", ")}>
        {grid ? [0.25, 0.5, 0.75, 1].map((f) => <span key={f} aria-hidden className="absolute inset-x-0 border-t border-line-faint" style={{ bottom: `${f * 100}%` }} />) : null}
        {groups.map((g, i) => (
          <div key={g.key} className="relative flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1">
            {labels ? <span className="num text-xs text-ink-2">{format(g.value)}</span> : null}
            <Tooltip content={`${g.label}: ${format(g.value)}`} delay={0}>
              <span className="block w-full max-w-12 rounded-t-xs transition-opacity hover:opacity-80" style={{ height: `${Math.max(0.5, (100 * Math.max(0, g.value)) / max)}%`, background: colorOf(g, i) }} />
            </Tooltip>
          </div>
        ))}
      </div>
      <div className="flex gap-2">
        {groups.map((g) => (
          <span key={g.key} className="min-w-0 flex-1 truncate text-center text-xs text-ink-3" title={g.label}>
            {g.label}
          </span>
        ))}
      </div>
    </div>
  );
}
