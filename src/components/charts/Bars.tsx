import { Tooltip } from "@/components/ui/Tooltip";
import { Legend } from "./Legend";
import { colorOf, fmt, type ChartGroup, type Series } from "./shared";

const partLabel = (g: ChartGroup, s: Series, v: number, format: (n: number | null) => string) => `${g.label}, ${s.label}: ${format(v)}`;

/** Horizontal bars: label, bar, value per row. */
export function Bars({ groups, total, series, format = fmt }: { groups: ChartGroup[]; total: number; series?: Series[]; format?: (n: number | null) => string }) {
  const max = Math.max(...groups.flatMap((g) => g.parts ?? [g.value]), 0) || 1;
  // Split by a second column: one bar per series under each label.
  if (series?.length)
    return (
      <div className="flex flex-col gap-3">
        <Legend series={series} />
        <ul className="flex flex-col gap-3">
          {groups.map((g) => (
            <li key={g.key} className="grid grid-cols-[minmax(0,9rem)_1fr] items-center gap-3 text-sm">
              <span className="truncate text-ink-2">{g.label}</span>
              <span className="flex flex-col gap-0.5">
                {series.map((s, i) => (
                  <span key={s.key} className="grid grid-cols-[1fr_auto] items-center gap-3" title={partLabel(g, s, g.parts![i], format)}>
                    <span className="h-2.5 overflow-hidden rounded-xs bg-hover">
                      <span className="block h-full rounded-xs" style={{ width: g.parts![i] > 0 ? `${Math.max(0.5, (100 * g.parts![i]) / max)}%` : 0, background: colorOf(s, i) }} />
                    </span>
                    <span className="num min-w-10 text-right text-xs text-ink">
                      <span className="sr-only">{s.label}: </span>
                      {format(g.parts![i])}
                    </span>
                  </span>
                ))}
              </span>
            </li>
          ))}
        </ul>
      </div>
    );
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
export function Columns({ groups, height, series, labels = true, grid = false, format = fmt }: { groups: ChartGroup[]; height: number; series?: Series[]; labels?: boolean; grid?: boolean; format?: (n: number | null) => string }) {
  const split = series?.length ? series : null;
  const max = Math.max(...groups.flatMap((g) => g.parts ?? [g.value]), 0) || 1;
  const bar = (value: number, label: string, background: string, key?: string) => (
    <Tooltip key={key} content={label} delay={0}>
      <span className="block w-full max-w-12 rounded-t-xs transition-opacity hover:opacity-80" style={{ height: split && value <= 0 ? 0 : `${Math.max(0.5, (100 * Math.max(0, value)) / max)}%`, background }} />
    </Tooltip>
  );
  return (
    <div className="flex flex-col gap-1.5">
      {split ? <Legend series={split} /> : null}
      <div
        className={split ? "relative flex items-end gap-3 border-b border-line" : "relative flex items-end gap-2 border-b border-line"}
        style={{ height }}
        role="img"
        aria-label={groups.map((g) => (split ? split.map((s, i) => partLabel(g, s, g.parts![i], format)).join(", ") : `${g.label}: ${format(g.value)}`)).join(", ")}
      >
        {grid ? [0.25, 0.5, 0.75, 1].map((f) => <span key={f} aria-hidden className="absolute inset-x-0 border-t border-line-faint" style={{ bottom: `${f * 100}%` }} />) : null}
        {groups.map((g, i) => (
          <div key={g.key} className="relative flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1">
            {labels ? <span className="num max-w-full shrink-0 truncate text-xs text-ink-2">{format(g.value)}</span> : null}
            {split ? <span className="flex min-h-0 w-full flex-1 items-end justify-center gap-px">{split.map((s, j) => bar(g.parts![j], partLabel(g, s, g.parts![j], format), colorOf(s, j), s.key))}</span> : bar(g.value, `${g.label}: ${format(g.value)}`, colorOf(g, i))}
          </div>
        ))}
      </div>
      <div className={split ? "flex gap-3" : "flex gap-2"}>
        {groups.map((g) => (
          <span key={g.key} className="min-w-0 flex-1 truncate text-center text-xs text-ink-3" title={g.label}>
            {g.label}
          </span>
        ))}
      </div>
    </div>
  );
}
