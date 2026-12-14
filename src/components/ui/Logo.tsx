import { cx } from "@/components/ui/cx";

/** PBS mark: three stacked hairline pages, drawn in Reckon's monochrome line style. */
export function LogoMark({ size = 28, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden className={className}>
      <rect x="7.5" y="3.5" width="12" height="14" rx="1.5" stroke="var(--line-strong)" strokeWidth="1" />
      <rect x="4.5" y="6.5" width="12" height="14" rx="1.5" stroke="var(--ink)" strokeWidth="1.6" fill="var(--canvas)" />
      <path d="M7.5 11h6M7.5 14h6M7.5 17h3.5" stroke="var(--ink)" strokeWidth="1.2" />
    </svg>
  );
}

export function Logo({ className, showWord = true }: { className?: string; showWord?: boolean }) {
  return (
    <span className={cx("inline-flex items-center gap-2.5", className)}>
      <LogoMark />
      {showWord ? <span className="text-display text-lg leading-none font-semibold text-ink">PBS</span> : null}
    </span>
  );
}
