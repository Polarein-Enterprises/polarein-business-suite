"use client";

/*
 * Row templates (TB-9, package 3D): the "New ▾" menu lists a table's templates (RowTemplateItems), and
 * "Templates…" opens the manager (RowTemplatesDialog, mounted once per table page; opened with
 * openRowTemplates()). A template is a name plus default values; people and dates can default to "Me" and
 * "Today", resolved when the row is made. One template can be the default for each view (or for the table).
 */
import { useTranslations } from "next-intl";
import { DropdownMenu as DM } from "radix-ui";
import { useEffect, useState, useTransition } from "react";
import { deleteRowTemplate, listRowTemplates, saveRowTemplate, setDefaultRowTemplate, type RowTemplate } from "@/server/template-actions";
import { updateProp } from "@/server/database-actions";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Input";
import { cx } from "@/components/ui/cx";
import { IconDocument, IconPlus, IconTrash } from "@/components/ui/icons";
import { REGISTRY } from "@/lib/props/registry";
import { isToken, type Token } from "@/lib/row-templates";
import type { Prop } from "@/lib/props/types";
import { itemClass } from "./AddMenu";
import { Cell, type Person } from "./cells";
import { fieldClass } from "@/components/ui/Input";
import { checkClass, typeItem } from "./toolbar/styles";

const OPEN = "pbs:row-templates";
const CHANGED = "pbs:row-templates-changed";
export const openRowTemplates = () => window.dispatchEvent(new Event(OPEN));
const changed = () => window.dispatchEvent(new Event(CHANGED));

/**
 * The template the plain "New" button uses in this view: the view's spec default (defaultTemplateId), else a
 * template marked default for the view, else the table's. Same order as addRowFrom.
 */
const defaultFor = (list: RowTemplate[], viewId: string | null, viewDefaultId?: string | null) =>
  list.find((t) => viewDefaultId && t.id === viewDefaultId) ?? list.find((t) => t.isDefault && viewId && t.viewId === viewId) ?? list.find((t) => t.isDefault && !t.viewId);

function useTemplates(databaseId: string) {
  const [list, setList] = useState<RowTemplate[] | null>(null);
  useEffect(() => {
    let live = true;
    const load = () => void listRowTemplates(databaseId).then((l) => live && setList(l), () => live && setList([]));
    load();
    window.addEventListener(CHANGED, load);
    return () => {
      live = false;
      window.removeEventListener(CHANGED, load);
    };
  }, [databaseId]);
  return [list, setList] as const;
}

/** Items for the "New ▾" menu: each template, "Empty row" when a default is set, and "Templates…". */
export function RowTemplateItems({ databaseId, viewId, viewDefaultId, onNew, canManage = true }: { databaseId: string; viewId: string | null; viewDefaultId?: string | null; onNew: (templateId: string | null) => void; canManage?: boolean }) {
  const [list] = useTemplates(databaseId);
  const tr = useTranslations("database.rowTemplates");
  const def = list ? defaultFor(list, viewId, viewDefaultId) : undefined;
  return (
    <>
      {list?.length ? <DM.Label className="px-2.5 pt-1 pb-0.5 text-xs font-medium text-ink-3">{tr("templates")}</DM.Label> : null}
      {list?.map((t) => (
        <DM.Item key={t.id} className={itemClass} onSelect={() => onNew(t.id)}>
          <IconDocument size={15} /> <span className="flex-1 truncate">{t.name}</span>
          {t.id === def?.id ? <span className="text-xs text-ink-3">{tr("default")}</span> : null}
        </DM.Item>
      ))}
      {def ? (
        <DM.Item className={itemClass} onSelect={() => onNew(null)}>
          <IconPlus size={15} /> {tr("emptyRow")}
        </DM.Item>
      ) : null}
      {canManage ? (
        <DM.Item className={itemClass} onSelect={openRowTemplates}>
          <IconDocument size={15} /> {tr("templatesMore")}
        </DM.Item>
      ) : null}
      <DM.Separator className="my-1 h-px bg-line" />
    </>
  );
}

type Draft = { id?: string; name: string; defaults: Record<string, unknown> };

