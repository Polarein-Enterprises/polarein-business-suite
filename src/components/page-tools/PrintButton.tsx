"use client";

/* Opens the browser's print dialog once the print view has rendered (Save as PDF lives there), and offers it again. */
import { useEffect } from "react";

export function PrintButton() {
  useEffect(() => {
    const t = setTimeout(() => window.print(), 300);
    return () => clearTimeout(t);
  }, []);
  return (
    <button type="button" onClick={() => window.print()} className="pbs-print-hide rounded-sm border border-line-strong px-3 py-1 text-sm text-ink-2 hover:text-ink">
      Print or save as PDF
    </button>
  );
}
