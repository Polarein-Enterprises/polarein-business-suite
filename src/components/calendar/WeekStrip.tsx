"use client";
import { addDays } from "@/lib/calendar/agenda";
import { cx } from "@/components/ui/cx";

const initial = (ymd: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "narrow" }).format(new Date(`${ymd}T00:00:00Z`));
const longDay = (ymd: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" }).format(new Date(`${ymd}T00:00:00Z`));

/** Seven day chips (Mon–Sun) with a dot on days that have items; the chosen day is filled, today is ringed (design §3.11). */
export function WeekStrip({ monday, selected, today, busy, onPick }: { monday: string; selected: string; today: string; busy: Set<string>; onPick: (ymd: string) => void }) {
  return (
    <div role="group" aria-label="Week" className="grid grid-cols-7 border-b border-line px-2 py-1">
      {Array.from({ length: 7 }, (_, i) => addDays(monday, i)).map((d) => (
        <button
          key={d}
          type="button"
          onClick={() => onPick(d)}
          aria-pressed={d === selected}
          aria-label={`${longDay(d)}${d === today ? ", today" : ""}${busy.has(d) ? ", has items" : ""}`}
          className="flex min-h-14 flex-col items-center justify-center gap-0.5 rounded-sm"
        >
          <span className="text-xs font-medium text-ink-3">{initial(d)}</span>
          <span className={cx("flex size-9 items-center justify-center rounded-full text-md", d === selected ? "bg-accent font-semibold text-accent-ink" : d === today ? "font-semibold text-accent" : "text-ink")}>{Number(d.slice(8))}</span>
          <span aria-hidden className={cx("size-1 rounded-full", busy.has(d) ? "bg-ink-3" : "bg-transparent")} />
        </button>
      ))}
    </div>
  );
}
