"use client";

/*
 * Empty-slot popover (decision 3): Event | Meeting | Task, a title and the time. Event saves a plain event on the default
 * calendar; "More options" opens the full EventDialog with what was typed. Meeting hands the slot to the existing Schedule dialog
 * through onMore (kind "meeting"; the page mounts ScheduleDialog with `prefill`). Task adds a row to the person's own Task table
 * (decision 21; chosen in the settings gear, or inline here once when none is set yet).
 */
import { useTranslations } from "next-intl";
import { formatDate, formatTime, type UserLocale } from "@/lib/format";
import { gb, useCalendarLocale } from "./formats";
import { useEffect, useState } from "react";
import * as rowActions from "@/server/calendar-row-actions";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Popover } from "@/components/ui/Popover";
import { Segmented } from "@/components/ui/Segmented";
import { wallTime } from "@/lib/calendar/event-body";
import type { ItemRef, NewItemDraft } from "@/lib/calendar/contracts";
import { TaskTableSelect } from "./TaskTableSelect";
import { createQuickEvent } from "@/server/calendar-event-actions";

type Kind = NewItemDraft["kind"];
type Result<T> = { ok: true; data: T } | { ok: false; error: string; code?: string };
type RowApi = { addTaskRow?: (input: { title: string; date: string }) => Promise<Result<unknown>>; getTaskTable?: () => Promise<Result<{ sourceId: string | null }>> };
const rows = rowActions as unknown as RowApi;

const dateShape = { weekday: "short", day: "numeric", month: "short" } as const;
const timedWhen = (d: NewItemDraft, loc: UserLocale, tz: string) => {
  const hm = (iso: string) => formatTime(new Date(iso), loc, gb(tz), { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return `${formatDate(new Date(d.start), loc, gb(tz), dateShape)}, ${hm(d.start)}–${hm(d.end)}`;
};
const dayOf = (d: NewItemDraft, tz: string) => (d.allDay ? d.start : wallTime(d.start, tz).slice(0, 10));

export function QuickCreate({ draft, anchor, timeZone, onClose, onSaved, onMore }: { draft: NewItemDraft | null; anchor: { x: number; y: number } | null; timeZone: string; onClose: () => void; onSaved: (row?: Extract<ItemRef, { type: "row" }>) => void; onMore: (d: NewItemDraft) => void }) {
  return (
    <Popover
      open={draft !== null}
      onOpenChange={(o) => !o && onClose()}
      anchorOnly
      align="start"
      className="w-80 p-4"
      trigger={<span aria-hidden className="pointer-events-none fixed size-px" style={{ left: anchor?.x ?? 0, top: anchor?.y ?? 0 }} />}
    >
      {draft ? <Body key={`${draft.start}|${draft.end}`} draft={draft} tz={timeZone} onSaved={onSaved} onMore={onMore} /> : null}
    </Popover>
  );
}

function Body({ draft, tz, onSaved, onMore }: { draft: NewItemDraft; tz: string; onSaved: (row?: Extract<ItemRef, { type: "row" }>) => void; onMore: (d: NewItemDraft) => void }) {
  const t = useTranslations("calendar.quickCreate");
  const tCommon = useTranslations("calendar.common");
  const loc = useCalendarLocale();
  const [kind, setKind] = useState<Kind>("event");
  const [title, setTitle] = useState(draft.title);
  const [hasTable, setHasTable] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const taskReady = typeof rows.getTaskTable === "function" && typeof rows.addTaskRow === "function";

  useEffect(() => {
    if (kind !== "task" || hasTable !== null || !rows.getTaskTable) return;
    rows.getTaskTable().then((r) => (r.ok ? setHasTable(Boolean(r.data.sourceId)) : setError(r.error)));
  }, [kind, hasTable]);

  const next: NewItemDraft = { ...draft, kind, title: title.trim() };
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setError(null);
    if (kind === "meeting") return onMore(next);
    setBusy(true);
    if (kind === "event") {
      const r = await createQuickEvent(next);
      setBusy(false);
      return r.ok ? onSaved() : setError(r.code === "GOOGLE_RECONNECT" ? tCommon("reconnectToSave") : r.error);
    }
    const r = await rows.addTaskRow!({ title: next.title, date: dayOf(draft, tz) });
    setBusy(false);
    if (!r.ok) return setError(r.error);
    onSaved((r.data as { ref?: Extract<ItemRef, { type: "row" }> } | undefined)?.ref); // decision 4: the new row opens in the row peek
  };

  return (
    <form onSubmit={save} className="flex flex-col gap-4">
      <Segmented
        label={t("create")}
        fill
        className="w-full"
        value={kind}
        onChange={setKind}
        options={[
          { value: "event", label: t("event") },
          { value: "meeting", label: t("meeting") },
          { value: "task", label: t("task"), disabled: !taskReady, title: taskReady ? undefined : t("noTasks") },
        ]}
      />
      <Input aria-label={t("title")} autoFocus value={title} maxLength={kind === "task" ? 200 : 1024} placeholder={kind === "meeting" ? t("meetingTitle") : kind === "task" ? t("taskTitle") : t("addTitle")} onChange={(e) => setTitle(e.target.value)} />
      <p className="num flex items-center gap-2 px-1 text-sm text-ink-2">
        {draft.allDay ? t("allDay", { date: formatDate(new Date(`${draft.start}T00:00:00Z`), loc, gb(), dateShape) }) : timedWhen(draft, loc, tz)}
      </p>
      {kind === "task" && hasTable === false ? <TaskTableSelect onSaved={(id) => setHasTable(Boolean(id))} /> : null}
      {error ? <p role="alert" className="text-sm text-danger-ink">{error}</p> : null}
      <div className="-mx-4 -mb-4 flex items-center justify-between gap-2 border-t border-line px-4 py-3">
        {kind === "event" ? <Button size="sm" variant="ghost" className="-ml-2" onClick={() => onMore({ ...next, kind: "event" })}>{t("more")}</Button> : <span />}
        <Button type="submit" size="sm" variant="primary" loading={busy} disabled={busy || (kind === "task" && (!hasTable || !title.trim()))}>
          {kind === "meeting" ? t("schedule") : kind === "task" ? t("addTask") : t("save")}
        </Button>
      </div>
    </form>
  );
}
