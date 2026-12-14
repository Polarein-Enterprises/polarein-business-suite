import { colorOf, fmt, type ChartGroup } from "./shared";

export function Donut({ groups, total, format = fmt }: { groups: ChartGroup[]; total: number; format?: (n: number | null) => string }) {
  const R = 52, C = 2 * Math.PI * R;
  let at = 0;
  return (
    <div className="flex flex-wrap items-center gap-6">
      <svg viewBox="0 0 140 140" className="size-36 shrink-0 -rotate-90" role="img" aria-label={groups.map((g) => `${g.label}: ${format(g.value)}`).join(", ")}>
        <circle cx={70} cy={70} r={R} fill="none" stroke="var(--line)" strokeWidth={16} />
        {total
          ? groups.map((g, i) => {
              const len = (g.value / total) * C;
              const el = <circle key={g.key} cx={70} cy={70} r={R} fill="none" stroke={colorOf(g, i)} strokeWidth={16} strokeDasharray={`${Math.max(0, len - 1.5)} ${C}`} strokeDashoffset={-at} />;
              at += len;
              return el;
            })
          : null}
      </svg>
      <ul className="flex min-w-40 flex-1 flex-col gap-1 text-sm">
        {groups.map((g, i) => (
          <li key={g.key} className="flex items-center gap-2">
            <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: colorOf(g, i) }} />
            <span className="flex-1 truncate text-ink-2">{g.label}</span>
            <span className="num text-ink">{format(g.value)}</span>
            <span className="num w-10 text-right text-ink-3">{total ? `${Math.round((100 * g.value) / total)}%` : ""}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
