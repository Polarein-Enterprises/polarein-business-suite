"use client";

/*
 * 7.2.11 Table Forms builder: create multiple forms per table, toggle required & hidden pre-filled fields,
 * customize thank-you text, and copy public `/f/[token]` share links.
 */
import { useTranslations } from "next-intl";
import { useEffect, useState, useTransition } from "react";
import { createDatabaseForm, deleteDatabaseForm, formChoices, listDatabaseForms, regenerateFormToken, updateDatabaseForm, type DatabaseForm } from "@/server/form-actions";
import { Button, IconButton } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Segmented } from "@/components/ui/Segmented";
import { cx } from "@/components/ui/cx";
import { checkClass, inputClass, moveItem, selectClass } from "./toolbar/styles";
import { IconCheck, IconCopy, IconDocument, IconPlus, IconRefresh, IconTrash } from "@/components/ui/icons";
import { isFormEligibleProp, optionValue, type FormFieldConfig } from "@/lib/forms";
import type { Prop } from "@/lib/props/types";
import { useCopy } from "@/lib/use-copy";

const toLocalInput = (iso: string) => {
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};

function Field({ id, label, children }: { id: string; label: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-1.5">
      <label htmlFor={id} className="text-xs font-medium text-ink-3">{label}</label>
      {children}
    </div>
  );
}

