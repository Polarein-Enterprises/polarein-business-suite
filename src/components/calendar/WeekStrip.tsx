"use client";
import { useTranslations } from "next-intl";
import { formatDate } from "@/lib/format";
import { gb, useCalendarLocale } from "./formats";
import { addDays } from "@/lib/calendar/agenda";
import { cx } from "@/components/ui/cx";


/** Seven day chips (Mon–Sun) with a dot on days that have items; the chosen day is filled, today is ringed (design §3.11). */
export function WeekStrip({ monday, selected, today, busy, onPick }: { monday: string; selected: string; today: string; busy: Set<string>; onPick: (ymd: string) => void }) {
  const t = useTranslations("calendar.weekStrip");
  const loc = useCalendarLocale();
  const initial = (ymd: string) => formatDate(new Date(`${ymd}T00:00:00Z`), loc, gb(), { weekday: "narrow" });
  const longDay = (ymd: string) => formatDate(new Date(`${ymd}T00:00:00Z`), loc, gb(), { weekday: "long", day: "numeric", month: "long" });
  return (
    <div role="group" aria-label={t("label")} className="grid grid-cols-7 border-b border-line px-2 py-1">
      {Array.from({ length: 7 }, (_, i) => addDays(monday, i)).map((d) => (
        <button
          key={d}
          type="button"
          onClick={() => onPick(d)}
          aria-pressed={d === selected}
          aria-label={t("day", { day: longDay(d), today: d === today ? "yes" : "no", items: busy.has(d) ? "yes" : "no" })}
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
