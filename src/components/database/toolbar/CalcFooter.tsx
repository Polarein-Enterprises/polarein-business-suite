"use client";

/* Per-column calculation cell for a table footer (whole view or one group): pick a function, see its value. */
import { useTranslations } from "next-intl";
import { DropdownMenu as DM } from "radix-ui";
import { cx } from "@/components/ui/cx";
import { NumberTicker } from "@/components/ui/NumberTicker";
import { formatNumber as formatPlain, type UserLocale } from "@/lib/format";
import { formatDuration, formatNumber } from "@/lib/number-format";
import { isDurationValued } from "@/lib/props/registry";
import type { CalcFn, Prop } from "@/lib/props/types";
import type { CalcValue } from "@/lib/views/apply";
import { CALC_SHORT, calcsFor } from "@/lib/views/spec";
import { useUserLocale } from "@/i18n/user-locale";
import { itemClass, menuClass } from "../AddMenu";
import { dayText, type T } from "../views/labels";

const PERCENT: CalcFn[] = ["percent_empty", "percent_not_empty", "percent_checked", "percent_unchecked"];
const NUMERIC: CalcFn[] = ["sum", "average", "median", "min", "max", "range"];

/** A calculation's value as text: percentages, day counts, dates, and numbers in the column's own format. */
export function formatCalc(t: T, loc: UserLocale, fn: CalcFn, v: CalcValue, prop: Prop): string {
  if (v === null) return "–";
  if (typeof v === "string") return /^\d{4}-\d{2}-\d{2}$/.test(v) ? dayText(t, v) : v;
  if (PERCENT.includes(fn)) return `${Math.round(v * 10) / 10}%`;
  if (fn === "date_range") return t("footer.days", { count: v });
  if (NUMERIC.includes(fn)) {
    if (isDurationValued(prop)) return formatDuration(Math.round(v));
    return formatNumber(v, prop.config?.number ?? prop.config?.formula?.format);
  }
  return formatPlain(v, loc, "en-IN");
}

export function CalcCell({ prop, fn, value, onChange, readOnly, className }: { prop: Prop; fn: CalcFn | undefined; value: CalcValue | undefined; onChange: (fn: CalcFn | null) => void; readOnly?: boolean; className?: string }) {
  const t = useTranslations("databaseViews");
  const loc = useUserLocale();
  const label = fn ? (
    <>
      <span className="text-xs text-ink-3">{t(CALC_SHORT[fn] ? `calcShort.${fn}` : `calc.${fn}`)}</span> {typeof value === "number" ? (
        <NumberTicker key={fn} value={value} format={(n) => formatCalc(t, loc, fn, n, prop)} className="font-medium text-ink" />
      ) : (
        <span className="num font-medium text-ink">{formatCalc(t, loc, fn, value ?? null, prop)}</span>
      )}
    </>
  ) : (
    <span className="text-xs opacity-0 group-hover/calc:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100">{t("footer.calculate")}</span>
  );
  if (readOnly) return <div className={cx("num flex h-8 items-center justify-end truncate px-2 text-sm", className)}>{fn ? label : null}</div>;
  return (
    <DM.Root modal={false}>
      <DM.Trigger className={cx("num flex h-8 w-full items-center justify-end gap-1 truncate px-2 text-sm text-ink-3 outline-none transition-colors hover:bg-hover hover:text-ink focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-(--accent-mark) data-[state=open]:bg-hover", className)} aria-label={t("footer.label", { name: prop.name })}>
        {label}
      </DM.Trigger>
      <DM.Portal>
        <DM.Content align="end" sideOffset={2} collisionPadding={12} className={cx(menuClass, "max-h-80 overflow-auto")}>
          <DM.Item className={itemClass} onSelect={() => onChange(null)}>
            {t("none")}
          </DM.Item>
          {calcsFor(prop).map((c) => (
            <DM.Item key={c} className={cx(itemClass, c === fn && "bg-active text-ink")} onSelect={() => onChange(c)}>
              {t(`calc.${c}`)}
            </DM.Item>
          ))}
        </DM.Content>
      </DM.Portal>
    </DM.Root>
  );
}
