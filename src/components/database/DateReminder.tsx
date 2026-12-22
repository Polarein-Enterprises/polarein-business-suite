"use client";

/*
 * 4C "Remind" in a date cell's picker: my reminder for this row and column (src/server/reminder-actions.ts),
 * delivered to my Inbox by the collab process. Date-only columns remind at 9:00 AM workspace time.
 */
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { DATE_OFFSETS } from "@/lib/reminders";
import { getDateReminder, setDateReminder } from "@/server/reminder-actions";
import { fieldClass, selectClass } from "@/components/ui/Input";
import { cx } from "@/components/ui/cx";

const field = selectClass;

export function DateReminder({ rowId, propId, timed, hasDate }: { rowId: string; propId: string; timed: boolean; hasDate: boolean }) {
  const [offset, setOffset] = useState<number | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const t = useTranslations("database.reminder");
  const tl = useTranslations("labels.reminder");
  useEffect(() => {
    getDateReminder(rowId, propId).then(setOffset, () => setOffset(null));
  }, [rowId, propId]);
  const change = async (v: number | null) => {
    const prev = offset;
    setOffset(v);
    const r = await setDateReminder(rowId, propId, v);
    setError(r.ok ? null : r.error);
    if (!r.ok) setOffset(prev);
  };
  return (
    <label className="flex flex-col gap-1 px-1 pt-2 text-xs font-medium text-ink-3">
      {t("remind")}
      <select value={offset ?? ""} disabled={offset === undefined || (!hasDate && offset === null)} onChange={(e) => void change(e.target.value === "" ? null : Number(e.target.value))} className={field} aria-label={t("remindMe")}>
        <option value="">{t("none")}</option>
        {DATE_OFFSETS.filter((o) => o.timed === timed).map((o) => (
          <option key={o.min} value={o.min}>
            {tl(`${o.timed ? "at" : "day"}${o.min}`)}
          </option>
        ))}
      </select>
      {error ? <span role="alert" className="font-normal text-danger-ink">{error}</span> : null}
    </label>
  );
}
