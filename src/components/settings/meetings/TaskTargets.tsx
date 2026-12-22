"use client";

/*
 * Settings ▸ Meetings ▸ Action-item destinations (docs/spec/7.3.md MT-11): the tables "Send to tasks" adds rows to,
 * how an action item fills their fields, and the firm default. Field pickers only offer columns of a type that
 * can hold the value (the server's mappingProblems rule); saved destinations show its warnings.
 */
import { useTranslations } from "next-intl";
import { DropdownMenu as DM } from "radix-ui";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition, type FormEvent } from "react";
import type { TaskFieldMap } from "@/server/db/schema";
import { deleteTaskTarget, saveTaskTarget, tableFields } from "@/server/meeting-actions";
import { listEditableTables } from "@/server/meeting-settings-actions";
import { itemClass, menuClass } from "@/components/database/AddMenu";
import { Button, IconButton } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Field, Input } from "@/components/ui/Input";
import { IconAtRisk, IconMore, IconPlus } from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";
import { Section, selectClass } from "../org/autosave";
import type { TargetRow } from "./MeetingSettings";
import { ItemMenu } from "@/components/ui/MenuAt";

type Col = { id: string; name: string; type: string; options: { id: string; name: string }[] };
type Key = "title" | "owner" | "due" | "detail" | "meeting_link";
/** What each item field can go into (src/server/meetings/summary.ts FIELD_TYPES). */
const FIELDS: [Key, string[]][] = [
  ["title", ["title", "text"]],
  ["owner", ["person"]],
  ["due", ["date"]],
  ["detail", ["text"]],
  ["meeting_link", ["url", "text"]],
];
const FIXED_TYPES = ["status", "select", "checkbox"];
export type Draft = { id?: string; name: string; tableId: string; fieldMap: TaskFieldMap; isDefault: boolean };

/**
 * The server decides who may change what (src/server/meetings/summary.ts listTaskTargets: anyone adds; the creator or an
 * owner/admin edits and removes; only owners/admins set the default). The flags come with every row; none means none.
 */
type Row = TargetRow;

