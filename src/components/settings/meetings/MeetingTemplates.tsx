"use client";

/*
 * Settings ▸ Meetings ▸ Meeting templates (docs/spec/7.3.md MT-5): any member creates, edits, duplicates, deletes and
 * reorders them (the order of the Start dialog). Sections reorder in the editor the same way. Default attendees are picked in the editor.
 */
import { DropdownMenu as DM } from "radix-ui";
import { SortableContext, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent } from "react";
import { LANGUAGE_LABEL } from "@/lib/meetings/settings";
import type { TemplateSection } from "@/server/db/schema";
import { createMeetingTemplate, deleteMeetingTemplate, duplicateMeetingTemplate, moveMeetingTemplate, updateMeetingTemplate } from "@/server/meeting-actions";
import { itemClass, menuClass } from "@/components/database/AddMenu";
import { Button, IconButton } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Popover } from "@/components/ui/Popover";
import { PeopleSelect, type PickPerson } from "@/components/meetings/start/PeopleSelect";
import { IconPicker } from "@/components/ui/IconPicker";
import { Field, Input, Textarea } from "@/components/ui/Input";
import { IconClose, IconMore, IconPlus } from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";
import { Section, selectClass } from "../org/autosave";
import type { TargetRow, TemplateRow } from "./MeetingSettings";
import { sortIds, useSortEnd, useSortRow } from "./sortable";
import { uuid } from "@/lib/uuid";

const KINDS: Record<TemplateSection["kind"], string> = { text: "Paragraph", list: "Bullets", decisions: "Decisions", action_items: "Action items" };
const TOKENS = ["{template}", "{date}", "{time}", "{project}"];
const newId = () => `s${uuid().slice(0, 8)}`;
type Draft = Omit<TemplateRow, "id" | "useCount"> & { id?: string };
const blank: Draft = {
  name: "",
  description: "",
  iconEmoji: "📝",
  sections: [
    { id: "s1", title: "Notes", kind: "text" },
    { id: "s2", title: "Action items", kind: "action_items" },
  ],
  summaryInstructions: "",
  titlePattern: "{template}, {date}",
  defaultMode: null,
  defaultLanguage: null,
  defaultTaskTargetId: null,
  defaultAttendeeIds: [],
};

