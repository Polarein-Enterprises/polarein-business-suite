"use client";

/*
 * Empty-slot popover (decision 3): Event | Meeting | Task, a title and the time. Event saves a plain event on the default
 * calendar; "More options" opens the full EventDialog with what was typed. Meeting hands the slot to the existing Schedule dialog
 * through onMore (kind "meeting"; the page mounts ScheduleDialog with `prefill`). Task adds a row to a table source the person can
 * add rows to (addTaskRow / listTaskSources from calendar-row-actions, written by another task; the tab is off until they exist).
 */
import { useEffect, useState } from "react";
import * as rowActions from "@/server/calendar-row-actions";
import { Button } from "@/components/ui/Button";
import { Input, selectClass } from "@/components/ui/Input";
import { Popover } from "@/components/ui/Popover";
import { Segmented } from "@/components/ui/Segmented";
import { wallTime } from "@/lib/calendar/event-body";
import type { ItemRef, NewItemDraft } from "@/lib/calendar/contracts";
import { createQuickEvent } from "@/server/calendar-event-actions";

type Kind = NewItemDraft["kind"];
type Result<T> = { ok: true; data: T } | { ok: false; error: string; code?: string };
type TaskSource = { sourceId: string; name: string | null };
// Contract with the table-sources task (T7): called by exactly these names; absent in this checkout, so guarded.
type RowApi = { listTaskSources?: () => Promise<Result<TaskSource[]>>; addTaskRow?: (input: { sourceId: string; title: string; date: string }) => Promise<Result<unknown>> };
const rows = rowActions as unknown as RowApi;
const LAST_SOURCE = "pbs.calendar.lastTaskSource";

const when = (d: NewItemDraft, tz: string) => {
  if (d.allDay) return new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }).format(new Date(`${d.start}T00:00:00Z`)) + ", all day";
  const day = new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "short", day: "numeric", month: "short" }).format(new Date(d.start));
  const t = (iso: string) => wallTime(iso, tz).slice(11, 16);
  return `${day}, ${t(d.start)}–${t(d.end)}`;
};
const dayOf = (d: NewItemDraft, tz: string) => (d.allDay ? d.start : wallTime(d.start, tz).slice(0, 10));

export function QuickCreate({ draft, anchor, timeZone, onClose, onSaved, onMore }: { draft: NewItemDraft | null; anchor: { x: number; y: number } | null; timeZone: string; onClose: () => void; onSaved: (row?: Extract<ItemRef, { type: "row" }>) => void; onMore: (d: NewItemDraft) => void }) {
  return (
    <Popover
      open={draft !== null}
      onOpenChange={(o) => !o && onClose()}
      anchorOnly
      align="start"
      className="w-80 p-3"
      trigger={<span aria-hidden className="pointer-events-none fixed size-px" style={{ left: anchor?.x ?? 0, top: anchor?.y ?? 0 }} />}
    >
      {draft ? <Body key={`${draft.start}|${draft.end}`} draft={draft} tz={timeZone} onSaved={onSaved} onMore={onMore} /> : null}
    </Popover>
  );
}

function Body({ draft, tz, onSaved, onMore }: { draft: NewItemDraft; tz: string; onSaved: (row?: Extract<ItemRef, { type: "row" }>) => void; onMore: (d: NewItemDraft) => void }) {
  const [kind, setKind] = useState<Kind>("event");
  const [title, setTitle] = useState(draft.title);
  const [sources, setSources] = useState<TaskSource[] | null>(null);
  const [source, setSource] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const taskReady = typeof rows.listTaskSources === "function" && typeof rows.addTaskRow === "function";

  useEffect(() => {
    if (kind !== "task" || sources || !rows.listTaskSources) return;
    rows.listTaskSources().then((r) => {
      if (!r.ok) return setError(r.error);
      setSources(r.data);
      const last = typeof localStorage !== "undefined" ? localStorage.getItem(LAST_SOURCE) : null;
      setSource(r.data.find((s) => s.sourceId === last)?.sourceId ?? r.data[0]?.sourceId ?? "");
    });
  }, [kind, sources]);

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
      return r.ok ? onSaved() : setError(r.code === "GOOGLE_RECONNECT" ? "Reconnect Google to save events." : r.error);
    }
    const r = await rows.addTaskRow!({ sourceId: source, title: next.title, date: dayOf(draft, tz) });
    setBusy(false);
    if (!r.ok) return setError(r.error);
    localStorage.setItem(LAST_SOURCE, source);
    onSaved((r.data as { ref?: Extract<ItemRef, { type: "row" }> } | undefined)?.ref); // decision 4: the new row opens in the row peek
  };

  return (
    <form onSubmit={save} className="flex flex-col gap-3">
      <Segmented
        label="Create"
        size="sm"
        value={kind}
        onChange={setKind}
        options={[
          { value: "event", label: "Event" },
          { value: "meeting", label: "Meeting" },
          { value: "task", label: "Task", disabled: !taskReady, title: taskReady ? undefined : "Tasks aren't available yet" },
        ]}
      />
      <Input aria-label="Title" autoFocus value={title} maxLength={kind === "task" ? 200 : 1024} placeholder={kind === "meeting" ? "Meeting title" : kind === "task" ? "Task title" : "Add title"} onChange={(e) => setTitle(e.target.value)} />
      <p className="num text-sm text-ink-2">{when(draft, tz)}</p>
      {kind === "task" ? (
        sources && !sources.length ? (
          <p className="text-sm text-ink-3">Switch on a table you can add rows to.</p>
        ) : (
          <select aria-label="Table" value={source} onChange={(e) => setSource(e.target.value)} className={selectClass} disabled={!sources}>
            {(sources ?? []).map((s) => <option key={s.sourceId} value={s.sourceId}>{s.name ?? "Untitled table"}</option>)}
          </select>
        )
      ) : null}
      {error ? <p role="alert" className="text-sm text-danger-ink">{error}</p> : null}
      <div className="flex items-center justify-between gap-2">
        {kind === "event" ? <Button size="sm" variant="ghost" onClick={() => onMore({ ...next, kind: "event" })}>More options</Button> : <span />}
        <Button type="submit" size="sm" variant="primary" disabled={busy || (kind === "task" && (!source || !title.trim()))}>
          {kind === "meeting" ? "Schedule…" : kind === "task" ? "Add task" : "Save"}
        </Button>
      </div>
    </form>
  );
}
