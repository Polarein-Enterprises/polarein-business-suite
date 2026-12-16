import { cx } from "./cx";

export type SegmentedOption<T extends string> = { value: T; label: string; title?: string; disabled?: boolean };

/** A small either/or switch (radio group). One look for every place that needs it. */
export function Segmented<T extends string>({ value, onChange, options, label, size = "md", className }: { value: T; onChange: (v: T) => void; options: SegmentedOption<T>[]; label: string; size?: "sm" | "md"; className?: string }) {
  return (
    <span role="radiogroup" aria-label={label} className={cx("inline-flex rounded-sm bg-surface-sunken p-0.5", className)}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          title={o.title}
          disabled={o.disabled}
          onClick={() => onChange(o.value)}
          className={cx("rounded-xs font-medium focus-visible:outline-2 focus-visible:outline-(--accent-mark) disabled:cursor-not-allowed disabled:opacity-50", size === "sm" ? "h-7 px-2 text-xs" : "h-7 px-3 text-sm", value === o.value ? "bg-surface-raised text-ink shadow-sm" : "text-ink-3 hover:text-ink")}
        >
          {o.label}
        </button>
      ))}
    </span>
  );
}
