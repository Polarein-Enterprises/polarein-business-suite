"use client";

import { ServiceLogo } from "@/components/ui/ServiceLogo";

/**
 * A Drive block with nothing chosen yet: one full-width row like the editor's own "Add file" and "Add image" rows
 * (surface fill, hairline, radius 8), with the Drive logo. 44 px on phones.
 */
export function EmptyDriveBlock({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" className="btn flex min-h-10 w-full items-center gap-2.5 rounded-sm border border-line bg-surface px-3 text-left text-sm text-ink-2 transition-colors hover:border-line-strong hover:bg-hover hover:text-ink max-[767px]:min-h-11" onClick={onClick}>
      <ServiceLogo id="google_drive" size={16} decorative className="shrink-0" />
      <span className="min-w-0 truncate">{label}</span>
    </button>
  );
}
