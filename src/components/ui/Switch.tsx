import { forwardRef, type InputHTMLAttributes } from "react";
import { cx } from "./cx";

/* The one on/off switch (a native checkbox, so forms, labels and keyboard work unchanged). 32 x 20, accent when on. */
export const Switch = forwardRef<HTMLInputElement, Omit<InputHTMLAttributes<HTMLInputElement>, "type">>(function Switch({ className, ...rest }, ref) {
  return (
    <input
      ref={ref}
      type="checkbox"
      role="switch"
      className={cx(
        "pbs-switch relative block h-5 w-8 shrink-0 cursor-pointer appearance-none rounded-full bg-line-strong transition-colors before:absolute before:top-0.5 before:left-0.5 before:size-4 before:rounded-full before:bg-white before:shadow-xs before:transition-transform checked:bg-accent checked:before:translate-x-3 hover:bg-line-input checked:hover:bg-accent-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--accent-mark) disabled:pointer-events-none disabled:opacity-50",
        className,
      )}
      {...rest}
    />
  );
});

/** The same switch as a picture only, for a menu item that already carries the checked state. */
export function SwitchTrack({ on }: { on: boolean }) {
  return (
    <span aria-hidden className={cx("relative h-5 w-8 shrink-0 rounded-full transition-colors", on ? "bg-accent" : "bg-line-strong")}>
      <span className={cx("absolute top-0.5 left-0.5 size-4 rounded-full bg-white shadow-xs transition-transform", on && "translate-x-3")} />
    </span>
  );
}
