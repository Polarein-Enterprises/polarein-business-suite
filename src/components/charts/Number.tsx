import type { ReactNode } from "react";

/** One big figure with a caption under it (the Number component and the chart view's "number"). */
export function BigNumber({ value, children }: { value: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="num text-stat font-semibold text-ink">{value}</span>
      <span className="text-sm text-ink-3">{children}</span>
    </div>
  );
}