/** The template manager. Mount once per table page; it opens on openRowTemplates(). */
export function RowTemplatesDialog({
  databaseId,
  viewId,
  viewName,
  props,
  people,
  viewDefaultId,
  onViewDefault,
}: {
  databaseId: string;
  viewId: string | null;
  viewName: string;
  props: Prop[];
  people: Person[];
  /** The view's spec.defaultTemplateId (7.2.9), and how to change it (saves the view); absent when the view can't be saved. */
  viewDefaultId?: string | null;
  onViewDefault?: (templateId: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [list, setList] = useTemplates(databaseId);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [isDefault, setIsDefault] = useState(false);
  const [opts, setOpts] = useState<Record<string, Prop["options"]>>({});
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const tr = useTranslations("database.rowTemplates");
  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener(OPEN, show);
    return () => window.removeEventListener(OPEN, show);
  }, []);

  const fields = props.filter((p) => p.type !== "title" && REGISTRY[p.type]?.editable);
  const def = list ? defaultFor(list, viewId, viewDefaultId) : undefined;
  const edit = (t: RowTemplate | null) => {
    setError(null);
    setDraft(t ? { id: t.id, name: t.name, defaults: t.defaults } : { name: "", defaults: {} });
    setIsDefault(Boolean(t && t.id === def?.id && (t.viewId === viewId || !viewId)));
  };
  const setDefault = (key: string, v: unknown) =>
    setDraft((d) => {
      if (!d) return d;
      const defaults = { ...d.defaults };
      if (v === null || v === undefined) delete defaults[key];
      else defaults[key] = v;
      return { ...d, defaults };
    });
  const save = () =>
    draft &&
    start(async () => {
      const r = await saveRowTemplate(databaseId, draft);
      if (!r.ok) return setError(r.error);
      const wasDefault = draft.id && draft.id === def?.id;
      if (viewId && onViewDefault) {
        if (isDefault && !wasDefault) onViewDefault(r.data);
        if (!isDefault && wasDefault) {
          if (viewDefaultId === draft.id) onViewDefault(null);
          else await setDefaultRowTemplate(databaseId, null, def?.viewId ?? null);
        }
      } else {
        if (isDefault && !wasDefault) await setDefaultRowTemplate(databaseId, r.data, viewId);
        if (!isDefault && wasDefault) await setDefaultRowTemplate(databaseId, null, def?.viewId ?? null);
      }
      setDraft(null);
      changed();
    });
  const remove = (id: string) =>
    start(async () => {
      const r = await deleteRowTemplate(id);
      if (!r.ok) return setError(r.error);
      setList((l) => l?.filter((t) => t.id !== id) ?? l);
      setDraft(null);
      changed();
    });

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => (setOpen(o), o || setDraft(null))}
      title={draft ? (draft.id ? tr("edit") : tr("new")) : tr("title")}
      description={draft ? tr("draftDescription") : tr("listDescription")}
      footer={
        draft ? (
          <>
            {draft.id ? (
              <Button variant="ghost" icon={<IconTrash size={14} />} onClick={() => remove(draft.id!)} disabled={pending} className="mr-auto text-danger-ink! hover:bg-danger-soft!">
                {tr("delete")}
              </Button>
            ) : null}
            <Button variant="ghost" onClick={() => setDraft(null)}>
              {tr("back")}
            </Button>
            <Button variant="primary" onClick={save} disabled={pending || !draft.name.trim()}>
              {tr("save")}
            </Button>
          </>
        ) : null
      }
    >
      {draft ? (
        <form className="flex flex-col gap-4" onSubmit={(e) => (e.preventDefault(), save())}>
          <Input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} maxLength={100} placeholder={tr("namePlaceholder")} aria-label={tr("name")} autoFocus />
          <div className="flex max-h-[50dvh] flex-col overflow-y-auto">
            {fields.map((p) => {
              const v = draft.defaults[p.id];
              const token = isToken(v) ? v.token : null;
              const prop = { ...p, options: opts[p.id] ?? p.options };
              return (
                <div key={p.id} className="grid min-h-9 grid-cols-[9rem_1fr_auto] items-center gap-2 border-b border-(--row-line)">
                  <span className="truncate text-sm text-ink-3">{p.name}</span>
                  <div className={cx("min-w-0", token && "pointer-events-none opacity-45")}>
                    <Cell
                      prop={prop}
                      value={token ? null : (v ?? null)}
                      people={people}
                      label={tr("defaultValue", { name: p.name })}
                      onChange={(x) => setDefault(p.id, x)}
                      onOptions={async (options) => {
                        setOpts((o) => ({ ...o, [p.id]: options }));
                        return updateProp(p.id, { options });
                      }}
                    />
                  </div>
                  {p.type === "person" ? (
                    <label className="flex items-center gap-1.5 pr-1 text-sm text-ink-2">
                      <input type="checkbox" className={checkClass} checked={token === "me"} onChange={(e) => setDefault(p.id, e.target.checked ? { token: "me" } : null)} />
                      {tr("me")}
                    </label>
                  ) : p.type === "date" ? (
                    <DateToken name={p.name} value={isToken(v) ? v : null} onChange={(x) => setDefault(p.id, x)} />
                  ) : (
                    <span />
                  )}
                </div>
              );
            })}
          </div>
          <label className="flex items-center gap-2 text-base text-ink-2">
            <input type="checkbox" className={checkClass} checked={isDefault} onChange={(e) => setIsDefault(e.target.checked)} />
            {tr("defaultFor", { kind: viewId ? "view" : "table", view: viewName })} <span className="text-sm text-ink-3">{tr("newButtonUses")}</span>
          </label>
          {error ? <p role="alert" className="text-sm text-danger-ink">{error}</p> : null}
          <button type="submit" hidden />
        </form>
      ) : (
        <div className="flex flex-col">
          {list?.length === 0 ? <p className="pb-2 text-sm text-ink-3">{tr("none")}</p> : null}
          {list?.map((t) => (
            <div key={t.id} className="group flex items-center">
              <button type="button" className={cx(typeItem, "min-w-0 flex-1")} onClick={() => edit(t)}>
                <IconDocument size={14} /> <span className="flex-1 truncate">{t.name}</span>
                {t.id === def?.id ? <span className="text-xs text-ink-3">{tr("default")}</span> : null}
                <span className="num text-xs text-ink-3">{tr("values", { count: String(Object.keys(t.defaults).length) })}</span>
              </button>
              {viewId && onViewDefault && t.id !== def?.id ? (
                <button
                  type="button"
                  onClick={() => onViewDefault(t.id)}
                  className="h-7 shrink-0 rounded-sm px-2 text-xs text-ink-3 opacity-0 group-hover:opacity-100 hover:bg-hover hover:text-ink focus-visible:opacity-100 pointer-coarse:opacity-100"
                >
                  {tr("setDefault")}
                </button>
              ) : null}
            </div>
          ))}
          <button type="button" className={cx(typeItem, "mt-1")} onClick={() => edit(null)}>
            <IconPlus size={14} /> {tr("new")}
          </button>
        </div>
      )}
    </Dialog>
  );
}

