"use client";
import { useEffect, useState } from "react";

/**
 * Solid rounded track, accent fill. The fill is the track's full width slid in from the left (transform only, so
 * nothing re-lays out): it grows from 0 on mount and moves to new values on Reckon's dial spring (ζ 1, no
 * overshoot, 550 ms); a faint sheen drifts while 1-99%. Reduced motion is handled globally in globals.css.
 */
export function ProgressBar({ percent, label, thin, className = "w-full" }: { percent: number | null; label: string; thin?: boolean; className?: string }) {
  const [shown, setShown] = useState(0);
  const value = percent ?? 0;
  useEffect(() => {
    const raf = requestAnimationFrame(() => setShown(value));
    return () => cancelAnimationFrame(raf);
  }, [value]);
  return (
    <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent ?? undefined} className={`${thin ? "h-1" : "h-1.5"} overflow-hidden rounded-full bg-active ${className}`}>
      <div className="relative h-full overflow-hidden rounded-full bg-accent transition-transform duration-(--duration-spring-dial) ease-(--ease-spring-dial)" style={{ transform: `translateX(${shown - 100}%)` }}>
        {value > 0 && value < 100 ? <span aria-hidden className="pbs-sheen absolute inset-0" /> : null}
      </div>
    </div>
  );
}
