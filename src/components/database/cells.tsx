"use client";

/* Cell editors, one per property type. Shared by the table view and a row page's property list. */
import { Popover as RP } from "radix-ui";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { COLOR_VAR, nextColor, type Prop, type PropOption, type PropType } from "@/lib/db-props";
import {
  IconCalendar,
  IconCheck,
  IconCheckbox,
  IconLink,
  IconMultiSelect,
  IconNumber,
  IconSelect,
  IconStatus,
  IconText,
  IconUser,
  type IconProps,
} from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";

export type Person = { id: string; name: string };

export const TYPE_ICON: Record<PropType, (p: IconProps) => ReactNode> = {
  title: IconText,
  text: IconText,
  number: IconNumber,
  select: IconSelect,
  multi_select: IconMultiSelect,
  status: IconStatus,
  person: IconUser,
  date: IconCalendar,
  checkbox: IconCheckbox,
  url: IconLink,
};

const inputClass = "h-9 w-full min-w-0 bg-transparent px-2 text-ink-2 outline-none placeholder:text-ink-3 focus:text-ink focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-ink-3";

/** An option: hairline chip with a colour ring, never a fill. */
export function OptionChip({ option }: { option: PropOption }) {
  return (
    <span className="inline-flex h-5 max-w-full shrink-0 items-center gap-1.5 rounded-xs border border-line-strong px-1.5 text-sm text-ink-2">
      <span aria-hidden className="size-2 shrink-0 rounded-full border-[1.5px]" style={{ borderColor: COLOR_VAR[option.color] }} />
      <span className="truncate">{option.name}</span>
    </span>
  );
}

/** Text-like input that keeps its own draft and saves on blur or Enter. Escape puts the saved value back. */
function DraftInput({ value, onCommit, parse, ...rest }: { value: string; onCommit: (v: string) => void; parse?: (v: string) => boolean } & Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange">) {
  const ref = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState(value);
  useEffect(() => {
    if (document.activeElement !== ref.current) setDraft(value);
  }, [value]);
  const commit = () => {
    if (draft === value) return;
    if (parse && !parse(draft)) return setDraft(value);
    onCommit(draft);
  };
  return (
    <input
      ref={ref}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") ref.current?.blur();
        if (e.key === "Escape") {
          setDraft(value);
          requestAnimationFrame(() => ref.current?.blur());
        }
      }}
      className={inputClass}
      {...rest}
    />
  );
}

export function TitleInput({ value, onCommit, ...rest }: { value: string; onCommit: (v: string) => void } & Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange">) {
  return <DraftInput value={value} onCommit={onCommit} placeholder="Untitled" maxLength={500} {...rest} />;
}

export function Cell({
  prop,
  value,
  people,
  onChange,
  onOptions,
  label,
}: {
  prop: Prop;
  value: unknown;
  people: Person[];
  onChange: (v: unknown) => void;
  /** New option list (an option was created in the picker). Resolves once saved. */
  onOptions: (options: PropOption[]) => Promise<unknown>;
  /** Accessible name, e.g. "Status of Fix login". */
  label: string;
}) {
  switch (prop.type) {
    case "title":
      return null;
    case "text":
      return <DraftInput aria-label={label} value={(value as string) ?? ""} onCommit={(v) => onChange(v || null)} />;
    case "url":
      return (
        <span className="group/url flex items-center">
          <DraftInput aria-label={label} value={(value as string) ?? ""} onCommit={(v) => onChange(v.trim() || null)} />
          {value ? (
            <a href={/^[a-z]+:/i.test(String(value)) ? String(value) : String(value).includes("@") ? `mailto:${value}` : `https://${value}`} target="_blank" rel="noreferrer" aria-label={`Open ${value}`} className="grid size-7 shrink-0 place-items-center text-ink-3 hover:text-ink">
              <IconLink size={14} />
            </a>
          ) : null}
        </span>
      );
    case "number":
      return (
        <DraftInput
          aria-label={label}
          inputMode="decimal"
          className={cx(inputClass, "num text-right")}
          value={value === null || value === undefined ? "" : String(value)}
          parse={(v) => !v.trim() || Number.isFinite(Number(v))}
          onCommit={(v) => onChange(v.trim() ? Number(v) : null)}
        />
      );
    case "date":
      return <input type="date" aria-label={label} value={(value as string) ?? ""} onChange={(e) => onChange(e.target.value || null)} className={cx(inputClass, "num [color-scheme:dark]", !value && "[&:not(:hover,:focus)]:text-transparent [&:not(:hover,:focus)::-webkit-calendar-picker-indicator]:opacity-0")} />;
    case "checkbox":
      return (
        <span className="flex h-9 items-center px-2">
          <input type="checkbox" aria-label={label} checked={value === true} onChange={(e) => onChange(e.target.checked)} className="size-4 accent-[var(--ink)]" />
        </span>
      );
    case "select":
    case "status":
    case "multi_select":
      return <OptionPicker prop={prop} value={value} onChange={onChange} onOptions={onOptions} label={label} />;
    case "person":
      return <PersonPicker people={people} value={Array.isArray(value) ? (value as string[]) : []} onChange={onChange} label={label} />;
  }
}

