"use client";

/*
 * Filter popover: nested and/or groups up to 3 levels, every operator per type, "Me" for people and
 * relative dates. Edits apply after a short pause (and on close), so typing a value doesn't save per key.
 */
import { Popover as RP } from "radix-ui";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { cx } from "@/components/ui/cx";
import { IconClose, IconFilter, IconPlus } from "@/components/ui/icons";
import type { Prop } from "@/lib/props/types";
import {
  isGroup,
  kindOf,
  MAX_DEPTH,
  NO_VALUE,
  OP_LABEL,
  OPS,
  RELATIVE_DATES,
  type Condition,
  type FilterGroup,
  type FilterOp,
  type RelativeDate,
} from "@/lib/views/spec";
import type { Person } from "../cells";
import { activeTrigger, inputClass, selectClass, typeItem, widePopClass } from "./styles";

/**
 * AC-10 "My company" relation filter. Off until a client-to-company data model exists: nothing maps a
 * signed-in person to a company row yet, so the token can only fail closed (apply.ts). What AC-10 should
 * mean is open with the owner.
 */
const MY_COMPANY_FILTER = false;

const ME = "@me";
const REL_LABEL: Record<RelativeDate, string> = {
  today: "Today", tomorrow: "Tomorrow", yesterday: "Yesterday", this_week: "This week", last_week: "Last week", next_week: "Next week",
  this_month: "This month", last_month: "Last month", next_month: "Next month", this_year: "This year", past_days: "Past N days", next_days: "Next N days",
};
const STATUS_GROUPS = [["todo", "To-do"], ["in_progress", "In progress"], ["complete", "Complete"]] as const;

export const countConditions = (g: FilterGroup): number => g.children.reduce((n, c) => n + (isGroup(c) ? countConditions(c) : 1), 0);