export function MeetingTemplates({ templates, targets, people }: { templates: TemplateRow[]; targets: TargetRow[]; people: PickPerson[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [list, setList] = useState(templates);
  const [seen, setSeen] = useState(templates);
  if (seen !== templates) (setSeen(templates), setList(templates));
  const [editing, setEditing] = useState<Draft | null>(null);
  const [deleting, setDeleting] = useState<TemplateRow | null>(null);
  const [error, setError] = useState<string>();

  const act = (fn: () => Promise<{ ok: boolean; error?: string }>, after?: () => void) =>
    start(async () => {
      setError(undefined);
      const r = await fn();
      if (!r.ok) {
        setError(r.error);
        setList(templates);
        return;
      }
      after?.();
      router.refresh();
    });

  useSortEnd("mtpl", list, (next, at) => {
    setList(next);
    act(() => moveMeetingTemplate(next[at].id, next[at - 1]?.id ?? null, next[at + 1]?.id ?? null));
  });

  return (
    <Section title="Meeting templates" hint="Each type of meeting: the sections of its notes, hints for the AI and a title pattern. Drag to change the order in the Start dialog.">
      {error ? (
        <p role="alert" className="text-sm text-danger-ink">
          {error}
        </p>
      ) : null}
      {list.length ? (
        <SortableContext items={sortIds("mtpl", list)} strategy={verticalListSortingStrategy}>
          <ul className="flex flex-col border-t border-line" aria-busy={pending || undefined}>
            {list.map((t) => (
              <TemplateItem
                key={t.id}
                t={t}
                onEdit={() => setEditing({ ...t, description: t.description ?? "", summaryInstructions: t.summaryInstructions ?? "" })}
                onDuplicate={() => act(() => duplicateMeetingTemplate(t.id))}
                onDelete={() => setDeleting(t)}
              />
            ))}
          </ul>
        </SortableContext>
      ) : (
        <p className="text-sm text-ink-3">No templates. The Start dialog offers a Blank one with Notes and Action items.</p>
      )}
      <div>
        <Button icon={<IconPlus size={14} />} onClick={() => setEditing(blank)}>
          New template
        </Button>
      </div>

      {editing ? <TemplateDialog draft={editing} targets={targets} people={people} onClose={() => setEditing(null)} onSaved={() => (setEditing(null), router.refresh())} /> : null}
      {deleting ? (
        <Dialog
          open
          onOpenChange={(o) => !o && setDeleting(null)}
          title={`Delete ${deleting.name}?`}
          description="It leaves the Start dialog. Meetings already recorded with it keep their sections."
          footer={
            <>
              <Button variant="ghost" onClick={() => setDeleting(null)}>
                Cancel
              </Button>
              <Button variant="danger" disabled={pending} onClick={() => act(() => deleteMeetingTemplate(deleting.id), () => setDeleting(null))}>
                Delete template
              </Button>
            </>
          }
        />
      ) : null}
    </Section>
  );
}

function TemplateItem({ t, onEdit, onDuplicate, onDelete }: { t: TemplateRow; onEdit: () => void; onDuplicate: () => void; onDelete: () => void }) {
  const row = useSortRow("mtpl", t.id, t.name);
  return (
    <li ref={row.ref} style={row.style} className={cx("flex items-center gap-2 border-b border-line bg-canvas py-2 text-sm", row.dragging && "opacity-40")}>
      {row.grip}
      <span aria-hidden className="w-6 shrink-0 text-center text-base">
        {t.iconEmoji ?? "📝"}
      </span>
      <button type="button" onClick={onEdit} className="flex min-w-0 flex-1 flex-col items-start rounded-xs text-left focus-visible:outline-2 focus-visible:outline-(--accent-mark)">
        <span className="truncate font-medium text-ink">{t.name}</span>
        <span className="line-clamp-1 text-ink-3">{t.description || t.sections.map((s) => s.title).join(" · ")}</span>
      </button>
      <span className="num shrink-0 text-ink-3 max-[639px]:hidden">
        {t.sections.length} sections · used {t.useCount}×
      </span>
      <DM.Root>
        <DM.Trigger asChild>
          <IconButton label={`Actions for ${t.name}`} noTooltip size="sm" icon={<IconMore size={16} />} />
        </DM.Trigger>
        <DM.Portal>
          <DM.Content align="end" sideOffset={4} collisionPadding={12} className={`${menuClass} shadow-md`}>
            <DM.Item className={itemClass} onSelect={onEdit}>
              Edit…
            </DM.Item>
            <DM.Item className={itemClass} onSelect={onDuplicate}>
              Duplicate
            </DM.Item>
            <DM.Separator className="my-1 h-px bg-line" />
            <DM.Item className={cx(itemClass, "text-danger-ink data-[highlighted]:text-danger-ink")} onSelect={onDelete}>
              Delete…
            </DM.Item>
          </DM.Content>
        </DM.Portal>
      </DM.Root>
    </li>
  );
}

function TemplateDialog({ draft, targets, people, onClose, onSaved }: { draft: Draft; targets: TargetRow[]; people: PickPerson[]; onClose: () => void; onSaved: () => void }) {
  const [d, setD] = useState(draft);
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const set = (patch: Partial<Draft>) => setD((x) => ({ ...x, ...patch }));
  const setSection = (id: string, patch: Partial<TemplateSection>) => set({ sections: d.sections.map((s) => (s.id === id ? { ...s, ...patch } : s)) });
  const taken = (kind: TemplateSection["kind"], id: string) => (kind === "decisions" || kind === "action_items") && d.sections.some((s) => s.kind === kind && s.id !== id);
  useSortEnd("msec", d.sections, (sections) => set({ sections }));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    start(async () => {
      setError(undefined);
      const { id, ...rest } = d;
      const input = {
        ...rest,
        description: rest.description?.trim() || null,
        summaryInstructions: rest.summaryInstructions?.trim() || null,
        sections: rest.sections.map((s) => ({ ...s, hint: s.hint?.trim() || undefined })),
      };
      const r = id ? await updateMeetingTemplate(id, input) : await createMeetingTemplate(input);
      if (!r.ok) return setError(r.error);
      onSaved();
    });
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={draft.id ? `Edit ${draft.name}` : "New template"}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="mtpl-form" variant="primary" disabled={pending}>
            {pending ? "Saving…" : draft.id ? "Save" : "Create template"}
          </Button>
        </>
      }
    >
      <form id="mtpl-form" onSubmit={submit} className="flex max-h-[65dvh] min-w-0 flex-col gap-4 overflow-x-hidden overflow-y-auto px-0.5 pb-1">
        <div className="flex items-end gap-2">
          <IconPicker
            value={{ emoji: d.iconEmoji, url: null }}
            onChange={(v) => set({ iconEmoji: v.emoji })}
            trigger={
              <button type="button" aria-label={d.iconEmoji ? "Change emoji" : "Add emoji"} className="grid size-11 shrink-0 place-items-center rounded-sm border border-line-input bg-field shadow-xs hover:border-ink-4 focus-visible:outline-2 focus-visible:outline-(--accent-mark) min-[768px]:size-8">
                {d.iconEmoji ?? <IconPlus size={14} className="text-ink-3" />}
              </button>
            }
          />
          <Field label="Name" className="flex-1">
            {(f) => <Input {...f} required maxLength={60} autoFocus value={d.name} onChange={(e) => set({ name: e.target.value })} placeholder="Morning scrum" />}
          </Field>
        </div>
        <Field label="Description" hint="Shown in the Start dialog.">
          {(f) => <Input {...f} maxLength={280} value={d.description ?? ""} onChange={(e) => set({ description: e.target.value })} />}
        </Field>

        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1.5 text-sm font-medium text-ink-2">Sections</legend>
          <SortableContext items={sortIds("msec", d.sections)} strategy={verticalListSortingStrategy}>
            <ol className="flex flex-col gap-2">
              {d.sections.map((s, i) => (
                <SectionItem key={s.id} s={s} n={i + 1} only={d.sections.length === 1} taken={(k) => taken(k, s.id)} onChange={(p) => setSection(s.id, p)} onRemove={() => set({ sections: d.sections.filter((x) => x.id !== s.id) })} />
              ))}
            </ol>
          </SortableContext>
          {d.sections.length < 12 ? (
            <div>
              <Button size="sm" variant="ghost" icon={<IconPlus size={14} />} onClick={() => set({ sections: [...d.sections, { id: newId(), title: "", kind: "list" }] })}>
                Add section
              </Button>
            </div>
          ) : (
            <p className="text-sm text-ink-3">A template has at most 12 sections.</p>
          )}
        </fieldset>

        <Field label="Instructions for the AI" hint="Used when the summary and enhanced notes are written. Up to 1,000 characters.">
          {(f) => <Textarea {...f} maxLength={1000} value={d.summaryInstructions ?? ""} onChange={(e) => set({ summaryInstructions: e.target.value })} placeholder="Focus on blockers and who is late." />}
        </Field>
        <Field label="Title pattern" hint={<>New meetings are named from this. {TOKENS.map((t) => <TokenButton key={t} token={t} onAdd={() => set({ titlePattern: `${d.titlePattern} ${t}`.trim().slice(0, 120) })} />)}</>}>
          {(f) => <Input {...f} required maxLength={120} value={d.titlePattern} onChange={(e) => set({ titlePattern: e.target.value })} />}
        </Field>
        <div className="grid gap-4 min-[640px]:grid-cols-2">
          <Field label="Default mode">
            {(f) => (
              <select {...f} className={selectClass} value={d.defaultMode ?? ""} onChange={(e) => set({ defaultMode: (e.target.value || null) as Draft["defaultMode"] })}>
                <option value="">Ask each time</option>
                <option value="in_person">In person</option>
                <option value="online">Online</option>
              </select>
            )}
          </Field>
          <Field label="Default language">
            {(f) => (
              <select {...f} className={selectClass} value={d.defaultLanguage ?? ""} onChange={(e) => set({ defaultLanguage: (e.target.value || null) as Draft["defaultLanguage"] })}>
                <option value="">Organisation default</option>
                {Object.entries(LANGUAGE_LABEL).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>
            )}
          </Field>
        </div>
        <Field label="Default attendees">
          {() => (
            <div className="flex flex-wrap items-center gap-1.5">
              {d.defaultAttendeeIds.map((id) => (
                <span key={id} className="inline-flex h-7 items-center gap-1 rounded-full bg-hover pl-2.5 pr-1 text-sm text-ink">
                  {people.find((p) => p.id === id)?.name ?? "Someone"}
                  <IconButton label={`Remove ${people.find((p) => p.id === id)?.name ?? "person"}`} size="sm" icon={<IconClose size={12} />} onClick={() => set({ defaultAttendeeIds: d.defaultAttendeeIds.filter((x) => x !== id) })} />
                </span>
              ))}
              <Popover className="flex w-80 flex-col gap-2 p-2" trigger={<Button size="sm" variant="ghost" icon={<IconPlus size={14} />}>Add people</Button>}>
                <PeopleSelect people={people} exclude={new Set(d.defaultAttendeeIds)} confirmLabel={(n) => (n ? `Add ${n} ${n === 1 ? "person" : "people"}` : "Add")} onConfirm={(ids) => set({ defaultAttendeeIds: [...d.defaultAttendeeIds, ...ids].slice(0, 50) })} />
              </Popover>
            </div>
          )}
        </Field>
        <Field label="Send action items to" hint={targets.length ? undefined : "Add a destination under Action-item destinations first."}>
          {(f) => (
            <select {...f} className={selectClass} value={d.defaultTaskTargetId ?? ""} onChange={(e) => set({ defaultTaskTargetId: e.target.value || null })}>
              <option value="">Organisation default</option>
              {targets.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          )}
        </Field>
        {error ? (
          <p role="alert" className="text-sm text-danger-ink">
            {error}
          </p>
        ) : null}
      </form>
    </Dialog>
  );
}

function TokenButton({ token, onAdd }: { token: string; onAdd: () => void }) {
  return (
    <button type="button" onClick={onAdd} className="num mr-1 rounded-xs bg-hover px-1 text-ink-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-(--accent-mark)">
      {token}
    </button>
  );
}

function SectionItem({ s, n, only, taken, onChange, onRemove }: { s: TemplateSection; n: number; only: boolean; taken: (k: TemplateSection["kind"]) => boolean; onChange: (p: Partial<TemplateSection>) => void; onRemove: () => void }) {
  const label = s.title || `Section ${n}`;
  const row = useSortRow("msec", s.id, label);
  return (
    <li ref={row.ref} style={row.style} className={cx("flex items-start gap-1.5", row.dragging && "opacity-40")}>
      <span className="pt-1 max-[767px]:pt-1">{row.grip}</span>
      <div className="grid min-w-0 flex-1 gap-1.5 min-[640px]:grid-cols-[1fr_9rem]">
        <Input aria-label={`Section ${n} title`} required maxLength={60} value={s.title} placeholder="Section title" onChange={(e) => onChange({ title: e.target.value })} />
        <select aria-label={`Section ${n} kind`} className={selectClass} value={s.kind} onChange={(e) => onChange({ kind: e.target.value as TemplateSection["kind"] })}>
          {(Object.keys(KINDS) as TemplateSection["kind"][]).map((k) => (
            <option key={k} value={k} disabled={taken(k)}>
              {KINDS[k]}
            </option>
          ))}
        </select>
        <Input aria-label={`Section ${n} hint`} maxLength={200} value={s.hint ?? ""} placeholder="Hint (optional)" className="min-[640px]:col-span-2" onChange={(e) => onChange({ hint: e.target.value })} />
      </div>
      <IconButton label={`Remove ${label}`} size="sm" icon={<IconClose size={14} />} disabled={only} onClick={onRemove} className="mt-1" />
    </li>
  );
}