function PeoplePick({ label, people, value, onChange, disabled, max }: { label: string; people: { id: string; name: string }[]; value: string[]; onChange: (v: string[]) => void; disabled: boolean; max: number }) {
  return (
    <div className="grid gap-1.5">
      <span className="text-xs font-medium text-ink-3">{label} ({value.length}/{max})</span>
      <div role="group" aria-label={label} className="flex flex-wrap gap-1">
        {people.map((u) => {
          const on = value.includes(u.id);
          return (
            <button
              key={u.id}
              type="button"
              disabled={disabled || (!on && value.length >= max)}
              aria-pressed={on}
              onClick={() => onChange(on ? value.filter((x) => x !== u.id) : [...value, u.id])}
              className={cx("h-7 rounded-sm border px-2 text-sm font-medium transition-colors disabled:opacity-45", on ? "border-accent bg-accent-soft text-ink" : "border-line-strong bg-surface-raised text-ink-2 shadow-xs hover:bg-hover hover:text-ink")}
            >
              {u.name}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function FormsDialog({
  databaseId,
  props,
  readOnly: notEditor,
}: {
  databaseId: string;
  props: Prop[];
  readOnly: boolean;
}) {
  const copy = useCopy();
  const t = useTranslations("database.forms");
  const [open, setOpen] = useState(false);
  const [forms, setForms] = useState<DatabaseForm[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [pending, start] = useTransition();
  // Changing forms needs Full access on the table (src/server/form-actions.ts); editors see them read-only.
  const [canManage, setCanManage] = useState(false);
  const [restricted, setRestricted] = useState(false);
  const readOnly = notEditor || !canManage;
  const [choices, setChoices] = useState<{ people: { id: string; name: string }[]; templates: { id: string; name: string }[] }>({ people: [], templates: [] });
  const [dragId, setDragId] = useState<string | null>(null);
  const [note, setNote] = useState("");

  const load = () => {
    void listDatabaseForms(databaseId).then((r) => {
      if (!r.ok) return;
      const list = r.data.forms;
      setForms(list);
      setCanManage(r.data.canManage);
      setRestricted(r.data.restricted);
      if (r.data.canManage) void formChoices(databaseId).then((c) => c.ok && setChoices(c.data));
      setSelectedId((prev) => (prev && list.some((f) => f.id === prev) ? prev : list[0]?.id ?? null));
    });
  };

  // The new-item chooser's "Form" lands on /p/<id>?forms: open straight into the builder.
  useEffect(() => {
    if (new URLSearchParams(location.search).has("forms")) setOpen(true);
  }, []);
  useEffect(() => {
    if (open) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, databaseId]);

  const active = forms.find((f) => f.id === selectedId) ?? null;
  const access = active?.access ?? "public";
  const eligibleProps = props.filter((p) => isFormEligibleProp(p, access));
  // Asked questions first, in form order (drag to change it); the rest below.
  const orderedProps = active
    ? [...active.fields.map((f) => eligibleProps.find((p) => p.id === f.propId)).filter((p): p is Prop => Boolean(p)), ...eligibleProps.filter((p) => !active.fields.some((f) => f.propId === p.id))]
    : [];

  const patchLocal = (id: string, patch: Partial<DatabaseForm>) => {
    setNote("");
    setForms((prev) => prev.map((f) => (f.id === id ? { ...f, ...patch } : f)));
  };

  const saveForm = (f: DatabaseForm) => {
    start(async () => {
      const r = await updateDatabaseForm(f.id, {
        title: f.title,
        description: f.description,
        thankYou: f.thankYou,
        fields: f.fields,
        notifyOwners: f.notifyOwners,
        name: f.name,
        status: f.status,
        access: f.access,
        submitLabel: f.submitLabel,
        redirectUrl: f.redirectUrl || null,
        acceptUntil: f.acceptUntil,
        maxSubmissions: f.maxSubmissions,
        rowTemplateId: f.rowTemplateId,
        notifyUserIds: f.notifyUserIds,
        chosenUserIds: f.chosenUserIds,
        opensAt: f.opensAt,
        opensRepeat: f.opensAt ? f.opensRepeat : null,
      }).catch(() => ({ ok: false as const, error: t("couldntSave") }));
      setNote(r.ok ? "Saved" : r.error);
      if (r.ok) setTimeout(() => setNote(""), 2500);
    });
  };

  const createNew = () => {
    start(async () => {
      const r = await createDatabaseForm(databaseId);
      if (!r.ok) return alert(r.error);
      setForms((prev) => [...prev, r.data]);
      setSelectedId(r.data.id);
    });
  };

  const remove = (f: DatabaseForm) => {
    if (!confirm(t("confirmDelete", { name: f.name }))) return;
    const id = f.id;
    start(async () => {
      const r = await deleteDatabaseForm(id);
      if (!r.ok) return alert(r.error);
      const rest = forms.filter((f) => f.id !== id);
      setForms(rest);
      setSelectedId(rest[0]?.id ?? null);
    });
  };

  const regenerate = (f: DatabaseForm) => {
    if (!confirm(t("confirmLink"))) return;
    start(async () => {
      const r = await regenerateFormToken(f.id);
      if (!r.ok) return alert(r.error);
      patchLocal(f.id, { token: r.data });
    });
  };

  const copyShareUrl = (token: string) => {
    const url = `${window.location.origin}/f/${token}`;
    void copy(url).then((ok) => {
      if (!ok) return;
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    });
  };

  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      trigger={
        <Button size="sm" variant="ghost" icon={<IconDocument size={14} />}>
          {t("trigger")}
        </Button>
      }
      title={t("title")}
    >
      <div className="flex flex-col gap-3">
        {restricted ? (
          <p role="note" className="rounded-sm bg-warning-soft px-3 py-2 text-sm text-warning-ink">
            {t("restricted")}
          </p>
        ) : null}
        {!notEditor && !canManage ? <p className="text-sm text-ink-3">{t("fullAccessOnly")}</p> : null}
        <div className="flex min-w-0 flex-wrap items-center gap-1 border-b border-line">
          {forms.map((f) => (
            <button
              key={f.id}
              type="button"
              aria-pressed={f.id === active?.id}
              onClick={() => setSelectedId(f.id)}
              className={cx(
                "-mb-px h-9 max-w-48 truncate border-b-2 px-2 text-sm font-medium transition-colors",
                f.id === active?.id ? "border-accent text-ink" : "border-transparent text-ink-3 hover:text-ink",
              )}
            >
              {f.name || t("untitled")}
            </button>
          ))}
          {!readOnly && active ? (
            <Button size="sm" variant="ghost" icon={<IconPlus size={13} />} disabled={pending} onClick={createNew} className="mb-1">
              {t("new")}
            </Button>
          ) : null}
        </div>

        {!active ? (
          <div className="flex flex-col items-start gap-3 py-4">
            <p className="text-sm text-ink-3">{t("empty")}</p>
            {!readOnly ? (
              <Button variant="primary" icon={<IconPlus size={14} />} disabled={pending} onClick={createNew}>
                {t("new")}
              </Button>
            ) : null}
          </div>
        ) : (
          <div className="flex max-h-[60dvh] flex-col gap-4 overflow-y-auto pr-1">
            {active.token ? <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-sm bg-surface px-3 py-2 text-sm">
              <a href={`/f/${active.token}`} target="_blank" rel="noreferrer" className="num min-w-0 truncate text-ink-2 hover:text-ink hover:underline">
                /f/{active.token}
              </a>
              <div className="flex items-center gap-1">
                <Button size="sm" onClick={() => copyShareUrl(active.token)} icon={copied ? <IconCheck size={13} className="text-success-ink" /> : <IconCopy size={13} />}>
                  {copied ? t("copied") : t("copy")}
                </Button>
                {!readOnly ? (
                  <>
                    <Button size="sm" variant="ghost" disabled={pending} onClick={() => regenerate(active)} icon={<IconRefresh size={13} />}>
                      {t("newLink")}
                    </Button>
                    <IconButton label={t("delete")} size="sm" disabled={pending} onClick={() => remove(active)} icon={<IconTrash size={14} />} className="text-ink-3 hover:bg-danger-soft hover:text-danger-ink" />
                  </>
                ) : null}
              </div>
            </div> : null}

            <div className="grid gap-3">
              <Field id="fb-name" label={t("name")}><input id="fb-name" maxLength={80} disabled={readOnly} value={active.name} onChange={(e) => patchLocal(active.id, { name: e.target.value })} className={inputClass} /></Field>
              <Field id="fb-title" label={t("heading")}><input id="fb-title" maxLength={120} disabled={readOnly} value={active.title} onChange={(e) => patchLocal(active.id, { title: e.target.value })} className={inputClass} /></Field>
              <Field id="fb-desc" label={t("intro")}><textarea id="fb-desc" rows={2} maxLength={2000} disabled={readOnly} value={active.description ?? ""} onChange={(e) => patchLocal(active.id, { description: e.target.value || null })} className={cx(inputClass, "h-auto py-1.5")} /></Field>
              <div className="grid grid-cols-2 gap-3">
                <Field id="fb-btn" label={t("buttonText")}><input id="fb-btn" maxLength={30} disabled={readOnly} value={active.submitLabel} onChange={(e) => patchLocal(active.id, { submitLabel: e.target.value })} className={inputClass} /></Field>
                <Field id="fb-redirect" label={t("redirect")}><input id="fb-redirect" type="url" disabled={readOnly} placeholder="https://" value={active.redirectUrl ?? ""} onChange={(e) => patchLocal(active.id, { redirectUrl: e.target.value || null })} className={inputClass} /></Field>
              </div>
              <Field id="fb-thanks" label={t("thanks")}><input id="fb-thanks" maxLength={500} disabled={readOnly} value={active.thankYou} onChange={(e) => patchLocal(active.id, { thankYou: e.target.value })} className={inputClass} /></Field>
            </div>

            <div className="grid gap-3 border-t border-line pt-3">
              <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-ink-2">
                <Segmented label={t("status")} value={active.status} onChange={(status) => patchLocal(active.id, { status })} options={[{ value: "draft", label: t("draft"), disabled: readOnly }, { value: "open", label: t("open"), disabled: readOnly }, { value: "closed", label: t("closed"), disabled: readOnly }]} />
                {active.status === "open" && active.maxSubmissions !== null && active.submissionsCount >= active.maxSubmissions ? (
                  <span className="text-sm text-warning-ink">{t("closedLimit")}</span>
                ) : active.status === "open" && active.acceptUntil && new Date(active.acceptUntil) <= new Date() ? (
                  <span className="text-sm text-warning-ink">{t("closedDate")}</span>
                ) : null}
                <Segmented
                  label={t("access")}
                  value={active.access}
                  onChange={(a) => patchLocal(active.id, { access: a })}
                  options={[{ value: "members", label: t("members"), disabled: readOnly }, { value: "chosen", label: t("chosen"), disabled: readOnly }, { value: "public", label: t("public"), disabled: readOnly }]}
                />
              </div>
              {active.access === "chosen" ? <PeoplePick label={t("chosen")} people={choices.people} value={active.chosenUserIds} onChange={(v) => patchLocal(active.id, { chosenUserIds: v })} disabled={readOnly} max={100} /> : null}
              <div className="grid grid-cols-2 gap-3">
                <Field id="fb-opens" label={t("opens")}>
                  <input id="fb-opens" type="datetime-local" disabled={readOnly} value={active.opensAt ? toLocalInput(active.opensAt) : ""} onChange={(e) => patchLocal(active.id, e.target.value ? { opensAt: new Date(e.target.value).toISOString() } : { opensAt: null, opensRepeat: null })} className={inputClass} />
                </Field>
                <Field id="fb-repeat" label={t("repeat")}>
                  <select id="fb-repeat" disabled={readOnly || !active.opensAt} value={active.opensRepeat ?? ""} onChange={(e) => patchLocal(active.id, { opensRepeat: (e.target.value || null) as DatabaseForm["opensRepeat"] })} className={selectClass}>
                    <option value="">{t("never")}</option>
                    <option value="daily">{t("daily")}</option>
                    <option value="weekly">{t("weekly")}</option>
                    <option value="monthly">{t("monthly")}</option>
                  </select>
                </Field>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <Field id="fb-until" label={t("closeOn")}>
                  <input id="fb-until" type="datetime-local" disabled={readOnly} value={active.acceptUntil ? toLocalInput(active.acceptUntil) : ""} onChange={(e) => patchLocal(active.id, { acceptUntil: e.target.value ? new Date(e.target.value).toISOString() : null })} className={inputClass} />
                </Field>
                <Field id="fb-max" label={t("closeAfter")}>
                  <input id="fb-max" type="number" min={1} disabled={readOnly} value={active.maxSubmissions ?? ""} onChange={(e) => patchLocal(active.id, { maxSubmissions: e.target.value ? Math.max(1, Math.floor(Number(e.target.value))) : null })} className={inputClass} />
                </Field>
              </div>
              <Field id="fb-template" label={t("template")}>
                <select id="fb-template" disabled={readOnly} value={active.rowTemplateId ?? ""} onChange={(e) => patchLocal(active.id, { rowTemplateId: e.target.value || null })} className={selectClass}>
                  <option value="">{t("none")}</option>
                  {choices.templates.map((tpl) => (
                    <option key={tpl.id} value={tpl.id}>{tpl.name}</option>
                  ))}
                </select>
              </Field>
              <PeoplePick label={t("tell")} people={choices.people} value={active.notifyUserIds} onChange={(v) => patchLocal(active.id, { notifyUserIds: v })} disabled={readOnly} max={20} />
              <label className="flex items-center gap-2 text-sm text-ink-2">
                <input type="checkbox" disabled={readOnly} checked={active.notifyOwners} onChange={(e) => patchLocal(active.id, { notifyOwners: e.target.checked })} className={checkClass} />
                {t("notifyOwners")}
              </label>
            </div>

            <div className="flex flex-col gap-0.5 border-t border-line pt-3">
              <p className="mb-1 text-xs font-medium text-ink-3">{t("fields")}</p>
              {orderedProps.map((prop) => {
                const f = active.fields.find((x) => x.propId === prop.id);
                const included = Boolean(f);
                const setField = (next: Partial<FormFieldConfig>) => {
                  const nextFields = included
                    ? active.fields.map((x) => (x.propId === prop.id ? { ...x, ...next } : x))
                    : [...active.fields, { propId: prop.id, ...next }];
                  patchLocal(active.id, { fields: nextFields });
                };
                const toggleInclude = (on: boolean) => {
                  const nextFields = on ? [...active.fields, { propId: prop.id }] : active.fields.filter((x) => x.propId !== prop.id);
                  patchLocal(active.id, { fields: nextFields });
                };

                return (
                  <div
                    key={prop.id}
                    draggable={included && !readOnly}
                    onDragStart={() => setDragId(prop.id)}
                    onDragOver={(e) => included && dragId && e.preventDefault()}
                    onDrop={() => {
                      if (!dragId || dragId === prop.id || !included) return;
                      const from = active.fields.findIndex((x) => x.propId === dragId);
                      const to = active.fields.findIndex((x) => x.propId === prop.id);
                      if (from >= 0 && to >= 0) patchLocal(active.id, { fields: moveItem(active.fields, from, to) });
                      setDragId(null);
                    }}
                    onDragEnd={() => setDragId(null)}
                    className={cx("flex min-h-(--row-menu) flex-wrap items-center gap-x-3 gap-y-1 rounded-sm px-2 py-1 text-sm transition-colors hover:bg-hover", included && !readOnly && "cursor-grab", dragId === prop.id && "opacity-50")}
                  >
                    <label className="flex min-w-28 flex-1 items-center gap-2 text-ink">
                      <input type="checkbox" disabled={readOnly} checked={included} onChange={(e) => toggleInclude(e.target.checked)} className={checkClass} />
                      <span className="truncate">{prop.name}</span>
                    </label>
                    {included && f ? (
                      <>
                        <label className="flex items-center gap-1.5 text-ink-3">
                          <input type="checkbox" disabled={readOnly} checked={Boolean(f.required)} onChange={(e) => setField({ required: e.target.checked })} className={checkClass} />
                          {t("required")}
                        </label>
                        <label className="flex items-center gap-1.5 text-ink-3">
                          <input type="checkbox" disabled={readOnly} checked={Boolean(f.hidden)} onChange={(e) => setField({ hidden: e.target.checked })} className={checkClass} />
                          {t("hidden")}
                        </label>
                        {f.hidden && (prop.type === "select" || prop.type === "status") ? (
                          <select
                            disabled={readOnly}
                            aria-label={t("prefillOne", { name: prop.name })}
                            value={(() => {
                              const v = optionValue(prop, f.defaultValue);
                              return typeof v === "string" && prop.options.some((o) => o.id === v) ? v : "";
                            })()}
                            onChange={(e) => setField({ defaultValue: e.target.value || undefined })}
                            className={cx(selectClass, "h-7 w-40 text-sm")}
                          >
                            <option value="">{t("noPrefill")}</option>
                            {prop.options.map((o) => (
                              <option key={o.id} value={o.id}>
                                {o.name}
                              </option>
                            ))}
                          </select>
                        ) : f.hidden && prop.type === "multi_select" ? (
                          <div role="group" aria-label={t("prefillMany", { name: prop.name })} className="flex basis-full flex-wrap gap-1 pl-6">
                            {prop.options.length ? null : <span className="text-ink-3">{t("noOptions")}</span>}
                            {prop.options.map((o) => {
                              const cur = optionValue(prop, f.defaultValue);
                              const arr = Array.isArray(cur) ? cur.filter((x): x is string => prop.options.some((p) => p.id === x)) : [];
                              const on = arr.includes(o.id);
                              return (
                                <button
                                  key={o.id}
                                  type="button"
                                  disabled={readOnly}
                                  aria-pressed={on}
                                  onClick={() => {
                                    const next = on ? arr.filter((x) => x !== o.id) : [...arr, o.id];
                                    setField({ defaultValue: next.length ? next : undefined });
                                  }}
                                  className={cx(
                                    "h-7 rounded-sm border px-2 text-sm font-medium transition-colors disabled:opacity-45",
                                    on ? "border-accent bg-accent-soft text-ink" : "border-line-strong bg-surface-raised text-ink-2 shadow-xs hover:bg-hover hover:text-ink",
                                  )}
                                >
                                  {o.name}
                                </button>
                              );
                            })}
                          </div>
                        ) : f.hidden ? (
                          <input
                            disabled={readOnly}
                            aria-label={t("prefillOne", { name: prop.name })}
                            value={f.defaultValue === undefined || f.defaultValue === null ? "" : String(f.defaultValue)}
                            onChange={(e) => setField({ defaultValue: e.target.value })}
                            placeholder={t("prefillPlaceholder")}
                            className={cx(inputClass, "h-7 w-40 text-sm")}
                          />
                        ) : null}
                      </>
                    ) : null}
                  </div>
                );
              })}
            </div>

            {!readOnly ? (
              <div className="flex items-center justify-end gap-3 pt-1">
                {note ? <span role="status" className={cx("text-sm", note === "Saved" ? "text-success-ink" : "text-danger-ink")}>{note === "Saved" ? t("saved") : note}</span> : null}
                <Button variant="primary" disabled={pending} onClick={() => saveForm(active)}>
                  {pending ? t("saving") : t("save")}
                </Button>
              </div>
            ) : null}
          </div>
        )}
      </div>
    </Dialog>
  );
}
