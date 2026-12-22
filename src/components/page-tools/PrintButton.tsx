"use client";

/* Opens the browser's print dialog once the print view has rendered (Save as PDF lives there), and offers it again. */
import { useTranslations } from "next-intl";
import { useEffect } from "react";

export function PrintButton({ auto = true }: { auto?: boolean }) {
  const t = useTranslations("page.print");
  useEffect(() => {
    if (!auto) return;
    const timer = setTimeout(() => window.print(), 300);
    return () => clearTimeout(timer);
  }, [auto]);
  return (
    <button type="button" onClick={() => window.print()} className="pbs-print-hide h-8 rounded-sm border border-line-strong bg-surface-raised px-3 text-sm font-medium text-ink shadow-xs transition-colors hover:bg-hover">
      {t("button")}
    </button>
  );
}
