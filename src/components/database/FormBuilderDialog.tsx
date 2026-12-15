"use client";

/*
 * 7.2.11 Table Forms builder: create multiple forms per table, toggle required & hidden pre-filled fields,
 * customize thank-you text, and copy public `/f/[token]` share links.
 */
import { useEffect, useState, useTransition } from "react";
import { createDatabaseForm, deleteDatabaseForm, listDatabaseForms, regenerateFormToken, updateDatabaseForm, type DatabaseForm } from "@/server/form-actions";
import { Button, IconButton } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { cx } from "@/components/ui/cx";
import { checkClass, inputClass, selectClass } from "./toolbar/styles";
import { IconCheck, IconCopy, IconDocument, IconPlus, IconRefresh, IconTrash } from "@/components/ui/icons";
import { isFormEligibleProp, optionValue, type FormFieldConfig } from "@/lib/forms";
import type { Prop } from "@/lib/props/types";

export function FormsDialog({
  databaseId,
  props,
  readOnly: notEditor,
}: {
  databaseId: string;
  props: Prop[];
  readOnly: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [forms, setForms] = useState<DatabaseForm[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [pending, start] = useTransition();
  // Changing forms needs Full access on the table (src/server/form-actions.ts); editors see them read-only.
  const [canManage, setCanManage] = useState(false);
  const [restricted, setRestricted] = useState(false);
  const readOnly = notEditor || !canManage;

  const load = () => {
    void listDatabaseForms(databaseId).then((r) => {
      if (!r.ok) return;
      const list = r.data.forms;
      setForms(list);
      setCanManage(r.data.canManage);
      setRestricted(r.data.restricted);
      setSelectedId((prev) => (prev && list.some((f) => f.id === prev) ? prev : list[0]?.id ?? null));
    });
  };

  useEffect(() => {
    if (open) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, databaseId]);

  const active = forms.find((f) => f.id === selectedId) ?? null;
  const eligibleProps = props.filter(isFormEligibleProp);

  const patchLocal = (id: string, patch: Partial<DatabaseForm>) => {
    setForms((prev) => prev.map((f) => (f.id === id ? { ...f, ...patch } : f)));
  };

  const saveForm = (f: DatabaseForm) => {
    start(async () => {
      const r = await updateDatabaseForm(f.id, {
        title: f.title,
        description: f.description,
        thankYou: f.thankYou,
        fields: f.fields,
        enabled: f.enabled,
        notifyOwners: f.notifyOwners,
      });
      if (!r.ok) alert(r.error);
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
    if (!confirm(`Delete “${f.title}”? Its link stops working at once. Rows it already created stay in the table.`)) return;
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
    if (!confirm("Make a new link for this form? The current link stops working at once.")) return;
    start(async () => {
      const r = await regenerateFormToken(f.id);
      if (!r.ok) return alert(r.error);
      patchLocal(f.id, { token: r.data });
    });
  };

  const copyShareUrl = (token: string) => {
    const url = `${window.location.origin}/f/${token}`;
    void navigator.clipboard.writeText(url);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      trigger={
        <Button size="sm" variant="ghost" icon={<IconDocument size={14} />}>
          Forms
        </Button>
      }
      title="Table forms"
      description="Shareable public intake links that create rows without signing in."
    >
      <div className="flex flex-col gap-3">
        {restricted ? (
          <p role="note" className="rounded-sm bg-warning-soft px-3 py-2 text-sm text-warning-ink">
            This table has restricted access. A form link lets anyone who has it add rows, so only people with Full access can create or change forms here.
          </p>
        ) : null}
        {!notEditor && !canManage ? <p className="text-sm text-ink-3">Only people with Full access on this table can create or change forms.</p> : null}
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
              {f.title || "Untitled form"}
            </button>
          ))}
          {!readOnly ? (
            <Button size="sm" variant="ghost" icon={<IconPlus size={13} />} disabled={pending} onClick={createNew} className="mb-1">
              New form
            </Button>
          ) : null}
        </div>

        {!active ? (
          <div className="flex flex-col items-start gap-3 py-4">
            <p className="text-sm text-ink-3">No forms yet. Create one to share a submission link.</p>
            {!readOnly ? (
              <Button variant="primary" icon={<IconPlus size={14} />} disabled={pending} onClick={createNew}>
                New form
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
                  {copied ? "Copied link" : "Copy link"}
                </Button>
                {!readOnly ? (
                  <>
                    <Button size="sm" variant="ghost" disabled={pending} onClick={() => regenerate(active)} icon={<IconRefresh size={13} />}>
                      Regenerate link
                    </Button>
                    <IconButton label="Delete form" size="sm" disabled={pending} onClick={() => remove(active)} icon={<IconTrash size={14} />} className="text-ink-3 hover:bg-danger-soft hover:text-danger-ink" />
                  </>
                ) : null}
              </div>
            </div> : null}

            <div className="grid gap-3">
              <div className="grid gap-1.5">
                <label htmlFor="fb-title" className="text-xs font-medium text-ink-3">Form title</label>
                <input id="fb-title" disabled={readOnly} value={active.title} onChange={(e) => patchLocal(active.id, { title: e.target.value })} className={inputClass} />
              </div>
              <div className="grid gap-1.5">
                <label htmlFor="fb-desc" className="text-xs font-medium text-ink-3">Description</label>
                <input
                  id="fb-desc"
                  disabled={readOnly}
                  value={active.description ?? ""}
                  placeholder="Instructions for respondents (optional)"
                  onChange={(e) => patchLocal(active.id, { description: e.target.value || null })}
                  className={inputClass}
                />
              </div>
              <div className="grid gap-1.5">
                <label htmlFor="fb-thanks" className="text-xs font-medium text-ink-3">Thank-you message</label>
                <input id="fb-thanks" disabled={readOnly} value={active.thankYou} onChange={(e) => patchLocal(active.id, { thankYou: e.target.value })} className={inputClass} />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-ink-2">
              <label className="flex items-center gap-2">
                <input type="checkbox" disabled={readOnly} checked={active.enabled} onChange={(e) => patchLocal(active.id, { enabled: e.target.checked })} className={checkClass} />
                Accepting responses
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" disabled={readOnly} checked={active.notifyOwners} onChange={(e) => patchLocal(active.id, { notifyOwners: e.target.checked })} className={checkClass} />
                Notify table owners on submit
              </label>
            </div>

            <div className="flex flex-col gap-0.5 border-t border-line pt-3">
              <p className="mb-1 text-xs font-medium text-ink-3">Fields</p>
              {eligibleProps.map((prop) => {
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
                  <div key={prop.id} className="flex min-h-(--row-menu) flex-wrap items-center gap-x-3 gap-y-1 rounded-sm px-2 py-1 text-sm transition-colors hover:bg-hover">
                    <label className="flex min-w-28 flex-1 items-center gap-2 text-ink">
                      <input type="checkbox" disabled={readOnly} checked={included} onChange={(e) => toggleInclude(e.target.checked)} className={checkClass} />
                      <span className="truncate">{prop.name}</span>
                    </label>
                    {included && f ? (
                      <>
                        <label className="flex items-center gap-1.5 text-ink-3">
                          <input type="checkbox" disabled={readOnly} checked={Boolean(f.required)} onChange={(e) => setField({ required: e.target.checked })} className={checkClass} />
                          Required
                        </label>
                        <label className="flex items-center gap-1.5 text-ink-3">
                          <input type="checkbox" disabled={readOnly} checked={Boolean(f.hidden)} onChange={(e) => setField({ hidden: e.target.checked })} className={checkClass} />
                          Hidden
                        </label>
                        {f.hidden && (prop.type === "select" || prop.type === "status") ? (
                          <select
                            disabled={readOnly}
                            aria-label={`Pre-fill value for ${prop.name}`}
                            value={(() => {
                              const v = optionValue(prop, f.defaultValue);
                              return typeof v === "string" && prop.options.some((o) => o.id === v) ? v : "";
                            })()}
                            onChange={(e) => setField({ defaultValue: e.target.value || undefined })}
                            className={cx(selectClass, "h-7 w-40 text-sm")}
                          >
                            <option value="">No pre-fill</option>
                            {prop.options.map((o) => (
                              <option key={o.id} value={o.id}>
                                {o.name}
                              </option>
                            ))}
                          </select>
                        ) : f.hidden && prop.type === "multi_select" ? (
                          <div role="group" aria-label={`Pre-fill values for ${prop.name}`} className="flex basis-full flex-wrap gap-1 pl-6">
                            {prop.options.length ? null : <span className="text-ink-3">No options yet</span>}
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
                            aria-label={`Pre-fill value for ${prop.name}`}
                            value={f.defaultValue === undefined || f.defaultValue === null ? "" : String(f.defaultValue)}
                            onChange={(e) => setField({ defaultValue: e.target.value })}
                            placeholder="Pre-fill value or @today"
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
              <div className="flex justify-end pt-1">
                <Button variant="primary" disabled={pending} onClick={() => saveForm(active)}>
                  {pending ? "Saving…" : "Save form"}
                </Button>
              </div>
            ) : null}
          </div>
        )}
      </div>
    </Dialog>
  );
}
