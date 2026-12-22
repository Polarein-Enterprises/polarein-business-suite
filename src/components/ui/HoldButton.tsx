"use client";

import { useEffect, useRef, useState, type ButtonHTMLAttributes, type CSSProperties, type ReactNode } from "react";
import { cx } from "./cx";

/**
 * Hold to confirm: press and hold (pointer, Enter or Space) for `holdMs` while a fill sweeps across; `onConfirm`
 * fires at the end, letting go early cancels. A click from assistive technology (no pointer, no key) confirms at
 * once. Looks like Button variant "danger". CSS: "Hold to confirm" in globals.css.
 */
export function HoldButton({ onConfirm, holdMs = 900, size = "md", icon, className, children, disabled, style, ...rest }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onClick"> & { onConfirm: () => void; holdMs?: number; size?: "sm" | "md" | "lg"; icon?: ReactNode }) {
  const [holding, setHolding] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const confirm = useRef(onConfirm);
  confirm.current = onConfirm;

  const cancel = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setHolding(false);
  };
  const start = () => {
    if (disabled || timer.current) return;
    setHolding(true);
    timer.current = setTimeout(() => {
      cancel();
      confirm.current();
    }, holdMs);
  };
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);

  const isKey = (k: string) => k === "Enter" || k === " ";
  return (
    <button
      type="button"
      {...rest}
      disabled={disabled}
      data-variant="danger"
      data-holding={holding || undefined}
      style={{ "--hold-ms": `${holdMs}ms`, ...style } as CSSProperties}
      className={cx(
        "pbs-hold relative inline-flex shrink-0 select-none items-center justify-center gap-2 overflow-hidden whitespace-nowrap btn rounded-sm border border-transparent bg-danger-fill font-medium text-white touch-none hover:bg-danger-fill-hover disabled:pointer-events-none disabled:opacity-50 [&_svg]:shrink-0",
        size === "sm" ? "h-7 gap-1.5 px-2.5 text-sm" : size === "lg" ? "h-10 px-4 text-base" : "h-8 px-3 text-sm",
        className,
      )}
      onPointerDown={(e) => e.button === 0 && start()}
      onPointerUp={cancel}
      onPointerLeave={cancel}
      onPointerCancel={cancel}
      onBlur={cancel}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if (!isKey(e.key)) return;
        e.preventDefault(); // no click: the hold decides
        if (!e.repeat) start();
      }}
      onKeyUp={(e) => isKey(e.key) && cancel()}
      onClick={(e) => e.detail === 0 && !disabled && confirm.current()}
    >
      <span aria-hidden className="pbs-hold-fill" />
      <span className="relative inline-flex items-center [gap:inherit]">
        {icon}
        {children}
      </span>
    </button>
  );
}
