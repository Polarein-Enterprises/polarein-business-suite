"use client";

/* View settings popover: name, load limit, row height, frozen columns, personal or shared, duplicate, delete. */
import { Popover as RP } from "radix-ui";
import { useState } from "react";
import { Button, IconButton } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { IconCopy, IconGear, IconLock, IconTrash, IconUsers } from "@/components/ui/icons";
import { LOAD_LIMITS, type ViewSpec } from "@/lib/views/spec";
import { dangerItem, popClass, selectClass, typeItem } from "./styles";

export function ViewSettings({
  name,
  spec,
  personal,
  saved,
  canShare,
  onRename,
  onSpec,
  onPersonal,
  onDuplicate,
  onDelete,
  disabled,
}: {
  name: string;
  spec: ViewSpec;
  personal: boolean;
  /** False for a table's unsaved default tab: duplicate, delete and personal need a saved view. */
  saved: boolean;
  /** Can edit the table: switching between personal and shared needs it. */
  canShare: boolean;
  onRename: (name: string) => void;
  onSpec: (patch: Partial<ViewSpec>) => void;
  onPersonal: (personal: boolean) => void;
  onDuplicate: () => void;
  onDelete: () => void;
  disabled?: boolean;
}) {
  const [draft, setDraft] = useState(name);
  const [confirm, setConfirm] = useState(false);
  const commit = () => {
    const n = draft.trim();
    if (n && n !== name) onRename(n);
    else setDraft(name);
  };
  return (
    <RP.Root
      onOpenChange={(o) => {
        if (o) setDraft(name);
        else commit();
        setConfirm(false);
      }}
    >
      <RP.Trigger asChild>
        <IconButton label="View settings" icon={<IconGear size={15} />} size="sm" disabled={disabled} />
      </RP.Trigger>
      <RP.Portal>
        <RP.Content align="end" sideOffset={4} collisionPadding={12} className={popClass} aria-label="View settings">
          <Input value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => e.key === "Enter" && commit()} maxLength={100} aria-label="View name" />
          <div className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-2 text-sm text-ink-2">
            <label htmlFor="view-load">Load limit</label>
            <select id="view-load" value={spec.loadLimit} onChange={(e) => onSpec({ loadLimit: Number(e.target.value) as ViewSpec["loadLimit"] })} className={selectClass}>
              {LOAD_LIMITS.map((n) => (
                <option key={n} value={n}>
                  {n} rows
                </option>
              ))}
            </select>
            <label htmlFor="view-height">Row height</label>
            <select id="view-height" value={spec.rowHeight} onChange={(e) => onSpec({ rowHeight: e.target.value as ViewSpec["rowHeight"] })} className={selectClass}>
              <option value="compact">Compact</option>
              <option value="default">Default</option>
              <option value="tall">Tall</option>
            </select>
            <label htmlFor="view-frozen">Freeze</label>
            <select id="view-frozen" value={spec.frozen} onChange={(e) => onSpec({ frozen: Number(e.target.value) })} className={selectClass}>
              <option value={0}>None</option>
              <option value={1}>First column</option>
              <option value={2}>First 2 columns</option>
              <option value={3}>First 3 columns</option>
            </select>
          </div>
          {saved ? (
            <div className="flex flex-col border-t border-line pt-2">
              {canShare ? (
                <button type="button" className={typeItem} onClick={() => onPersonal(!personal)}>
                  {personal ? <IconUsers size={14} /> : <IconLock size={14} />}
                  {personal ? "Share with everyone" : "Make personal"}
                  <span className="ml-auto text-xs text-ink-3">{personal ? "Only you see it" : "Everyone sees it"}</span>
                </button>
              ) : null}
              <button type="button" className={typeItem} onClick={onDuplicate}>
                <IconCopy size={14} /> Duplicate view
              </button>
              {confirm ? (
                <span className="flex items-center gap-2 px-2 pt-1">
                  <span className="flex-1 text-sm text-ink-2">Delete this view? Rows stay.</span>
                  <Button size="sm" variant="danger" onClick={onDelete}>
                    Delete
                  </Button>
                </span>
              ) : (
                <button type="button" className={dangerItem} onClick={() => setConfirm(true)}>
                  <IconTrash size={14} /> Delete view
                </button>
              )}
            </div>
          ) : null}
        </RP.Content>
      </RP.Portal>
    </RP.Root>
  );
}
