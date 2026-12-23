"use client";

/* 7.9: the small fields a step's form is made of. */
import { useTranslations } from "next-intl";
import { useRef, type ReactNode } from "react";
import { cx } from "@/components/ui/cx";
import { Input, selectClass, Textarea } from "@/components/ui/Input";
import { TEMPLATE_MAX } from "@/lib/automations/types";
import type { Prop } from "@/lib/props/types";
import { Chip, ChipGroup } from "../RecipientPicker";

export const Field = ({ label, children }: { label: string; children: ReactNode }) => (
  <label className="flex min-w-0 flex-col gap-1.5 text-xs font-medium text-ink-3">
    {label}
    {children}
  </label>
);

export function Select({ label, value, onChange, options, bare }: { label: string; value: string; onChange: (v: string) => void; options: { id: string; name: string }[]; bare?: boolean }) {
  const t = useTranslations("workflows.step");
  const select = (
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} className={cx(selectClass, "text-ink")}>
      {options.some((o) => o.id === value) ? null : <option value={value}>{t("choose")}</option>}
      {options.map((o) => (
        <option key={o.id} value={o.id}>
          {o.name}
        </option>
      ))}
    </select>
  );
  return bare ? select : <Field label={label}>{select}</Field>;
}

/** Text that may name the row's columns: a chip inserts the name where the cursor is. */
export function Template({ label, value, onChange, columns, multiline }: { label: string; value: string; onChange: (v: string) => void; columns: Prop[]; multiline?: boolean }) {
  const t = useTranslations("workflows.step");
  const ref = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const insert = (token: string) => {
    const el = ref.current;
    const at = el?.selectionStart ?? value.length;
    onChange((value.slice(0, at) + token + value.slice(el?.selectionEnd ?? at)).slice(0, TEMPLATE_MAX));
    el?.focus();
  };
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <Field label={label}>
        {multiline ? <Textarea ref={ref} rows={3} maxLength={TEMPLATE_MAX} value={value} onChange={(e) => onChange(e.target.value)} /> : <Input ref={ref} maxLength={TEMPLATE_MAX} value={value} onChange={(e) => onChange(e.target.value)} />}
      </Field>
      {columns.length ? (
        <ChipGroup label={t("insert")}>
          <Chip on={false} onClick={() => insert("{row.title}")}>{t("insertRowTitle")}</Chip>
          {columns.filter((p) => p.type !== "title" && p.type !== "button" && !/[{}]/.test(p.name)).map((p) => (
            <Chip key={p.id} on={false} onClick={() => insert(`{field:${p.name}}`)}>
              {p.name}
            </Chip>
          ))}
        </ChipGroup>
      ) : null}
    </div>
  );
}

/** Column types a workflow can fill in from a simple field. */
export const FILLABLE = ["text", "number", "select", "multi_select", "status", "date", "person", "checkbox", "url", "email", "phone", "rating", "progress"];
const NUMERIC = ["number", "rating", "progress"];

export function ValueField({ column, value, onChange, people }: { column: Prop; value: unknown; onChange: (v: unknown) => void; people: { id: string; name: string }[] }) {
  const t = useTranslations("workflows.step");
  const list = Array.isArray(value) ? (value as string[]) : [];
  if (column.type === "select" || column.type === "status") return <Select bare label={column.name} value={String(value ?? "")} onChange={onChange} options={column.options ?? []} />;
  if (column.type === "person") {
    // Someone deactivated or removed since is named as such, and can be swapped or the column taken out.
    const gone = list[0] && !people.some((p) => p.id === list[0]) ? [{ id: list[0], name: t("leftPerson") }] : [];
    return <Select bare label={column.name} value={list[0] ?? ""} onChange={(v) => onChange(v ? [v] : [])} options={[...gone, ...people]} />;
  }
  if (column.type === "checkbox") return <Select bare label={column.name} value={value === undefined ? "" : String(value)} onChange={(v) => onChange(v === "true")} options={[{ id: "true", name: t("yes") }, { id: "false", name: t("no") }]} />;
  if (column.type === "multi_select")
    return (
      <div role="group" aria-label={column.name} className="flex flex-wrap gap-1">
        {(column.options ?? []).map((o) => (
          <Chip key={o.id} on={list.includes(o.id)} onClick={() => onChange(list.includes(o.id) ? list.filter((x) => x !== o.id) : [...list, o.id])}>
            {o.name}
          </Chip>
        ))}
      </div>
    );
  if (column.type === "date") return <Input type="date" aria-label={column.name} value={String(value ?? "").slice(0, 10)} onChange={(e) => onChange(e.target.value)} />;
  if (NUMERIC.includes(column.type)) return <Input type="number" step="any" aria-label={column.name} value={typeof value === "number" ? value : ""} onChange={(e) => onChange(e.target.value === "" ? null : Number(e.target.value))} />;
  return <Input aria-label={column.name} value={String(value ?? "")} maxLength={TEMPLATE_MAX} onChange={(e) => onChange(e.target.value)} />;
}
