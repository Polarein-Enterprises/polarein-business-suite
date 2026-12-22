"use client";
import { DropdownMenu as DM } from "radix-ui";
import { useCallback, useEffect, useState } from "react";
import { itemClass, menuClass } from "@/components/database/AddMenu";
import { Button, IconButton } from "@/components/ui/Button";
import { cx } from "@/components/ui/cx";
import { Dialog } from "@/components/ui/Dialog";
import { IconAtRisk, IconCalendar, IconClose, IconMore, IconPencil, IconPlus, IconTable, IconTrash } from "@/components/ui/icons";
import { Tooltip } from "@/components/ui/Tooltip";
import type { SourceStatus } from "@/lib/calendar/contracts";
import { COLOR_VAR } from "@/lib/props/registry";
import { deleteCalendarSource, listCalendarSources, setSourceHidden, updateCalendarSource } from "@/server/calendar-source-actions";
import type { SourceListItem } from "@/server/calendar/sources";
import { AddSourceDialog } from "./AddSourceDialog";
import { PushDialog } from "./PushDialog";
import { PushStatus } from "./PushStatus";

type Colour = keyof typeof COLOR_VAR;

/**
 * Side panel "Tables" (PBS-7.4.2): one checkbox per source (hide for me), its label, a red Fix when it is broken, and a ••• menu
 * with Edit, Stop showing and Remove for people with Full access. The one "+" opens the Add table dialog.
 */
