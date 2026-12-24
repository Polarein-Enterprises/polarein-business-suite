"use client";

/*
 * A property's label wherever it shows (row page, side / centre peek, table header, board and list cards): its icon
 * (config.icon, else the type's own) and name. For someone who can edit the table, PropLabelMenu makes it a button
 * that opens the property menu: rename (Enter saves, Esc cancels), icon, type, Edit property, Hide, Duplicate, Delete.
 * Everyone else gets plain text. The server enforces the same rule (src/server/prop-access.ts).
 */
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Popover as RP } from "radix-ui";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { IconPicker } from "@/components/ui/IconPicker";
import { Input } from "@/components/ui/Input";
import { TeamspaceIcon } from "@/components/ui/TeamspaceIcon";
import { cx } from "@/components/ui/cx";
import { IconChevronRight, IconCopy, IconEyeOff, IconPencil, IconTrash } from "@/components/ui/icons";
import { ApiTokenNotice } from "./ApiTokenNotice";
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

/** What hovering a column's name shows: its description and, for a formula, what it calculates. */
export const propHint = (prop: Pick<AnyProp, "type" | "config" | "description">) => [prop.description, prop.type === "formula" && prop.config?.formula?.text?.trim() ? `= ${prop.config.formula.text.trim()}` : null].filter(Boolean).join("\n") || undefined;

/* A property just added asks to be named: the menu for that id opens with its name selected (even if it mounts a moment later).
   `kind` says whose menu: the table header's ("column") or the row page / peek label's ("label"), which can be on screen together. */
type RenameKind = "column" | "label";
let pendingRename: { id: string; kind: RenameKind } | null = null;
export function requestRename(propId: string, kind: RenameKind = "column") {
  pendingRename = { id: propId, kind };
  window.dispatchEvent(new CustomEvent("pbs:col-action", { detail: { propId, action: "rename", kind } }));
}
export const takePendingRename = (propId: string, kind: RenameKind) => (pendingRename?.id === propId && pendingRename.kind === kind ? ((pendingRename = null), true) : false);

/*
 * A column just added is on screen under a temporary id ("new-…") before the server answers. Its name menu opens at once
 * (so typing isn't lost), and when the real column replaces it, the menu remounts: `carryRename` hands the typed name (and
 * whether it was already confirmed) to the real column's menu, which `takeCarry`s it.
 */
export const isOptimisticId = (id: string) => id.startsWith("new-");
let carry: { name: string; commit: boolean; kind: RenameKind; at: number } | null = null;
export const carryRename = (name: string, commit: boolean, kind: RenameKind) => void (carry = { name, commit, kind, at: Date.now() });
export function takeCarry(kind: RenameKind) {
  if (carry?.kind !== kind) return null; // the table header's menu and a peek's label menu can both be on screen
  const c = Date.now() - carry.at < 15_000 ? carry : null;
  carry = null;
  return c;
}

