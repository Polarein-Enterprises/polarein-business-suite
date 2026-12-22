import { cx } from "@/components/ui/cx";
import { useUserLocale } from "@/i18n/user-locale";
import { formatDate } from "@/lib/format";
import { dayKey } from "./group";

/*
 * One day of the agenda (Google Calendar style): a date column (weekday, big day number, a blue disc for today) with
 * that day's cards beside it. On phones the column becomes an inline heading, "Today · Mon 21 Dec". The h2 is the
 * accessible date; both drawn dates are decoration for it.
 */
export function AgendaDay({ label, at, timeZone, now, children }: { label: string; at: Date; timeZone: string; now: Date; children: React.ReactNode }) {
  const loc = useUserLocale();
  const f = (o: Intl.DateTimeFormatOptions) => formatDate(at, loc, { locale: "en-GB", timeZone }, o);
  const today = dayKey(at, timeZone) === dayKey(now, timeZone);
  const weekday = f({ weekday: "short" });
  const full = `${weekday} ${f({ day: "numeric", month: "short" })}`;
  return (
    <section aria-label={label} className="flex flex-col gap-2 sm:flex-row sm:gap-4">
      <h2 className="sr-only">{label}</h2>
      <div aria-hidden className="hidden w-14 shrink-0 flex-col items-center gap-0.5 pt-2 sm:flex">
        <span className={cx("text-xs font-medium uppercase", today ? "text-accent-text" : "text-ink-3")}>{weekday}</span>
        <span className={cx("num grid size-10 place-items-center rounded-full text-xl font-medium", today ? "bg-accent text-accent-ink" : "text-ink")}>{formatDate(at, { ...loc, dateFormat: undefined }, { locale: "en-GB", timeZone }, { day: "numeric" })}</span>
      </div>
      <p aria-hidden className="px-1 text-sm font-medium text-ink sm:hidden">
        {label === full ? full : `${label} · ${full}`}
      </p>
      <ul className="flex min-w-0 flex-1 flex-col gap-2">{children}</ul>
    </section>
  );
}