function Picker({ label, display, children, open, setOpen }: { label: string; display: ReactNode; children: ReactNode; open: boolean; setOpen: (o: boolean) => void }) {
  return (
    <RP.Root open={open} onOpenChange={setOpen}>
      <RP.Trigger aria-label={label} className="flex h-9 w-full min-w-0 items-center gap-1 overflow-hidden px-2 text-left outline-none focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-ink-3">
        {display}
      </RP.Trigger>
      <RP.Portal>
        <RP.Content align="start" sideOffset={2} collisionPadding={12} className="pop-in z-50 flex w-64 flex-col rounded-md border border-line bg-canvas p-1">
          {children}
        </RP.Content>
      </RP.Portal>
    </RP.Root>
  );
}

const pickItem = "flex min-h-8 w-full items-center gap-2 rounded-xs px-2 text-left text-base text-ink-2 outline-none hover:text-ink focus-visible:text-ink focus-visible:outline-1 focus-visible:outline-ink-3";

function OptionPicker({ prop, value, onChange, onOptions, label }: { prop: Prop; value: unknown; onChange: (v: unknown) => void; onOptions: (o: PropOption[]) => Promise<unknown>; label: string }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const multi = prop.type === "multi_select";
  const selected = multi ? (Array.isArray(value) ? (value as string[]) : []) : value ? [value as string] : [];
  const shown = prop.options.filter((o) => o.name.toLowerCase().includes(q.trim().toLowerCase()));
  const exact = prop.options.find((o) => o.name.toLowerCase() === q.trim().toLowerCase());
  const pick = (id: string) => {
    if (multi) onChange(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);
    else {
      onChange(selected[0] === id ? null : id);
      setOpen(false);
    }
    setQ("");
  };
  const create = async () => {
    const name = q.trim();
    if (!name) return;
    const option: PropOption = { id: crypto.randomUUID().slice(0, 8), name, color: nextColor(prop.options) };
    setQ("");
    await onOptions([...prop.options, option]);
    if (multi) onChange([...selected, option.id]);
    else {
      onChange(option.id);
      setOpen(false);
    }
  };
  return (
    <Picker
      label={label}
      open={open}
      setOpen={(o) => (setOpen(o), setQ(""))}
      display={selected.map((id) => prop.options.find((o) => o.id === id)).filter((o): o is PropOption => Boolean(o)).map((o) => <OptionChip key={o.id} option={o} />)}
    >
      <input
        autoFocus
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Enter") return;
          e.preventDefault();
          if (exact) pick(exact.id);
          else if (q.trim()) void create();
        }}
        placeholder={prop.options.length ? "Search or create an option" : "Type to create an option"}
        maxLength={100}
        aria-label="Search or create an option"
        className="mb-1 h-8 w-full border-b border-line bg-transparent px-2 text-base text-ink outline-none placeholder:text-ink-3"
      />
      <div className="flex max-h-64 flex-col overflow-y-auto">
        {shown.map((o) => (
          <button key={o.id} type="button" className={pickItem} onClick={() => pick(o.id)} aria-pressed={selected.includes(o.id)}>
            <span className="flex min-w-0 flex-1">
              <OptionChip option={o} />
            </span>
            {selected.includes(o.id) ? <IconCheck size={14} className="text-ink" /> : null}
          </button>
        ))}
        {q.trim() && !exact ? (
          <button type="button" className={pickItem} onClick={() => void create()}>
            Create <OptionChip option={{ id: "new", name: q.trim(), color: nextColor(prop.options) }} />
          </button>
        ) : null}
        {!shown.length && !q.trim() ? <p className="px-2 py-1.5 text-sm text-ink-3">No options yet.</p> : null}
      </div>
    </Picker>
  );
}

function PersonPicker({ people, value, onChange, label }: { people: Person[]; value: string[]; onChange: (v: unknown) => void; label: string }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const names = value.map((id) => people.find((p) => p.id === id)?.name ?? "Former member");
  const shown = people.filter((p) => p.name.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <Picker label={label} open={open} setOpen={(o) => (setOpen(o), setQ(""))} display={<span className="truncate text-ink-2">{names.join(", ")}</span>}>
      <input
        autoFocus
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Search people"
        aria-label="Search people"
        className="mb-1 h-8 w-full border-b border-line bg-transparent px-2 text-base text-ink outline-none placeholder:text-ink-3"
      />
      <div className="flex max-h-64 flex-col overflow-y-auto">
        {shown.map((p) => {
          const on = value.includes(p.id);
          return (
            <button key={p.id} type="button" className={pickItem} aria-pressed={on} onClick={() => onChange(on ? value.filter((x) => x !== p.id) : [...value, p.id])}>
              <span className="flex-1 truncate">{p.name}</span>
              {on ? <IconCheck size={14} className="text-ink" /> : null}
            </button>
          );
        })}
        {!shown.length ? <p className="px-2 py-1.5 text-sm text-ink-3">No one matches.</p> : null}
      </div>
    </Picker>
  );
}