export function SourceList({ statuses, onChanged }: { statuses: SourceStatus[]; onChanged: () => void }) {
  const [list, setList] = useState<SourceListItem[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<SourceListItem | null>(null);
  const [confirm, setConfirm] = useState<{ source: SourceListItem; kind: "stop" | "remove" } | null>(null);
  const [pushing, setPushing] = useState<SourceListItem | null>(null);
  const [pushInfo, setPushInfo] = useState<SourceListItem | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await listCalendarSources();
    if (r.ok) setList(r.data);
  }, []);
  // The page refetches its range after every change and hands new statuses down; the list follows.
  const seen = statuses.map((s) => `${s.sourceId}:${s.state}`).join();
  useEffect(() => void load(), [load, seen]);

  const changed = () => {
    void load();
    onChanged();
  };
  const toggle = async (s: SourceListItem) => {
    setList((l) => l?.map((x) => (x.id === s.id ? { ...x, hidden: !x.hidden } : x)) ?? l);
    const r = await setSourceHidden(s.id, !s.hidden);
    if (!r.ok) setError(r.error);
    changed();
  };
  const run = async () => {
    if (!confirm) return;
    const r = confirm.kind === "remove" ? await deleteCalendarSource(confirm.source.id) : await updateCalendarSource(confirm.source.id, { showOnCalendar: false });
    if (!r.ok) return setError(r.error);
    setConfirm(null);
    changed();
  };
  const slow = new Map(statuses.filter((s) => s.state === "timeout").map((s) => [s.sourceId, s]));

  return (
    <section aria-label="Tables" className="flex flex-col gap-1">
      <div className="flex items-center justify-between px-1">
        <h2 className="text-xs font-medium text-ink-3">Tables</h2>
        <IconButton label="Add table" size="sm" icon={<IconPlus size={15} />} onClick={() => setAdding(true)} />
      </div>
      <ul className="flex flex-col">
        {list?.map((s) => {
          const broken = s.state === "broken";
          return (
            <li key={s.id} className="group flex min-h-8 items-center gap-2 rounded-sm px-1 hover:bg-hover">
              <input
                type="checkbox"
                checked={!s.hidden && !broken}
                disabled={broken}
                onChange={() => void toggle(s)}
                aria-label={`Show ${s.name} on my calendar`}
                style={{ accentColor: COLOR_VAR[s.colour as Colour] }}
                className="size-4 shrink-0"
              />
              {broken ? (
                <Tooltip content={s.reason ?? "This source is broken"}>
                  <span className="text-danger-ink"><IconAtRisk size={15} /></span>
                </Tooltip>
              ) : (
                <IconTable size={15} className="shrink-0 text-ink-3" />
              )}
              <span className={cx("min-w-0 flex-1 truncate text-sm", broken ? "text-danger-ink" : "text-ink-2")}>
                {s.name}
                {slow.has(s.id) ? <span className="sr-only"> (could not load)</span> : null}
              </span>
              {s.pushStatus !== "off" ? <span className="shrink-0 rounded-xs bg-surface-sunken px-1.5 text-[11px] font-medium text-ink-3">Pushing</span> : null}
              {broken && s.canManage ? (
                <button type="button" className="shrink-0 rounded-sm px-1.5 text-xs font-medium text-danger-ink hover:underline" onClick={() => setEditing(s)}>
                  Fix
                </button>
              ) : null}
              {s.canManage ? (
                <DM.Root modal={false}>
                  <DM.Trigger asChild>
                    <button type="button" aria-label={`${s.name} options`} className="grid size-6 shrink-0 place-items-center rounded-sm text-ink-3 opacity-0 hover:bg-hover hover:text-ink focus-visible:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100 max-md:opacity-100">
                      <IconMore size={15} />
                    </button>
                  </DM.Trigger>
                  <DM.Portal>
                    <DM.Content align="end" sideOffset={4} className={menuClass}>
                      <DM.Item className={itemClass} onSelect={() => setEditing(s)}>
                        <IconPencil size={15} /> Edit
                      </DM.Item>
                      {s.pushStatus === "off" ? (
                        <DM.Item className={itemClass} onSelect={() => setPushing(s)}>
                          <IconCalendar size={15} /> Push to Google calendar…
                        </DM.Item>
                      ) : (
                        <>
                          <DM.Item className={itemClass} onSelect={() => setPushInfo(s)}>
                            <IconCalendar size={15} /> Push status
                          </DM.Item>
                          <DM.Item className={itemClass} onSelect={() => setPushing(s)}>
                            <IconClose size={15} /> Stop pushing
                          </DM.Item>
                        </>
                      )}
                      <DM.Item className={itemClass} onSelect={() => setConfirm({ source: s, kind: "stop" })}>
                        <IconTable size={15} /> Stop showing on calendar
                      </DM.Item>
                      <DM.Item className={cx(itemClass, "text-danger-ink")} onSelect={() => setConfirm({ source: s, kind: "remove" })}>
                        <IconTrash size={15} /> Remove
                      </DM.Item>
                    </DM.Content>
                  </DM.Portal>
                </DM.Root>
              ) : null}
            </li>
          );
        })}
      </ul>
      {list && !list.length ? <p className="px-1 py-1 text-sm text-ink-3">No tables yet</p> : null}
      {error ? <p role="alert" className="px-1 text-xs text-danger">{error}</p> : null}
      {adding ? <AddSourceDialog open onOpenChange={setAdding} onSaved={changed} /> : null}
      {editing ? <AddSourceDialog open onOpenChange={(o) => !o && setEditing(null)} source={editing} onSaved={changed} /> : null}
      {pushing ? <PushDialog open onOpenChange={(o) => !o && setPushing(null)} source={{ id: pushing.id, name: pushing.name, colour: pushing.colour, pushEnabled: pushing.pushing, pushCalendarId: pushing.pushCalendarId, pushTitleMode: pushing.pushTitleMode }} isAdmin={pushing.isAdmin} onChanged={changed} /> : null}
      {pushInfo ? <PushStatus open onOpenChange={(o) => !o && setPushInfo(null)} source={{ id: pushInfo.id, name: pushInfo.name }} /> : null}
      <Dialog
        open={Boolean(confirm)}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={confirm?.kind === "remove" ? "Remove this source?" : "Stop showing on calendar?"}
        footer={
          <>
            <Button onClick={() => setConfirm(null)}>Cancel</Button>
            <Button variant="danger" onClick={run}>{confirm?.kind === "remove" ? "Remove" : "Stop showing"}</Button>
          </>
        }
      >
        <p className="text-sm text-ink-2">{confirm ? `${confirm.source.name} disappears from everyone's calendar. Nothing in the table changes.` : null}</p>
      </Dialog>
    </section>
  );
}