/** A date column's default that moves with the day the row is made (TB-9), or a fixed value from the cell beside it. */
function DateToken({ name, value, onChange }: { name: string; value: Token | null; onChange: (v: Token | null) => void }) {
  const tr = useTranslations("database.rowTemplates");
  const kind = value ? (value.offset_days !== undefined ? "plus" : value.token) : "";
  const pick = (k: string) => onChange(!k ? null : k === "plus" ? { token: "today", offset_days: 7 } : { token: k as Token["token"] });
  return (
    <span className="flex items-center gap-1.5 pr-1">
      <select aria-label={tr("dateDefault", { name })} value={kind} onChange={(e) => pick(e.target.value)} className={cx(fieldClass, "h-8 border-line-input px-1.5 text-sm")}>
        <option value="">{tr("fixed")}</option>
        <option value="today">{tr("today")}</option>
        <option value="plus">{tr("todayPlus")}</option>
        <option value="now">{tr("now")}</option>
        <option value="start_of_month">{tr("startOfMonth")}</option>
      </select>
      {kind === "plus" ? (
        <input type="number" aria-label={tr("days", { name })} value={value!.offset_days} min={-3650} max={3650} onChange={(e) => onChange({ token: "today", offset_days: Math.trunc(Number(e.target.value) || 0) })} className={cx(fieldClass, "h-8 w-16 border-line-input px-1.5 text-sm")} />
      ) : null}
    </span>
  );
}
