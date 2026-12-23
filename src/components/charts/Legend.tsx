import { colorOf, type Series } from "./shared";

/** The series of a split chart. */
export function Legend({ series }: { series: Series[] }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-2">
      {series.map((s, i) => (
        <li key={s.key} className="flex min-w-0 items-center gap-1.5">
          <span aria-hidden className="size-2.5 shrink-0 rounded-xs" style={{ background: colorOf(s, i) }} />
          <span className="truncate">{s.label}</span>
        </li>
      ))}
    </ul>
  );
}
