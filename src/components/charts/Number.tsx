import type { ReactNode } from "react";
import { NumberTicker } from "@/components/ui/NumberTicker";

/**
 * One big figure with a caption under it (the Number component and the chart view's "number"). A number `value`
 * with its `format` counts to new values (NumberTicker); a string shows as is.
 */
export function BigNumber({ value, format, children }: { value: string | number; format?: (n: number) => string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      {typeof value === "number" && format ? (
        <NumberTicker value={value} format={format} className="text-stat font-semibold text-ink" />
      ) : (
        <span className="num text-stat font-semibold text-ink">{value}</span>
      )}
      <span className="text-sm text-ink-3">{children}</span>
    </div>
  );
}
