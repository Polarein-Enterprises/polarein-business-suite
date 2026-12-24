"use client";

/* Per-column calculation cell for a table footer (whole view or one group): pick a function, see its value. */
import { useTranslations } from "next-intl";
import { DropdownMenu as DM } from "radix-ui";
import { cx } from "@/components/ui/cx";
import { NumberTicker } from "@/components/ui/NumberTicker";
import { formatNumber as formatPlain, type UserLocale } from "@/lib/format";
import { formatDuration, formatNumber } from "@/lib/number-format";
import { isDurationValued, numberFormatOf } from "@/lib/props/registry";
import { IconCheck } from "@/components/ui/icons";
import type { CalcFn, Prop } from "@/lib/props/types";
import type { CalcValue } from "@/lib/views/apply";
import { CALC_SHORT, calcGroups, calcKey, calcsFor } from "@/lib/views/spec";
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
    return formatNumber(v, numberFormatOf(prop)); // a number, currency, formula or rollup column in its own format
  }
  return formatPlain(v, loc, "en-IN");
}

export function CalcCell({ prop, fn, value, onChange, readOnly, className }: { prop: Prop; fn: CalcFn | undefined; value: CalcValue | undefined; onChange: (fn: CalcFn | null) => void; readOnly?: boolean; className?: string }) {
  const t = useTranslations("databaseViews");
  const loc = useUserLocale();
  const name = fn ? t(`${CALC_SHORT[fn] ? "calcShort" : "calc"}.${calcKey(fn, prop)}`) : "";
  const title = fn ? `${name} ${formatCalc(t, loc, fn, value ?? null, prop)}` : undefined;
  // In a narrow column the small name gives way (…); the value always shows whole.
  const label = fn ? (
    <>
      <span className="min-w-0 truncate text-xs text-ink-3">{name}</span>
      {typeof value === "number" ? (
        <NumberTicker key={fn} value={value} format={(n) => formatCalc(t, loc, fn, n, prop)} className="shrink-0 font-medium text-ink" />
      ) : (
        <span className="num shrink-0 font-medium text-ink">{formatCalc(t, loc, fn, value ?? null, prop)}</span>
      )}
    </>
  ) : (
    <span className="text-xs opacity-0 group-hover/calc:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100">{t("footer.calculate")}</span>
  );
  if (readOnly) return <div title={title} className={cx("num flex h-8 items-center justify-end gap-1 overflow-hidden px-2 text-sm", className)}>{fn ? label : null}</div>;
  return (
    <DM.Root modal={false}>
      <DM.Trigger title={title} className={cx("num flex h-8 w-full items-center justify-end gap-1 overflow-hidden px-2 text-sm text-ink-3 outline-none transition-colors hover:bg-hover hover:text-ink focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-(--accent-mark) data-[state=open]:bg-hover", className)} aria-label={t("footer.label", { name: prop.name })}>
        {label}
      </DM.Trigger>
      <DM.Portal>
        <DM.Content align="end" sideOffset={2} collisionPadding={12} className={cx(menuClass, "max-h-80 overflow-auto")}>
          <DM.Item className={cx(itemClass, "justify-between")} onSelect={() => onChange(null)}>
            {t("none")}
            {fn ? null : <IconCheck size={14} className="text-accent-text" />}
          </DM.Item>
          {calcGroups(calcsFor(prop)).map((g) => (
            <DM.Group key={g.key}>
              <DM.Label className="px-2.5 pt-2 pb-0.5 text-xs font-medium text-ink-3">{t(`calcGroup.${g.key === "checks" && prop.type === "formula" ? "checks_yn" : g.key}`)}</DM.Label>
              {g.fns.map((c) => (
                <DM.Item key={c} className={cx(itemClass, "justify-between")} onSelect={() => onChange(c)}>
                  {t(`calc.${calcKey(c, prop)}`)}
                  {c === fn ? <IconCheck size={14} className="text-accent-text" /> : null}
                </DM.Item>
              ))}
            </DM.Group>
          ))}
        </DM.Content>
      </DM.Portal>
    </DM.Root>
  );
}
