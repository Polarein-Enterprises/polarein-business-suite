"use client";

/* Phones only: a table view as a list of rows (the default) or as the grid. */
import { useTranslations } from "next-intl";
import { cx } from "@/components/ui/cx";

export function PhoneLayout({ list, onGrid }: { list: boolean; onGrid: (grid: boolean) => void }) {
  const t = useTranslations("databaseViews");
  return (
    <div role="radiogroup" aria-label={t("settings.layout")} className="my-1 flex self-end rounded-full bg-active p-0.5">
      {([false, true] as const).map((grid) => (
        <button key={String(grid)} type="button" role="radio" aria-checked={grid !== list} onClick={() => onGrid(grid)} className={cx("h-11 min-w-16 rounded-full px-3 text-sm", grid !== list ? "bg-surface-raised font-medium text-ink shadow-xs" : "text-ink-3")}>
          {t(grid ? "settings.grid" : "viewType.list")}
        </button>
      ))}
    </div>
  );
}