export function TaskTargets({ targets, canSetDefault }: { targets: Row[]; canSetDefault: boolean }) {
  const t = useTranslations("settings.taskTargets");
  const router = useRouter();
  const [pending, start] = useTransition();
  const [editing, setEditing] = useState<Draft | null>(null);
  const [deleting, setDeleting] = useState<Row | null>(null);
  const [error, setError] = useState<string>();
  const act = (fn: () => Promise<{ ok: boolean; error?: string }>, after?: () => void) =>
    start(async () => {
      setError(undefined);
      const r = await fn();
      if (!r.ok) return setError(r.error);
      after?.();
      router.refresh();
    });
  const draftOf = (row: Row): Draft => ({ id: row.id, name: row.name, tableId: row.tableId, fieldMap: row.fieldMap, isDefault: row.isDefault });

  return (
    <Section title={t("actionItemDestinations")} hint={t("tablesThatSendTo")}>
      {error ? (
        <p role="alert" className="text-sm text-danger-ink">
          {error}
        </p>
      ) : null}
      {targets.length ? (
        <ul className="flex flex-col border-t border-line" aria-busy={pending || undefined}>
          {targets.map((row) => (
            <li key={row.id} className="flex items-start gap-3 border-b border-line py-2.5 text-sm">
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="flex min-w-0 items-center gap-2">
                  <span className="truncate font-medium text-ink">{row.name}</span>
                  {row.isDefault ? <span className="shrink-0 rounded-xs bg-accent-soft px-1.5 text-xs font-medium text-accent-text">{t("default")}</span> : null}
                </span>
                <span className="truncate text-ink-3">{t("addsRowsTo", { table: row.tableTitle || t("untitled") })}</span>
                {row.problems.map((p) => (
                  <span key={p} className="flex items-center gap-1 text-warning-ink">
                    <IconAtRisk size={14} aria-hidden /> {p}
                  </span>
                ))}
                {row.canAdd ? null : <span className="text-ink-3">{t("youCantAddRows")}</span>}
              </div>
              {!row.canManage ? null : (
                <ItemMenu item="li" trigger={<IconButton label={t("actionsFor", { name: row.name })} noTooltip size="sm" icon={<IconMore size={16} />} />} className={`${menuClass} shadow-md`}>
                      <DM.Item className={itemClass} disabled={!row.canAdd} onSelect={() => setEditing(draftOf(row))}>
                        {t("edit")}
                      </DM.Item>
                      {row.isDefault || !row.canSetDefault ? null : (
                        <DM.Item className={itemClass} disabled={!row.canAdd || row.problems.length > 0} onSelect={() => act(() => saveTaskTarget({ ...draftOf(row), isDefault: true }))}>
                          {t("makeDefault")}
                        </DM.Item>
                      )}
                      <DM.Separator className="my-1 h-px bg-line" />
                      <DM.Item className={cx(itemClass, "text-danger-ink data-[highlighted]:text-danger-ink")} onSelect={() => setDeleting(row)}>
                        {t("remove")}
                      </DM.Item>
                    </ItemMenu>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-ink-3">{t("noDestinationsYetAdd")}</p>
      )}
      <div>
        <Button icon={<IconPlus size={14} />} onClick={() => setEditing({ name: "", tableId: "", fieldMap: { title: "" }, isDefault: targets.length === 0 && canSetDefault })}>
          {t("addDestination")}
        </Button>
      </div>

      {editing ? <TargetDialog draft={editing} canSetDefault={editing.id ? Boolean(targets.find((row) => row.id === editing.id)?.canSetDefault) : canSetDefault} onClose={() => setEditing(null)} onSaved={() => (setEditing(null), router.refresh())} /> : null}
      {deleting ? (
        <Dialog
          open
          onOpenChange={(o) => !o && setDeleting(null)}
          title={t("removeName", { name: deleting.name })}
          description={t("tasksAlreadySentStay")}
          footer={
            <>
              <Button variant="ghost" onClick={() => setDeleting(null)}>
                {t("cancel")}
              </Button>
              <Button variant="danger" disabled={pending} onClick={() => act(() => deleteTaskTarget(deleting.id), () => setDeleting(null))}>
                {t("remove2")}
              </Button>
            </>
          }
        />
      ) : null}
    </Section>
  );
}

export function TargetDialog({ draft, canSetDefault, onClose, onSaved }: { draft: Draft; canSetDefault: boolean; onClose: () => void; onSaved: (id?: string) => void }) {
  const t = useTranslations("settings.taskTargets");
  const [d, setD] = useState(draft);
  const [tables, setTables] = useState<{ id: string; title: string; iconEmoji: string | null }[] | null>(null);
  const [cols, setCols] = useState<Col[] | null>(null);
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const map = d.fieldMap;
  const fixed = map.fixed?.[0];

  useEffect(() => {
    listEditableTables().then(setTables, () => setTables([]));
  }, []);
  useEffect(() => {
    if (!d.tableId) return;
    let live = true;
    tableFields(d.tableId).then((r) => {
      if (!live) return;
      if (r.ok) setCols(r.data);
      else (setCols([]), setError(r.error));
    });
    return () => {
      live = false;
    };
  }, [d.tableId]);

  const setMap = (patch: Partial<TaskFieldMap>) => setD((x) => ({ ...x, fieldMap: { ...x.fieldMap, ...patch } }));
  const pickTable = (tableId: string) => {
    const row = tables?.find((x) => x.id === tableId);
    setCols(null);
    setError(undefined);
    setD((x) => ({ ...x, tableId, name: x.name || row?.title || "", fieldMap: { title: "" } }));
  };
  const fixedCol = cols?.find((c) => c.id === fixed?.field_id);
  const unmapped = FIELDS.filter(([k]) => k !== "title" && !map[k]).map(([k]) => t(`field.${k}`));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!map.title) return setError(t("pickTheTitleField"));
    start(async () => {
      setError(undefined);
      const clean = Object.fromEntries(Object.entries(map).filter(([, v]) => v !== "" && v !== undefined)) as TaskFieldMap;
      const r = await saveTaskTarget({ ...d, name: d.name.trim(), fieldMap: clean });
      if (!r.ok) return setError(r.error);
      onSaved((r.data as { id?: string } | undefined)?.id);
    });
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={<span title={t("pickATableYou")}>{draft.id ? t("editName", { name: draft.name }) : t("addDestination")}</span>}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button type="submit" form="mtt-form" variant="primary" disabled={pending || !cols}>
            {pending ? t("saving") : t("save")}
          </Button>
        </>
      }
    >
      <form id="mtt-form" onSubmit={submit} className="flex max-h-[65dvh] min-w-0 flex-col gap-4 overflow-x-hidden overflow-y-auto px-0.5 pb-1">
        <Field label={t("table")}>
          {(f) => (
            <select {...f} required className={selectClass} value={d.tableId} disabled={!tables} onChange={(e) => pickTable(e.target.value)}>
              <option value="">{tables ? (tables.length ? t("pickATable") : t("noTables")) : t("loading")}</option>
              {/* The saved table, even if it isn't listed (e.g. its access changed). */}
              {d.tableId && tables && !tables.some((row) => row.id === d.tableId) ? <option value={d.tableId}>{draft.name}</option> : null}
              {tables?.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.iconEmoji ? `${row.iconEmoji} ` : ""}
                  {row.title}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label={t("name")} hint={t("howItShowsIn")}>
          {(f) => <Input {...f} required maxLength={60} value={d.name} onChange={(e) => setD((x) => ({ ...x, name: e.target.value }))} placeholder={t("tasks")} />}
        </Field>

        {d.tableId && !cols ? <p className="text-sm text-ink-3">{t("loadingTheTablesFields")}</p> : null}
        {cols ? (
          <fieldset className="flex flex-col gap-3">
            <legend className="mb-1.5 text-sm font-medium text-ink-2">{t("fields")}</legend>
            {FIELDS.map(([k, types]) => {
              const label = t(`field.${k}`);
              const options = cols.filter((c) => types.includes(c.type));
              const gone = map[k] && !cols.some((c) => c.id === map[k]);
              return (
                <Field key={k} label={label} error={gone ? t("fieldGone", { label }) : undefined}>
                  {(f) => (
                    <select {...f} required={k === "title"} className={selectClass} value={gone ? "" : (map[k] ?? "")} onChange={(e) => setMap({ [k]: e.target.value || undefined })}>
                      <option value="">{k === "title" ? t("pickAField") : options.length ? t("dontSend") : t("noFieldOfType")}</option>
                      {options.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  )}
                </Field>
              );
            })}
            <div className="grid gap-3 min-[640px]:grid-cols-2">
              <Field label={t("setAFieldOn")} hint={t("forExampleStatusTo")}>
                {(f) => (
                  <select {...f} className={selectClass} value={fixedCol ? fixed!.field_id : ""} onChange={(e) => setMap({ fixed: e.target.value ? [{ field_id: e.target.value, value: cols.find((c) => c.id === e.target.value)?.type === "checkbox" ? false : null }] : undefined })}>
                    <option value="">{t("nothing")}</option>
                    {cols
                      .filter((c) => FIXED_TYPES.includes(c.type))
                      .map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                  </select>
                )}
              </Field>
              {fixedCol ? (
                <Field label={t("columnIs", { name: fixedCol.name })}>
                  {(f) =>
                    fixedCol.type === "checkbox" ? (
                      <select {...f} className={selectClass} value={String(fixed!.value === true)} onChange={(e) => setMap({ fixed: [{ field_id: fixedCol.id, value: e.target.value === "true" }] })}>
                        <option value="false">{t("unticked")}</option>
                        <option value="true">{t("ticked")}</option>
                      </select>
                    ) : (
                      <select {...f} required className={selectClass} value={typeof fixed!.value === "string" ? fixed!.value : ""} onChange={(e) => setMap({ fixed: [{ field_id: fixedCol.id, value: e.target.value || null }] })}>
                        <option value="">{t("pickAValue")}</option>
                        {fixedCol.options.map((o) => (
                          <option key={o.id} value={o.id}>
                            {o.name}
                          </option>
                        ))}
                      </select>
                    )
                  }
                </Field>
              ) : null}
            </div>
            {unmapped.length ? <p className="text-sm text-ink-3">{t("wontBeSent", { fields: unmapped.join(", ") })}</p> : null}
          </fieldset>
        ) : null}

        {canSetDefault ? (
          <label className="flex items-center gap-2 text-sm text-ink">
            <input type="checkbox" checked={d.isDefault} onChange={(e) => setD((x) => ({ ...x, isDefault: e.target.checked }))} />
            {t("makeThisTheDefault")}
          </label>
        ) : null}
        {error ? (
          <p role="alert" className="text-sm text-danger-ink">
            {error}
          </p>
        ) : null}
      </form>
    </Dialog>
  );
}
