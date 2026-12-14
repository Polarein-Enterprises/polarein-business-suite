"use client";

/*
 * 7.2.11 Table Forms builder: create multiple forms per table, toggle required & hidden pre-filled fields,
 * customize thank-you text, and copy public `/f/[token]` share links.
 */
import { useEffect, useState, useTransition } from "react";
import { createDatabaseForm, deleteDatabaseForm, listDatabaseForms, updateDatabaseForm, type DatabaseForm } from "@/server/form-actions";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { cx } from "@/components/ui/cx";
import { IconCheck, IconCopy, IconDocument, IconPlus, IconTrash } from "@/components/ui/icons";
import { isFormEligibleProp, type FormFieldConfig } from "@/lib/forms";
import type { Prop } from "@/lib/props/types";

export function FormsDialog({
  databaseId,
  props,
  readOnly,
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

  const load = () => {
    void listDatabaseForms(databaseId).then((r) => {
      if (!r.ok) return;
      setForms(r.data);
      setSelectedId((prev) => (prev && r.data.some((f) => f.id === prev) ? prev : r.data[0]?.id ?? null));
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

  const remove = (id: string) => {
    start(async () => {
      const r = await deleteDatabaseForm(id);
      if (!r.ok) return alert(r.error);
      const rest = forms.filter((f) => f.id !== id);
      setForms(rest);
      setSelectedId(rest[0]?.id ?? null);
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
        <div className="flex flex-wrap items-center gap-1.5 border-b border-line pb-2">
          {forms.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setSelectedId(f.id)}
              className={cx("h-7 rounded-xs border px-2 text-xs", f.id === active?.id ? "border-ink text-ink" : "border-line text-ink-3 hover:text-ink")}
            >
              {f.title}
            </button>
          ))}
          {!readOnly ? (
            <Button size="sm" variant="ghost" icon={<IconPlus size={13} />} disabled={pending} onClick={createNew}>
              New form
            </Button>
          ) : null}
        </div>

        {!active ? (
          <p className="py-4 text-sm text-ink-3">No forms yet. Create one to share a submission link.</p>
        ) : (
          <div className="flex max-h-[60dvh] flex-col gap-3 overflow-y-auto pr-1">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-line bg-surface/40 px-2.5 py-2 text-xs">
              <a href={`/f/${active.token}`} target="_blank" rel="noreferrer" className="truncate text-ink-2 hover:text-ink hover:underline">
                /f/{active.token}
              </a>
              <div className="flex items-center gap-1.5">
                <button type="button" onClick={() => copyShareUrl(active.token)} className="inline-flex items-center gap-1 rounded border border-line px-2 py-0.5 text-xs text-ink-2 hover:text-ink">
                  {copied ? <IconCheck size={12} /> : <IconCopy size={12} />}
                  {copied ? "Copied link" : "Copy link"}
                </button>
                {!readOnly ? (
                  <button type="button" onClick={() => remove(active.id)} aria-label="Delete form" className="grid size-6 place-items-center text-ink-3 hover:text-danger">
                    <IconTrash size={13} />
                  </button>
                ) : null}
              </div>
            </div>

            <div className="grid gap-2">
              <label className="text-xs text-ink-3">Form title</label>
              <input
                disabled={readOnly}
                value={active.title}
                onChange={(e) => patchLocal(active.id, { title: e.target.value })}
                className="h-8 rounded-xs border border-line-input bg-transparent px-2 text-sm text-ink outline-none"
              />
              <label className="text-xs text-ink-3">Description</label>
              <input
                disabled={readOnly}
                value={active.description ?? ""}
                placeholder="Instructions for respondents (optional)"
                onChange={(e) => patchLocal(active.id, { description: e.target.value || null })}
                className="h-8 rounded-xs border border-line-input bg-transparent px-2 text-sm text-ink outline-none"
              />
              <label className="text-xs text-ink-3">Thank-you message</label>
              <input
                disabled={readOnly}
                value={active.thankYou}
                onChange={(e) => patchLocal(active.id, { thankYou: e.target.value })}
                className="h-8 rounded-xs border border-line-input bg-transparent px-2 text-sm text-ink outline-none"
              />
            </div>

            <div className="flex items-center gap-4 text-xs text-ink-2">
              <label className="flex items-center gap-1.5">
                <input type="checkbox" disabled={readOnly} checked={active.enabled} onChange={(e) => patchLocal(active.id, { enabled: e.target.checked })} className="size-3.5 accent-(--accent-mark)" />
                Accepting responses
              </label>
              <label className="flex items-center gap-1.5">
                <input type="checkbox" disabled={readOnly} checked={active.notifyOwners} onChange={(e) => patchLocal(active.id, { notifyOwners: e.target.checked })} className="size-3.5 accent-(--accent-mark)" />
                Notify table owners on submit
              </label>
            </div>

            <div className="flex flex-col gap-1.5 border-t border-line pt-2">
              <p className="text-xs font-medium text-ink-2">Fields</p>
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
                  <div key={prop.id} className="flex flex-wrap items-center gap-2 rounded-xs border border-line px-2 py-1.5 text-xs">
                    <label className="flex min-w-28 flex-1 items-center gap-1.5 text-ink">
                      <input type="checkbox" disabled={readOnly} checked={included} onChange={(e) => toggleInclude(e.target.checked)} className="size-3.5 accent-(--accent-mark)" />
                      <span className="truncate">{prop.name}</span>
                    </label>
                    {included && f ? (
                      <>
                        <label className="flex items-center gap-1 text-ink-3">
                          <input type="checkbox" disabled={readOnly} checked={Boolean(f.required)} onChange={(e) => setField({ required: e.target.checked })} className="size-3.5" />
                          Required
                        </label>
                        <label className="flex items-center gap-1 text-ink-3">
                          <input type="checkbox" disabled={readOnly} checked={Boolean(f.hidden)} onChange={(e) => setField({ hidden: e.target.checked })} className="size-3.5" />
                          Hidden
                        </label>
                        {f.hidden ? (
                          <input
                            disabled={readOnly}
                            value={f.defaultValue === undefined || f.defaultValue === null ? "" : String(f.defaultValue)}
                            onChange={(e) => setField({ defaultValue: e.target.value })}
                            placeholder="Pre-fill value or @today"
                            className="h-6 w-36 rounded-xs border border-line bg-canvas px-1.5 text-xs text-ink outline-none"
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
