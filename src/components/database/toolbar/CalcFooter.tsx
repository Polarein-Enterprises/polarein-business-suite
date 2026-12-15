"use client";

/* Per-column calculation cell for a table footer (whole view or one group): pick a function, see its value. */
import { DropdownMenu as DM } from "radix-ui";
import { cx } from "@/components/ui/cx";
import { NumberTicker } from "@/components/ui/NumberTicker";
import { formatDuration, formatNumber } from "@/lib/number-format";
import { isDurationValued } from "@/lib/props/registry";
import type { CalcFn, Prop } from "@/lib/props/types";
import type { CalcValue } from "@/lib/views/apply";
import { CALC_LABEL, CALC_SHORT, calcsFor } from "@/lib/views/spec";
import { itemClass, menuClass } from "../AddMenu";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const PERCENT: CalcFn[] = ["percent_empty", "percent_not_empty", "percent_checked", "percent_unchecked"];
const NUMERIC: CalcFn[] = ["sum", "average", "median", "min", "max", "range"];

/** A calculation's value as text: percentages, day counts, dates, and numbers in the column's own format. */
export function formatCalc(fn: CalcFn, v: CalcValue, prop: Prop): string {
  if (v === null) return "–";
  if (typeof v === "string") return /^\d{4}-\d{2}-\d{2}$/.test(v) ? `${Number(v.slice(8))} ${MONTHS[Number(v.slice(5, 7)) - 1]} ${v.slice(0, 4)}` : v;
  if (PERCENT.includes(fn)) return `${Math.round(v * 10) / 10}%`;
  if (fn === "date_range") return `${v} ${v === 1 ? "day" : "days"}`;
  if (NUMERIC.includes(fn)) {
    if (isDurationValued(prop)) return formatDuration(Math.round(v));
    return formatNumber(v, prop.config?.number ?? prop.config?.formula?.format);
  }
  return v.toLocaleString("en-IN");
}

export function CalcCell({ prop, fn, value, onChange, readOnly, className }: { prop: Prop; fn: CalcFn | undefined; value: CalcValue | undefined; onChange: (fn: CalcFn | null) => void; readOnly?: boolean; className?: string }) {
  const label = fn ? (
    <>
      <span className="text-xs text-ink-3">{CALC_SHORT[fn] ?? CALC_LABEL[fn]}</span> {typeof value === "number" ? (
        <NumberTicker key={fn} value={value} format={(n) => formatCalc(fn, n, prop)} className="font-medium text-ink" />
      ) : (
        <span className="num font-medium text-ink">{formatCalc(fn, value ?? null, prop)}</span>
      )}
    </>
  ) : (
    <span className="text-xs opacity-0 group-hover/calc:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100">Calculate</span>
  );
  if (readOnly) return <div className={cx("num flex h-8 items-center justify-end truncate px-2 text-sm", className)}>{fn ? label : null}</div>;
  return (
    <DM.Root modal={false}>
      <DM.Trigger className={cx("num flex h-8 w-full items-center justify-end gap-1 truncate px-2 text-sm text-ink-3 outline-none transition-colors hover:bg-hover hover:text-ink focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-(--accent-mark) data-[state=open]:bg-hover", className)} aria-label={`Calculation for ${prop.name}`}>
        {label}
      </DM.Trigger>
      <DM.Portal>
        <DM.Content align="end" sideOffset={2} collisionPadding={12} className={cx(menuClass, "max-h-80 overflow-auto")}>
          <DM.Item className={itemClass} onSelect={() => onChange(null)}>
            None
          </DM.Item>
          {calcsFor(prop).map((c) => (
            <DM.Item key={c} className={cx(itemClass, c === fn && "bg-active text-ink")} onSelect={() => onChange(c)}>
              {CALC_LABEL[c]}
            </DM.Item>
          ))}
        </DM.Content>
      </DM.Portal>
    </DM.Root>
  );
}