/** Name field, icon button and name chips: the top of every property menu. */
export function PropNameField({ prop, name, onName, onEnter, onEscape, onIcon, trailing }: { prop: AnyProp; name: string; onName: (s: string) => void; onEnter: () => void; onEscape: () => void; onIcon: (icon: string | null) => void; trailing?: ReactNode }) {
  const ref = useRef<HTMLInputElement>(null);
  const t = useTranslations("database.propLabel");
  // Untouched name: select it so typing replaces it. A carried, half-typed name: caret at the end.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    if (name === prop.name) el.select();
    else el.setSelectionRange(el.value.length, el.value.length);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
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
            <button type="button" aria-label={t("propertyIcon")} title={t("changeIcon")} className="grid size-9 shrink-0 place-items-center rounded-sm border border-line-input transition-colors hover:bg-hover">
              <PropGlyph prop={prop} size={16} className="text-ink-2" />
            </button>
          }
        />
        <Input ref={ref} value={name} onChange={(e) => onName(e.target.value)} onKeyDown={onKeyDown} maxLength={100} aria-label={t("propertyName")} autoFocus />
        {trailing}
      </div>
      {chips.length ? (
        <div className="flex flex-wrap gap-1" aria-label={t("suggestions")}>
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

const ACTION_KEY: Record<string, string> = { "Rename property": "action.rename", "Change property type": "action.changeType", "Delete property": "action.delete" };

export type ImpactPrompt = { actionLabel: string; description: string; impact: PropImpact; run: (token?: string) => void; to?: PropType; changed?: boolean };
export function ImpactDialog({ prompt: given, onClose }: { prompt: ImpactPrompt | null; onClose: () => void }) {
  const t = useTranslations("database.propLabel");
  const { prompt, confirm } = useFreshImpact(given, onClose);
  const action = prompt ? t(ACTION_KEY[prompt.actionLabel]) : null;
  // TB-13: a delete that affects more than 10 items asks for the word first.
  const [typed, setTyped] = useState("");
  const [typedFor, setTypedFor] = useState(given);
  if (typedFor !== given) { setTypedFor(given); setTyped(""); }
  const word = t("confirmWord");
  const held = Boolean(prompt?.actionLabel.startsWith("Delete") && prompt.impact.total > 10 && typed.trim().toLowerCase() !== word.toLowerCase());
  return (
    <Dialog open={Boolean(prompt)} onOpenChange={(o) => !o && onClose()} title={action ?? t("dependents")} description={prompt?.description}>
      {prompt ? (
        <div className="flex flex-col gap-3">
          <ul className="list-disc pl-5 text-sm text-ink-2">
            {(prompt.actionLabel.startsWith("Rename") ? renameNoticeLines : impactSummaryLines)(prompt.impact).map((l) => (
              <li key={l}>{l}</li>
            ))}
            <ApiTokenNotice impact={prompt.impact} />
          </ul>
          {prompt.changed ? <p role="alert" className="text-sm text-danger-ink">{t("changedMeanwhile")}</p> : null}
          {prompt.actionLabel.startsWith("Delete") && prompt.impact.total > 10 ? (
            <label className="flex flex-col gap-1 text-sm text-ink-2">
              {t("typeToConfirm", { word })}
              <input className="rounded-md border border-line bg-transparent px-2 py-1 text-ink" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
            </label>
          ) : null}
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="ghost" onClick={onClose}>{t("cancel")}</Button>
            <Button disabled={held} variant={prompt.actionLabel.startsWith("Delete") ? "danger" : "primary"} onClick={() => void confirm()}>{action}</Button>
          </div>
        </div>
      ) : null}
    </Dialog>
  );
}

/**
 * TB-13: on confirm the preview is read again. If it no longer matches what was shown, the new one is shown instead;
 * else the change is sent with its token, which the server checks once more.
 */
export function useFreshImpact<P extends { impact: PropImpact; run: (token?: string) => void; to?: PropType; changed?: boolean }>(given: P | null, onClose: () => void) {
  const [fresh, setFresh] = useState<{ of: P; impact: PropImpact } | null>(null);
  const prompt = given && fresh?.of === given ? { ...given, impact: fresh.impact, changed: true } : given;
  const confirm = async () => {
    if (!given || !prompt) return;
    const { token } = prompt.impact;
    // A rename's notice carries no token.
    if (token) {
      const now = await inspectPropImpact(prompt.impact.propId, undefined, given.to);
      if (now.ok && now.data.token !== token) return setFresh({ of: given, impact: now.data });
    }
    given.run(token);
    onClose();
  };
  return { prompt, confirm };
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
  const t = useTranslations("database.propLabel");
  const tt = useTranslations("database.propType");
  const tc = useTranslations("database.cells");
  const live = useRef({ open: false, name: prop.name });
  live.current = { open, name };
  const label = (
    <>
      <PropGlyph prop={prop} />
      <span className="truncate">{prop.name}</span>
    </>
  );
  const startOpen = () => (setName(prop.name), setTypes(false), setConfirmDelete(false), (cancelled.current = false), setOpen(true));
  useEffect(() => {
    if (!canEdit) return;
    if (takePendingRename(prop.id, "label")) startOpen();
    const c = isOptimisticId(prop.id) ? null : takeCarry("label");
    if (c?.commit) check("Rename property", t("renameShows", { old: prop.name, new: c.name }), () => (onLocal({ name: c.name }), void call(updateProp(prop.id, { name: c.name }))), "rename");
    else if (c) (startOpen(), setName(c.name));
    const h = (e: Event) => {
      const d = (e as CustomEvent<{ propId: string; action: string; kind?: string }>).detail;
      if (d.propId !== prop.id) return;
      if (d.action === "rename" && d.kind === "label") startOpen();
      // "Edit formula" from a cell. The first menu to answer takes it (the table header and a peek's label can both be on screen).
      if ((d.action === "edit" || d.action === "can-edit") && !e.defaultPrevented) (e.preventDefault(), d.action === "edit" && setEditing(true));
    };
    window.addEventListener("pbs:col-action", h);
    return () => {
      window.removeEventListener("pbs:col-action", h);
      if (isOptimisticId(prop.id) && live.current.open) carryRename(live.current.name, false, "label"); // replaced by the real one while naming
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prop.id, canEdit]);
  if (!canEdit) return <span className="flex min-w-0 items-center gap-2" title={propHint(prop)}>{label}</span>;

  const check = (actionLabel: string, description: string, fn: (confirmed?: string) => void, action?: "rename", to?: PropType) =>
    void inspectPropImpact(prop.id, action, to).then(
      (r) => {
        if (!r.ok) return say(r.error);
        const impact = action ? { ...r.data, token: undefined } : r.data;
        if (impact.total > 0 || impact.lost) setPrompt({ actionLabel, description, impact, to, run: fn });
        else fn(impact.token);
      },
      () => say(t("checkFailed")),
    );
  const call = async (r: Promise<{ ok: boolean; error?: string }>) => {
    const x = await r;
    if (!x.ok) say(x.error ?? t("saveFailed"));
  };
  const rename = () => {
    const n = name.trim();
    if (!n || n === prop.name) return;
    if (isOptimisticId(prop.id)) return carryRename(n, true, "label"); // not saved yet: the real column applies it
    check("Rename property", t("renameShows", { old: prop.name, new: n }), () => (onLocal({ name: n }), void call(updateProp(prop.id, { name: n }))), "rename");
  };
  const close = (save: boolean) => (save && !cancelled.current && rename(), setOpen(false));
  const isTitle = Boolean(prop.config?.title);
  return (
    <>
      <RP.Root open={open} onOpenChange={(o) => (o ? startOpen() : close(true))}>
        <RP.Trigger title={propHint(prop) ?? t("editProperty")} onContextMenu={(e) => (e.preventDefault(), startOpen())} className="-mx-1.5 flex h-7 min-w-0 items-center gap-2 rounded-sm px-1.5 text-left outline-none transition-colors hover:bg-hover focus-visible:outline-1 focus-visible:outline-(--accent-mark) data-[state=open]:bg-hover">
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
                  <span className="text-ink-3">{t("type")}</span> {tt(prop.type)}
                  <span className="ml-auto text-xs text-ink-3">{t("changeType")}</span>
                </button>
              )}
              {types ? (
                <div className="max-h-64 overflow-y-auto py-1">
                  <TypeGrid
                    list={TYPE_LIST.filter((t) => t !== "relation")} /* TB-13: no conversion to or from a relation; add one with Add column */
                    current={prop.type}
                    onPick={(type: PropType) => {
                      setOpen(false);
                      if (type === prop.type) return;
                      check("Change property type", t("changing", { name: prop.name, type: tt(type) }), (token) => (onLocal({ type }), void call(changePropType(prop.id, type, token))), undefined, type);
                    }}
                  />
                </div>
              ) : null}
              <button type="button" className={typeItem} onClick={() => (setOpen(false), setEditing(true))}>
                <IconPencil size={14} /> {prop.type === "relation" ? t("editRelation") : prop.type === "formula" ? tc("editFormula") : t("editProperty")}
              </button>
              {onHide ? (
                <button type="button" className={typeItem} onClick={() => (onHide(), setOpen(false))}>
                  <IconEyeOff size={14} /> {t("hide")}
                </button>
              ) : null}
              {isTitle ? null : (
                <>
                  <button type="button" className={typeItem} onClick={() => (setOpen(false), void call(duplicateProp(prop.id)))}>
                    <IconCopy size={14} /> {t("duplicate")}
                  </button>
                  {confirmDelete ? (
                    <span className="flex items-center gap-2 px-2 pt-1">
                      <span className="flex-1 text-sm text-ink-2">{t("deleteValues")}</span>
                      <Button size="sm" variant="danger" onClick={() => (setOpen(false), onLocal("delete"), void call(deleteProp(prop.id)))}>{t("delete")}</Button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      className={dangerItem}
                      onClick={() =>
                        void inspectPropImpact(prop.id).then((r) => {
                          if (!r.ok) return say(r.error);
                          if (r.data.total > 0) (setOpen(false), setPrompt({ actionLabel: "Delete property", description: t("deleting", { name: prop.name }), impact: r.data, run: (token) => (onLocal("delete"), void call(deleteProp(prop.id, token))) }));
                          else setConfirmDelete(true);
                        })
                      }
                    >
                      <IconTrash size={14} /> {t("delete")}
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
