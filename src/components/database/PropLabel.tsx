"use client";

/*
 * A property's label wherever it shows (row page, side / centre peek, table header, board and list cards): its icon
 * (config.icon, else the type's own) and name. For someone who can edit the table, PropLabelMenu makes it a button
 * that opens the property menu: rename (Enter saves, Esc cancels), icon, type, Edit property, Hide, Duplicate, Delete.
 * Everyone else gets plain text. The server enforces the same rule (src/server/prop-access.ts).
 */
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Popover as RP } from "radix-ui";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { IconPicker } from "@/components/ui/IconPicker";
import { Input } from "@/components/ui/Input";
import { TeamspaceIcon } from "@/components/ui/TeamspaceIcon";
import { cx } from "@/components/ui/cx";
import { IconChevronRight, IconCopy, IconEyeOff, IconPencil, IconTrash } from "@/components/ui/icons";
import { TYPE_LABEL } from "@/lib/db-props";
import { impactSummaryLines, renameNoticeLines, type PropImpact } from "@/lib/prop-impact";
import { NAME_SUGGESTIONS } from "@/lib/props/names";
import type { AnyProp } from "@/lib/props/registry";
import type { PropType } from "@/lib/props/types";
import { changePropType, deleteProp, duplicateProp, inspectPropImpact, updateProp } from "@/server/database-actions";
import { TypeGrid, TYPE_LIST } from "./AddPropertyPopup";
import { TYPE_ICON } from "./cells";
import { PropEditor } from "./PropEditor";
import { dangerItem, popClass, typeItem } from "./toolbar/styles";

/** The property's icon: its own pick, else the type's. */
export function PropGlyph({ prop, size = 14, className }: { prop: Pick<AnyProp, "type" | "config">; size?: number; className?: string }) {
  const Icon = TYPE_ICON[prop.type] ?? TYPE_ICON.text;
  return <TeamspaceIcon emoji={prop.config?.icon} size={size} className={cx("text-ink-4", className)} fallback={<Icon size={size} className={cx("shrink-0 text-ink-4", className)} />} />;
}

/* A property just added asks to be named: the menu for that id opens with its name selected (even if it mounts a moment later). */
let pendingRename: string | null = null;
export function requestRename(propId: string) {
  pendingRename = propId;
  window.dispatchEvent(new CustomEvent("pbs:col-action", { detail: { propId, action: "rename" } }));
}
export const takePendingRename = (propId: string) => (pendingRename === propId ? ((pendingRename = null), true) : false);