export function FilterEditor({ props, people, filter, onChange, disabled }: { props: Prop[]; people: Person[]; filter: FilterGroup; onChange: (f: FilterGroup) => void; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(filter);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const pending = useRef<FilterGroup | null>(null);
  const flush = () => {
    clearTimeout(timer.current);
    if (pending.current) onChange(pending.current);
    pending.current = null;
  };
  const change = (f: FilterGroup) => {
    setDraft(f);
    pending.current = f;
    clearTimeout(timer.current);
    timer.current = setTimeout(flush, 500);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  const n = countConditions(filter);
  return (
    <RP.Root
      open={open}
      onOpenChange={(o) => {
        if (o) setDraft(filter);
        else flush();
        setOpen(o);
      }}
    >
      <RP.Trigger asChild>
        <Button size="sm" variant="ghost" icon={<IconFilter size={14} />} disabled={disabled} className={cx(n && activeTrigger)}>
          Filter{n ? <span className="num opacity-75">{n}</span> : null}
        </Button>
      </RP.Trigger>
      <RP.Portal>
        <RP.Content align="end" sideOffset={4} collisionPadding={12} className={widePopClass} aria-label="Filters">
          {draft.children.length ? null : <p className="text-sm text-ink-3">No filters. Rows show when they match every rule you add here.</p>}
          <GroupBox group={draft} depth={1} props={props} people={people} onChange={change} />
        </RP.Content>
      </RP.Portal>
    </RP.Root>
  );
}

function newCondition(props: Prop[]): Condition {
  const p = props.find((x) => x.type !== "title") ?? props[0];
  return { propId: p?.id ?? "", op: p ? OPS[kindOf(p)][0] : "contains" };
}

function GroupBox({ group, depth, props, people, onChange, onRemove }: { group: FilterGroup; depth: number; props: Prop[]; people: Person[]; onChange: (g: FilterGroup) => void; onRemove?: () => void }) {
  const set = (i: number, c: Condition | FilterGroup) => onChange({ ...group, children: group.children.map((x, j) => (j === i ? c : x)) });
  const remove = (i: number) => onChange({ ...group, children: group.children.filter((_, j) => j !== i) });
  return (
    <div className={cx("flex flex-col gap-2", depth > 1 && "rounded-md bg-surface p-2")}>
      {group.children.map((c, i) => (
        <div key={i} className="flex items-start gap-2">
          <span className="flex h-8 w-16 shrink-0 items-center text-sm text-ink-3">
            {i === 0 ? (
              "Where"
            ) : i === 1 ? (
              <select aria-label="Match" value={group.op} onChange={(e) => onChange({ ...group, op: e.target.value as "and" | "or" })} className={cx(selectClass, "w-16")}>
                <option value="and">And</option>
                <option value="or">Or</option>
              </select>
            ) : group.op === "and" ? (
              "And"
            ) : (
              "Or"
            )}
          </span>
          <div className="min-w-0 flex-1">
            {isGroup(c) ? (
              <GroupBox group={c} depth={depth + 1} props={props} people={people} onChange={(g) => set(i, g)} onRemove={() => remove(i)} />
            ) : (
              <ConditionRow c={c} props={props} people={people} onChange={(x) => set(i, x)} onRemove={() => remove(i)} />
            )}
          </div>
        </div>
      ))}
      <div className="flex flex-wrap items-center gap-1">
        <button type="button" className={cx(typeItem, "w-auto")} onClick={() => onChange({ ...group, children: [...group.children, newCondition(props)] })}>
          <IconPlus size={14} /> Add filter rule
        </button>
        {depth < MAX_DEPTH ? (
          <button type="button" className={cx(typeItem, "w-auto")} onClick={() => onChange({ ...group, children: [...group.children, { op: "and", children: [newCondition(props)] }] })}>
            <IconPlus size={14} /> Add filter group
          </button>
        ) : null}
        {onRemove ? (
          <button type="button" className={cx(typeItem, "ml-auto w-auto")} onClick={onRemove}>
            <IconClose size={14} /> Remove group
          </button>
        ) : null}
      </div>
    </div>
  );
}

function ConditionRow({ c, props, people, onChange, onRemove }: { c: Condition; props: Prop[]; people: Person[]; onChange: (c: Condition) => void; onRemove: () => void }) {
  const prop = props.find((p) => p.id === c.propId);
  const ops = prop ? OPS[kindOf(prop)] : [];
  return (
    <div className="flex flex-wrap items-center gap-2">
      <select
        aria-label="Property"
        value={c.propId}
        onChange={(e) => {
          const p = props.find((x) => x.id === e.target.value);
          if (p) onChange({ propId: p.id, op: OPS[kindOf(p)][0] });
        }}
        className={cx(selectClass, "w-36")}
      >
        {prop ? null : <option value={c.propId}>Deleted property</option>}
        {props.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
      <select aria-label="Condition" value={c.op} onChange={(e) => onChange({ ...c, op: e.target.value as FilterOp, value: undefined })} className={cx(selectClass, "w-36")}>
        {ops.map((o) => (
          <option key={o} value={o}>
            {OP_LABEL[o]}
          </option>
        ))}
      </select>
      {prop && !NO_VALUE.includes(c.op) ? <ValueInput prop={prop} op={c.op} value={c.value} people={people} onChange={(value) => onChange({ ...c, value })} /> : null}
      <button type="button" aria-label="Remove filter rule" onClick={onRemove} className="ml-auto inline-flex size-8 items-center justify-center rounded-sm text-ink-3 hover:bg-hover hover:text-ink">
        <IconClose size={14} />
      </button>
    </div>
  );
}

function ValueInput({ prop, op, value, people, onChange }: { prop: Prop; op: FilterOp; value: unknown; people: Person[]; onChange: (v: unknown) => void }) {
  const kind = kindOf(prop);
  const cls = cx(selectClass, "w-40");
  if (kind === "status" && (op === "group_is" || op === "group_is_not"))
    return (
      <select aria-label="Value" value={String(value ?? "")} onChange={(e) => onChange(e.target.value || undefined)} className={cls}>
        <option value="">Choose…</option>
        {STATUS_GROUPS.map(([k, l]) => (
          <option key={k} value={k}>
            {l}
          </option>
        ))}
      </select>
    );
  if (kind === "select" || kind === "status" || prop.type === "multi_select")
    return (
      <select aria-label="Value" value={String(value ?? "")} onChange={(e) => onChange(e.target.value || undefined)} className={cls}>
        <option value="">Choose…</option>
        {prop.options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </select>
    );
  if (prop.type === "person" || prop.type === "created_by" || prop.type === "edited_by") {
    const v = (value as { token?: string } | null)?.token === "me" ? ME : String(value ?? "");
    return (
      <select aria-label="Value" value={v} onChange={(e) => onChange(e.target.value === ME ? { token: "me" } : e.target.value || undefined)} className={cls}>
        <option value="">Choose…</option>
        <option value={ME}>Me</option>
        {people.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
    );
  }
  if (kind === "date") {
    if (op === "between") {
      const [a, b] = Array.isArray(value) ? value : [undefined, undefined];
      return (
        <span className="flex items-center gap-2">
          <DateValue value={a} onChange={(x) => onChange([x, b])} />
          <span className="text-sm text-ink-3">and</span>
          <DateValue value={b} onChange={(x) => onChange([a, x])} />
        </span>
      );
    }
    return <DateValue value={value} onChange={onChange} relativeOnly={op === "relative"} />;
  }
  if (prop.type === "relation") {
    const isCo = (value as { token?: string } | null)?.token === "my_company";
    return (
      <div className="flex items-center gap-1">
        {/* Shown only behind the flag, or to clear a filter that already uses it. */}
        {MY_COMPANY_FILTER || isCo ? (
          <button
            type="button"
            onClick={() => onChange(isCo ? undefined : { token: "my_company" })}
            className={cx("h-8 rounded-sm px-2 text-sm font-medium", isCo ? "bg-accent-soft text-accent-text" : "text-ink-3 hover:bg-hover hover:text-ink")}
            title="Filter rows matching the signed-in client company (AC-10)"
          >
            My company
          </button>
        ) : null}
        {!isCo ? (
          <input
            aria-label="Row id"
            value={value === undefined || value === null ? "" : String(value)}
            onChange={(e) => onChange(e.target.value || undefined)}
            placeholder="Row id…"
            className={cx(inputClass, "w-28")}
          />
        ) : null}
      </div>
    );
  }
  return (
    <input
      aria-label="Value"
      type={kind === "number" ? "number" : "text"}
      value={value === undefined || value === null ? "" : String(value)}
      onChange={(e) => onChange(e.target.value === "" ? undefined : kind === "number" ? Number(e.target.value) : e.target.value)}
      className={cx(inputClass, "w-40")}
    />
  );
}

/** A date or a relative date ("Today", "This month", "Past 7 days"). */
function DateValue({ value, onChange, relativeOnly }: { value: unknown; onChange: (v: unknown) => void; relativeOnly?: boolean }) {
  const rel = (value as { relative?: RelativeDate; n?: number } | null)?.relative;
  const mode = rel ?? (relativeOnly ? "" : "exact");
  return (
    <span className="flex items-center gap-2">
      <select
        aria-label="Date"
        value={mode}
        onChange={(e) => {
          const m = e.target.value;
          onChange(m === "exact" || m === "" ? undefined : { relative: m, ...(m === "past_days" || m === "next_days" ? { n: 7 } : {}) });
        }}
        className={cx(selectClass, "w-32")}
      >
        {relativeOnly ? <option value="">Choose…</option> : <option value="exact">Exact date</option>}
        {RELATIVE_DATES.map((r) => (
          <option key={r} value={r}>
            {REL_LABEL[r]}
          </option>
        ))}
      </select>
      {mode === "exact" ? (
        <input aria-label="Date value" type="date" value={typeof value === "string" ? value : ""} onChange={(e) => onChange(e.target.value || undefined)} className={cx(inputClass, "w-36")} />
      ) : rel === "past_days" || rel === "next_days" ? (
        <input
          aria-label="Number of days"
          type="number"
          min={1}
          max={365}
          value={(value as { n?: number }).n ?? 7}
          onChange={(e) => onChange({ relative: rel, n: Math.max(1, Math.min(365, Number(e.target.value) || 1)) })}
          className={cx(inputClass, "w-20")}
        />
      ) : null}
    </span>
  );
}
