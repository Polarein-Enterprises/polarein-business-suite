"use client";
import { useTranslations } from "next-intl";
import { formatDate } from "@/lib/format";
import { gb, useCalendarLocale } from "./formats";
import { useEffect, useMemo, useState } from "react";
import { IconButton } from "@/components/ui/Button";
import { IconChevronLeft, IconChevronRight } from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";
import { wallIn } from "@/lib/calendar/zones";

const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const dow = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay();

/** Side-panel month: its own arrows move only this month; a date jumps the grid; the shown week is tinted. */
export function MiniMonth({ date, view, weekStartsOn, timeZone, onPick, busy, tall }: { busy?: Set<string>; /** Phone month: no own header or arrows (the swipe moves it), 44 px days with a dot. */ tall?: boolean; date: string; view: string; weekStartsOn: 0 | 1; timeZone: string; onPick: (d: string) => void }) {
  const t = useTranslations("calendar.miniMonth");
  const loc = useCalendarLocale();
  const [month, setMonth] = useState(date.slice(0, 7));
  useEffect(() => setMonth(date.slice(0, 7)), [date]);
  const today = wallIn(new Date(), timeZone).date;
  const first = `${month}-01`;
  const gridStart = addDays(first, -((dow(first) - weekStartsOn + 7) % 7));
  const days = useMemo(() => Array.from({ length: 42 }, (_, i) => addDays(gridStart, i)), [gridStart]);
  const weekStart = addDays(date, -((dow(date) - weekStartsOn + 7) % 7));
  const inShown = (d: string) => (view === "day" ? d === date : view === "month" ? d.slice(0, 7) === date.slice(0, 7) : d >= weekStart && d < addDays(weekStart, 7));
  const shift = (n: number) => {
    const d = new Date(`${month}-01T00:00:00Z`);
    d.setUTCMonth(d.getUTCMonth() + n);
    setMonth(d.toISOString().slice(0, 7));
  };
  const heads = Array.from({ length: 7 }, (_, i) => formatDate(new Date(Date.UTC(2023, 0, 1 + ((i + weekStartsOn) % 7))), loc, gb(), { weekday: "narrow" })); // 1 Jan 2023 is a Sunday
  const title = formatDate(new Date(`${first}T00:00:00Z`), loc, gb(), { month: "long", year: "numeric" });
  return (
    <section aria-label={t("label")} className="flex flex-col gap-1">
      {tall ? null : <div className="flex items-center justify-between">
        <h2 className="pl-1 text-sm font-semibold text-ink">{title}</h2>
        <span className="flex">
          <IconButton size="sm" label={t("previous")} icon={<IconChevronLeft size={14} />} onClick={() => shift(-1)} />
          <IconButton size="sm" label={t("next")} icon={<IconChevronRight size={14} />} onClick={() => shift(1)} />
        </span>
      </div>}
      <div className="grid grid-cols-7 text-center text-xs text-ink-3">{heads.map((h, i) => <span key={i} className="py-1">{h}</span>)}</div>
      <div className="grid grid-cols-7">
        {days.map((d) => (
          <button
            key={d}
            type="button"
            onClick={() => onPick(d)}
            aria-label={d}
            aria-current={d === today ? "date" : undefined}
            aria-pressed={tall ? d === date : undefined}
            className={cx(tall ? "flex h-11 flex-col items-center justify-center text-md" : "h-7 text-xs", !tall && inShown(d) && d !== today && "bg-accent-soft", d.slice(0, 7) !== month && "text-ink-4", !tall && (d === today ? "rounded-full bg-accent font-semibold text-accent-ink" : "hover:bg-hover"))}
          >
            {tall ? (
              <>
                <span className={cx("flex size-8 items-center justify-center rounded-full", d === date ? "bg-accent font-semibold text-accent-ink" : d === today && "font-semibold text-accent ring-1 ring-accent")}>{+d.slice(8)}</span>
                <span aria-hidden className={cx("size-1 rounded-full", busy?.has(d) ? "bg-ink-3" : "bg-transparent")} />
              </>
            ) : +d.slice(8)}
          </button>
        ))}
      </div>
    </section>
  );
}
