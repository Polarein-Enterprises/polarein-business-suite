"use client";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useState } from "react";
import { RowPeek } from "@/components/database/RowPeek";
import { Button } from "@/components/ui/Button";
import { DatePicker } from "@/components/ui/DatePicker";
import { Dialog } from "@/components/ui/Dialog";
import type { ItemRef } from "@/lib/calendar/contracts";
import { pointToIso, wallOf } from "@/lib/calendar/move";
import type { Prop } from "@/lib/props/types";
import { moveRowDate, openRowFromCalendar } from "@/server/calendar-row-actions";
import { updatePageMeta } from "@/server/actions";

type Loaded = Extract<Awaited<ReturnType<typeof openRowFromCalendar>>, { ok: true }>["data"];

/** Stored wall time (workspace zone) as the picker's value in the viewer's zone. */
const toPicker = (stored: string | null, wsTz: string, viewTz: string) => {
  if (!stored) return null;
  const [a, b] = stored.split("/").map((p) => (p.length > 10 ? wallOf(pointToIso(p, wsTz, viewTz), viewTz) : p));
  return b ? `${a}/${b}` : a;
};

/**
 * A table item opens in the usual row peek (PBS-7.4.3). Rows the person can edit carry one "Change date" button, the keyboard and phone
 * path for a drag; it calls the same moveRowDate as the drag.
 */
export function RowDrawer({ item, timeZone, onClose, onChanged }: { item: Extract<ItemRef, { type: "row" }> | null; timeZone: string; onClose: () => void; onChanged: () => void }) {
  const t = useTranslations("calendar.rowDrawer");
  const [data, setData] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [value, setValue] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const key = item ? `${item.sourceId}:${item.rowId}` : null;

  const load = useCallback(async () => {
    if (!item) return;
    const r = await openRowFromCalendar({ sourceId: item.sourceId, rowId: item.rowId });
    if (r.ok) setData(r.data);
    else setError(r.error);
  }, [item]);
  useEffect(() => {
    setData(null);
    setError(null);
    setPicking(false);
    if (key) void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reload only when another row opens
  }, [key]);

  if (!item) return null;
  if (error)
    return (
      <Dialog open onOpenChange={(o) => !o && onClose()} title={t("cantOpen")} footer={<Button onClick={onClose}>{t("close")}</Button>}>
        <p role="alert" className="text-sm text-ink-2">{error}</p>
      </Dialog>
    );
  if (!data) return null;

  const { field, wsTz, canEdit, locked } = data;
  const view = timeZone;
  const save = async () => {
    if (!value) return;
    setSaving(true);
    setSaveError(null);
    const [s, e] = value.split("/");
    const at = (p: string) => pointToIso(p, view, view);
    const allDay = s.length === 10;
    const prev = data.current;
    const first = await moveRowDate({ sourceId: item.sourceId, rowId: item.rowId }, { start: allDay ? s : at(s), end: null, allDay, previous: { start: prev.start, end: prev.end ?? null, allDay: prev.allDay } });
    let ok = first.ok;
    let msg = first.ok ? "" : first.error;
    // A range: the move keeps the old length, so a different chosen end is a second step (resize).
    if (first.ok && e && field.hasEnd) {
      const endNow = first.data.end;
      const want = allDay ? new Date(Date.parse(`${e.slice(0, 10)}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10) : at(e);
      const same = endNow && (allDay ? endNow === want : Date.parse(endNow) === Date.parse(want));
      if (!same) {
        const r = await moveRowDate({ sourceId: item.sourceId, rowId: item.rowId }, { start: first.data.start, end: want, allDay, previous: { start: first.data.start, end: first.data.end ?? null, allDay } });
        ok = r.ok;
        msg = r.ok ? "" : r.error;
      }
    }
    setSaving(false);
    if (!ok) return setSaveError(msg);
    setPicking(false);
    onChanged();
    await load();
  };

  return (
    <>
      <RowPeek
        row={data.row}
        props={data.props as Prop[]}
        people={data.people}
        mode="side"
        readOnly={!canEdit}
        onTitle={(title) => void updatePageMeta(data.row.id, { title }).then(() => onChanged())}
        onClose={onClose}
        onChangeDate={canEdit && !locked ? () => (setValue(toPicker(field.value, wsTz, view)), setPicking(true)) : undefined}
      />
      <Dialog open={picking} onOpenChange={setPicking} title={t("changeDate")} footer={<><Button onClick={() => setPicking(false)}>{t("cancel")}</Button><Button variant="primary" onClick={save} disabled={saving || !value}>{t("save")}</Button></>}>
        <DatePicker value={value} onChange={setValue} time={field.time} range={field.range || field.hasEnd} />
        {saveError ? <p role="alert" className="text-sm text-danger">{saveError}</p> : null}
      </Dialog>
    </>
  );
}
