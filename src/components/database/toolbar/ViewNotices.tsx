"use client";

/* TB-3 logic 11 and 12: the "Unsaved changes" bar (Reset, and Save for those who may) and the broken-filter notice. */
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/Button";
import type { FilterProblem } from "@/lib/views/exact";

const touch = "max-sm:h-11";

export function ViewNotices({ unsaved, onReset, onSave, onSaveMine, broken = 0, onRemoveBroken, blocked }: { unsaved: boolean; onReset: () => void; /** Missing: this person keeps the change on their own screen only. */ onSave?: () => void; /** A changed filter can be kept as a personal view (TB-4). */ onSaveMine?: () => void; broken?: number; onRemoveBroken?: () => void; /** Clients of this shared view see no rows, and why. */ blocked?: FilterProblem }) {
  const t = useTranslations("database.page");
  if (!unsaved && !broken && !blocked) return null;
  return (
    <div className="flex flex-col">
      {blocked ? (
        <div role="alert" className="min-h-9 py-1.5 text-sm text-danger-ink">
          {t(`clientsSeeNothing.${blocked.reason}`, { column: blocked.column ?? "", count: blocked.count ?? 0 })}
        </div>
      ) : null}
      {unsaved ? (
        <div role="status" className="flex min-h-9 flex-wrap items-center justify-end gap-2 py-1 text-sm">
          <span className="mr-auto font-medium text-warning-ink">{t("unsaved")}</span>
          <Button variant="ghost" size="sm" className={touch} title={t("resetTitle")} onClick={onReset}>
            {t("reset")}
          </Button>
          {onSaveMine ? (
            <Button variant="ghost" size="sm" className={touch} title={t("saveMineTitle")} onClick={onSaveMine}>
              {t("saveMine")}
            </Button>
          ) : null}
          {onSave ? (
            <Button variant="primary" size="sm" className={touch} title={t("saveTitle")} onClick={onSave}>
              {t("save")}
            </Button>
          ) : null}
        </div>
      ) : null}
      {broken ? (
        <div className="flex min-h-9 flex-wrap items-center gap-2 py-1 text-sm">
          <span className="mr-auto text-danger-ink">{t("brokenFilters", { count: broken })}</span>
          {onRemoveBroken ? (
            <Button variant="ghost" size="sm" className={touch} onClick={onRemoveBroken}>
              {t("removeBroken")}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
