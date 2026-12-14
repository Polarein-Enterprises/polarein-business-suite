import type { HTMLAttributes } from "react";
import { cx } from "./cx";

/**
 * A key or shortcut, e.g. <Kbd>⌘K</Kbd>. Text face with tabular figures on a faint key cap. `inverse` sits on the
 * inverted tooltip chip.
 */
export function Kbd({ tone = "default", className, ...rest }: HTMLAttributes<HTMLElement> & { tone?: "default" | "inverse" }) {
  return (
    <kbd
      className={cx(
        "num inline-flex h-5 min-w-5 items-center justify-center rounded-xs px-1 font-sans text-xs font-medium",
        tone === "inverse" ? "bg-tooltip-ink/15 text-tooltip-ink-2" : "border border-line bg-surface text-ink-3 shadow-[0_1px_0_var(--line)]",
        className,
      )}
      {...rest}
    />
  );
}
