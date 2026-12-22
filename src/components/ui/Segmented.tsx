"use client";

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { cx } from "./cx";

export type SegmentedOption<T extends string> = {
  value: T;
  label: string;
  title?: string;
  disabled?: boolean;
  /** A CSS colour, drawn as an 8 px dot before the label. */
  dot?: string;
};

type Pill = { l: number; r: number; dir: "l" | "r"; anim: boolean };

/**
 * A small either/or switch (radio group). One look for every place that needs it. The selected option sits on one
 * pill that glides: its leading edge goes to the new option first, then the trailing edge follows ("Segmented pill"
 * in globals.css). `fill`: the options share the container's width equally.
 */
export function Segmented<T extends string>({ value, onChange, options, label, size = "md", fill, className }: { value: T; onChange: (v: T) => void; options: SegmentedOption<T>[]; label: string; size?: "sm" | "md"; fill?: boolean; className?: string }) {
  const root = useRef<HTMLSpanElement>(null);
  const [pill, setPill] = useState<Pill | null>(null);
  const prev = useRef<T | null>(null);

  // Where the checked option sits. `anim` only when the value changed (never on first paint or a resize).
  const measure = (changed: boolean) => {
    const el = root.current;
    const btn = el?.querySelector<HTMLElement>('[aria-checked="true"]');
    if (!el || !btn) return setPill(null);
    const l = btn.offsetLeft;
    const r = el.clientWidth - l - btn.offsetWidth;
    setPill((p) => (p && p.l === l && p.r === r ? p : { l, r, dir: p && l < p.l ? "l" : "r", anim: changed && !!p }));
  };
  const measureRef = useRef(measure);
  measureRef.current = measure;

  useLayoutEffect(() => {
    measure(prev.current !== null && prev.current !== value);
    prev.current = value;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, options.length, size, fill]);

  useEffect(() => {
    const el = root.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => measureRef.current(false));
    ro.observe(el);
    for (const c of Array.from(el.children)) ro.observe(c);
    return () => ro.disconnect();
  }, [options.length]);

  const onKeyDown = (e: KeyboardEvent<HTMLSpanElement>) => {
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    const on = options.filter((o) => !o.disabled);
    if (!on.length) return;
    e.preventDefault();
    const i = on.findIndex((o) => o.value === value);
    const next = on[(i + step + on.length) % on.length];
    if (next.value !== value) onChange(next.value);
    root.current?.querySelectorAll<HTMLElement>('[role="radio"]')[options.indexOf(next)]?.focus();
  };

  const none = !options.some((o) => o.value === value);
  return (
    <span
      ref={root}
      role="radiogroup"
      aria-label={label}
      onKeyDown={onKeyDown}
      className={cx("relative rounded-sm bg-surface-sunken p-0.5", fill ? "grid w-full gap-1" : "inline-flex", className)}
      style={fill ? { gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` } : undefined}
    >
      {pill ? (
        <span
          aria-hidden
          data-anim={pill.anim || undefined}
          className="pbs-seg-pill pointer-events-none absolute top-0.5 bottom-0.5 rounded-xs bg-surface-raised shadow-sm"
          style={{ left: pill.l, right: pill.r, "--seg-l-delay": pill.dir === "r" ? "90ms" : "0ms", "--seg-r-delay": pill.dir === "r" ? "0ms" : "90ms" } as CSSProperties}
        />
      ) : null}
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          tabIndex={none || value === o.value ? 0 : -1}
          title={o.title}
          disabled={o.disabled}
          onClick={() => onChange(o.value)}
          className={cx(
            "relative inline-flex items-center justify-center gap-1.5 rounded-xs font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-(--accent-mark) disabled:cursor-not-allowed disabled:opacity-50",
            size === "sm" ? "h-7 px-2 text-xs" : "h-7 px-3 text-sm",
            value === o.value ? "text-ink" : "text-ink-3 hover:text-ink",
          )}
        >
          {o.dot ? <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: o.dot }} /> : null}
          {fill ? <span className="truncate">{o.label}</span> : o.label}
        </button>
      ))}
    </span>
  );
}