/** Name field, icon button and name chips: the top of every property menu. */
export function PropNameField({ prop, name, onName, onEnter, onEscape, onIcon }: { prop: AnyProp; name: string; onName: (s: string) => void; onEnter: () => void; onEscape: () => void; onIcon: (icon: string | null) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => void ref.current?.select(), []);
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") (e.preventDefault(), onEnter());
    else if (e.key === "Escape") (e.preventDefault(), e.stopPropagation(), onEscape());
  };
  const chips = (NAME_SUGGESTIONS[prop.type] ?? []).filter((n) => n.toLowerCase() !== name.trim().toLowerCase());
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <IconPicker
          value={{ emoji: prop.config?.icon ?? null, url: null }}
          onChange={(v) => onIcon(v.emoji)}
          noUpload
          trigger={
            <button type="button" aria-label="Property icon" title="Change icon" className="grid size-9 shrink-0 place-items-center rounded-sm border border-line-input transition-colors hover:bg-hover">
              <PropGlyph prop={prop} size={16} className="text-ink-2" />
            </button>
          }
        />
        <Input ref={ref} value={name} onChange={(e) => onName(e.target.value)} onKeyDown={onKeyDown} maxLength={100} aria-label="Property name" autoFocus />
      </div>
      {chips.length ? (
        <div className="flex flex-wrap gap-1" aria-label="Name suggestions">
          {chips.map((n) => (
            <button key={n} type="button" onClick={() => (onName(n), ref.current?.focus())} className="h-6 rounded-full bg-surface-sunken px-2 text-xs text-ink-2 transition-colors hover:bg-hover hover:text-ink">
              {n}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export type ImpactPrompt = { actionLabel: string; description: string; impact: PropImpact; run: () => void };
export function ImpactDialog({ prompt, onClose }: { prompt: ImpactPrompt | null; onClose: () => void }) {
  return (
    <Dialog open={Boolean(prompt)} onOpenChange={(o) => !o && onClose()} title={prompt?.actionLabel ?? "Dependent items affected"} description={prompt?.description}>
      {prompt ? (
        <div className="flex flex-col gap-3">
          <ul className="list-disc pl-5 text-sm text-ink-2">
            {(prompt.actionLabel.startsWith("Rename") ? renameNoticeLines : impactSummaryLines)(prompt.impact).map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="ghost" onClick={onClose}>Cancel</Button>
            <Button variant={prompt.actionLabel.startsWith("Delete") ? "danger" : "primary"} onClick={() => (prompt.run(), onClose())}>{prompt.actionLabel}</Button>
          </div>
        </div>
      ) : null}
    </Dialog>
  );
}

type Local = Partial<Pick<AnyProp, "name" | "type" | "config" | "options">> | "delete";

/**
 * The label for the row page and peeks. `canEdit` = Can edit on the table and the schema not locked; without it the
 * label is plain text. `onLocal` shows a change at once; the server call follows.
 */
export function PropLabelMenu({ prop, canEdit, onLocal, onHide, say = (t) => alert(t) }: { prop: AnyProp; canEdit: boolean; onLocal: (patch: Local) => void; onHide?: () => void; say?: (t: string) => void }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(prop.name);
  const [types, setTypes] = useState(false);
  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [prompt, setPrompt] = useState<ImpactPrompt | null>(null);
  const cancelled = useRef(false);
  const label = (
    <>
      <PropGlyph prop={prop} />
      <span className="truncate">{prop.name}</span>
    </>
  );
  const startOpen = () => (setName(prop.name), setTypes(false), setConfirmDelete(false), (cancelled.current = false), setOpen(true));
  useEffect(() => {
    if (!canEdit) return;
    if (takePendingRename(prop.id)) startOpen();
    const h = (e: Event) => {
      const d = (e as CustomEvent<{ propId: string; action: string }>).detail;
      if (d.propId === prop.id && d.action === "rename") startOpen();
    };
    window.addEventListener("pbs:col-action", h);
    return () => window.removeEventListener("pbs:col-action", h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prop.id, canEdit]);
  if (!canEdit) return <span className="flex min-w-0 items-center gap-2">{label}</span>;

  const check = (actionLabel: string, description: string, fn: (confirmed?: boolean) => void, action?: "rename") =>
    void inspectPropImpact(prop.id, action).then(
      (r) => {
        if (!r.ok) return say(r.error);
        if (r.data.total > 0) setPrompt({ actionLabel, description, impact: r.data, run: () => fn(true) });
        else fn();
      },
      () => say("Couldn't check what uses this property. Try again."),
    );
  const call = async (r: Promise<{ ok: boolean; error?: string }>) => {
    const x = await r;
    if (!x.ok) say(x.error ?? "That didn't save.");
  };
  const rename = () => {
    const n = name.trim();
    if (!n || n === prop.name) return;
    check("Rename property", `These show the name "${prop.name}" and will show "${n}" instead:`, () => (onLocal({ name: n }), void call(updateProp(prop.id, { name: n }))), "rename");
  };
  const close = (save: boolean) => (save && !cancelled.current && rename(), setOpen(false));
  const isTitle = Boolean(prop.config?.title);
  return (
    <>
      <RP.Root open={open} onOpenChange={(o) => (o ? startOpen() : close(true))}>
        <RP.Trigger title={prop.description ?? "Edit property"} className="-mx-1.5 flex h-7 min-w-0 items-center gap-2 rounded-sm px-1.5 text-left outline-none transition-colors hover:bg-hover focus-visible:outline-1 focus-visible:outline-(--accent-mark) data-[state=open]:bg-hover">
          {label}
        </RP.Trigger>
        <RP.Portal>
          <RP.Content align="start" sideOffset={2} collisionPadding={12} onEscapeKeyDown={() => (cancelled.current = true)} className={cx(popClass, "w-80! max-h-(--radix-popover-content-available-height) overflow-y-auto overscroll-contain")}>
            <PropNameField
              prop={prop}
              name={name}
              onName={setName}
              onEnter={() => close(true)}
              onEscape={() => ((cancelled.current = true), setOpen(false))}
              onIcon={(icon) => (onLocal({ config: { ...prop.config, icon: icon ?? undefined } }), void call(updateProp(prop.id, { icon })))}
            />
            <div className="flex flex-col border-t border-line pt-2">
              {isTitle ? null : (
                <button type="button" className={typeItem} aria-expanded={types} onClick={() => setTypes((x) => !x)}>
                  <IconChevronRight size={14} className={cx("transition-transform", types && "rotate-90")} />
                  <span className="text-ink-3">Type:</span> {TYPE_LABEL[prop.type]}
                  <span className="ml-auto text-xs text-ink-3">Change type</span>
                </button>
              )}
              {types ? (
                <div className="max-h-64 overflow-y-auto py-1">
                  <TypeGrid
                    list={TYPE_LIST}
                    current={prop.type}
                    onPick={(t: PropType) => {
                      setOpen(false);
                      if (t === prop.type) return;
                      check("Change property type", `Changing "${prop.name}" to ${TYPE_LABEL[t]} affects:`, (confirmed) => (onLocal({ type: t }), void call(changePropType(prop.id, t, confirmed))));
                    }}
                  />
                </div>
              ) : null}
              <button type="button" className={typeItem} onClick={() => (setOpen(false), setEditing(true))}>
                <IconPencil size={14} /> Edit property
              </button>
              {onHide ? (
                <button type="button" className={typeItem} onClick={() => (onHide(), setOpen(false))}>
                  <IconEyeOff size={14} /> Hide in this view
                </button>
              ) : null}
              {isTitle ? null : (
                <>
                  <button type="button" className={typeItem} onClick={() => (setOpen(false), void call(duplicateProp(prop.id)))}>
                    <IconCopy size={14} /> Duplicate
                  </button>
                  {confirmDelete ? (
                    <span className="flex items-center gap-2 px-2 pt-1">
                      <span className="flex-1 text-sm text-ink-2">Delete it and its values?</span>
                      <Button size="sm" variant="danger" onClick={() => (setOpen(false), onLocal("delete"), void call(deleteProp(prop.id)))}>Delete</Button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      className={dangerItem}
                      onClick={() =>
                        void inspectPropImpact(prop.id).then((r) => {
                          if (!r.ok) return say(r.error);
                          if (r.data.total > 0) (setOpen(false), setPrompt({ actionLabel: "Delete property", description: `Deleting "${prop.name}" affects these dependent items:`, impact: r.data, run: () => (onLocal("delete"), void call(deleteProp(prop.id, true))) }));
                          else setConfirmDelete(true);
                        })
                      }
                    >
                      <IconTrash size={14} /> Delete
                    </button>
                  )}
                </>
              )}
            </div>
          </RP.Content>
        </RP.Portal>
      </RP.Root>
      {editing ? <PropEditor prop={prop} open onOpenChange={setEditing} /> : null}
      <ImpactDialog prompt={prompt} onClose={() => setPrompt(null)} />
    </>
  );
}
