"use client";

import { animate } from "motion/react";
import { useLayoutEffect, useRef } from "react";
import { useMotionTokens } from "@/lib/motion";

/**
 * A figure that counts to its new value when it changes (the ticker spring; tabular digits so nothing jitters).
 * The first render shows the value as is; reduced motion or ui.motion "off" jump straight to it. Integers count
 * through integers. `format` turns a number into its text (currency, duration, …).
 */
export function NumberTicker({ value, format, className }: { value: number; format: (n: number) => string; className?: string }) {
  const el = useRef<HTMLSpanElement>(null);
  const shown = useRef(value);
  const fmt = useRef(format);
  const { reduced, move } = useMotionTokens();
  useLayoutEffect(() => {
    fmt.current = format;
  });
  useLayoutEffect(() => {
    const from = shown.current;
    const write = (n: number) => {
      shown.current = n;
      if (el.current) el.current.textContent = fmt.current(n);
    };
    if (reduced || from === value) return write(value);
    const whole = Number.isInteger(from) && Number.isInteger(value);
    const run = animate(from, value, { ...move.ticker, onUpdate: (n) => write(whole ? Math.round(n) : n), onComplete: () => write(value) });
    return () => run.stop();
  }, [value, reduced]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <span ref={el} className={className ? `num ${className}` : "num"}>
      {format(value)}
    </span>
  );
}
