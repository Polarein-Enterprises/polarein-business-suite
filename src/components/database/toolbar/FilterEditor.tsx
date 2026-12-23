"use client";

/*
 * Filter popover: nested and/or groups up to 3 levels, every operator per type, "Me" for people and
 * relative dates. Edits apply after a short pause (and on close), so typing a value doesn't save per key.
 */
import { useTranslations } from "next-intl";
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
const STATUS_GROUPS = ["todo", "in_progress", "complete"] as const;

export const countConditions = (g: FilterGroup): number => g.children.reduce((n, c) => n + (isGroup(c) ? countConditions(c) : 1), 0);

export function FilterEditor({ props, people, filter, onChange, disabled, partHidden }: { props: Prop[]; people: Person[]; filter: FilterGroup; onChange: (f: FilterGroup) => void; disabled?: boolean; /** It also has conditions on columns hidden from this person. */ partHidden?: boolean }) {
  const t = useTranslations("databaseViews");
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
          <span className="max-sm:sr-only">{t("filter.button")}</span>{n ? <span className="num opacity-75">{n}</span> : null}
        </Button>
      </RP.Trigger>
      <RP.Portal>
        <RP.Content align="end" sideOffset={4} collisionPadding={12} className={widePopClass} aria-label={t("filter.popover")}>
          {partHidden ? <p className="mb-1.5 text-sm text-ink-3">{t("filter.partHidden")}</p> : null}
          {draft.children.length || partHidden ? null : <p className="text-sm text-ink-3">{t("filter.empty")}</p>}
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

/** Also the alert rule form's conditions (components/automations/alerts). */
export function GroupBox({ group, depth, props, people, onChange, onRemove }: { group: FilterGroup; depth: number; props: Prop[]; people: Person[]; onChange: (g: FilterGroup) => void; onRemove?: () => void }) {
  const t = useTranslations("databaseViews");
  const set = (i: number, c: Condition | FilterGroup) => onChange({ ...group, children: group.children.map((x, j) => (j === i ? c : x)) });
  const remove = (i: number) => onChange({ ...group, children: group.children.filter((_, j) => j !== i) });
  return (
    <div className={cx("flex flex-col gap-2", depth > 1 && "rounded-md bg-surface p-2")}>
      {group.children.map((c, i) => (
        <div key={i} className="flex items-start gap-2">
          <span className="flex h-8 w-16 shrink-0 items-center text-sm text-ink-3">
            {i === 0 ? (
              t("filter.where")
            ) : i === 1 ? (
              <select aria-label={t("filter.match")} value={group.op} onChange={(e) => onChange({ ...group, op: e.target.value as "and" | "or" })} className={cx(selectClass, "w-16")}>
                <option value="and">{t("filter.and")}</option>
                <option value="or">{t("filter.or")}</option>
              </select>
            ) : group.op === "and" ? (
              t("filter.and")
            ) : (
              t("filter.or")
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
        <button type="button" className={cx(typeItem, "w-auto max-sm:min-h-11")} onClick={() => onChange({ ...group, children: [...group.children, newCondition(props)] })}>
          <IconPlus size={14} /> {t("filter.addRule")}
        </button>
        {depth < MAX_DEPTH ? (
          <button type="button" className={cx(typeItem, "w-auto max-sm:min-h-11")} onClick={() => onChange({ ...group, children: [...group.children, { op: "and", children: [newCondition(props)] }] })}>
            <IconPlus size={14} /> {t("filter.addGroup")}
          </button>
        ) : null}
        {onRemove ? (
          <button type="button" className={cx(typeItem, "ml-auto w-auto max-sm:min-h-11")} onClick={onRemove}>
            <IconClose size={14} /> {t("filter.removeGroup")}
          </button>
        ) : null}
      </div>
    </div>
  );
}

function ConditionRow({ c, props, people, onChange, onRemove }: { c: Condition; props: Prop[]; people: Person[]; onChange: (c: Condition) => void; onRemove: () => void }) {
  const t = useTranslations("databaseViews");
  const prop = props.find((p) => p.id === c.propId);
  const ops = prop ? OPS[kindOf(prop)] : [];
  return (
    <div className="flex flex-wrap items-center gap-2">
      <select
        aria-label={t("filter.property")}
        value={c.propId}
        onChange={(e) => {
          const p = props.find((x) => x.id === e.target.value);
          if (p) onChange({ propId: p.id, op: OPS[kindOf(p)][0] });
        }}
        className={cx(selectClass, "w-36")}
      >
        {prop ? null : <option value={c.propId}>{t("filter.deletedProperty")}</option>}
        {props.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
      <select aria-label={t("filter.condition")} value={c.op} onChange={(e) => onChange({ ...c, op: e.target.value as FilterOp, value: undefined })} className={cx(selectClass, "w-36")}>
        {ops.map((o) => (
          <option key={o} value={o}>
            {t(`op.${o}`)}
          </option>
        ))}
      </select>
      {prop && !NO_VALUE.includes(c.op) ? <ValueInput prop={prop} op={c.op} value={c.value} people={people} onChange={(value) => onChange({ ...c, value })} /> : null}
      <button type="button" aria-label={t("filter.removeRule")} onClick={onRemove} className="ml-auto inline-flex size-8 items-center justify-center rounded-sm text-ink-3 hover:bg-hover hover:text-ink pointer-coarse:size-11">
        <IconClose size={14} />
      </button>
    </div>
  );
}

function ValueInput({ prop, op, value, people, onChange }: { prop: Prop; op: FilterOp; value: unknown; people: Person[]; onChange: (v: unknown) => void }) {
  const t = useTranslations("databaseViews");
  const kind = kindOf(prop);
  const cls = cx(selectClass, "w-40");
  if (kind === "status" && (op === "group_is" || op === "group_is_not"))
    return (
      <select aria-label={t("filter.value")} value={String(value ?? "")} onChange={(e) => onChange(e.target.value || undefined)} className={cls}>
        <option value="">{t("filter.choose")}</option>
        {STATUS_GROUPS.map((k) => (
          <option key={k} value={k}>
            {t(`filter.statusGroup.${k}`)}
          </option>
        ))}
      </select>
    );
  if (kind === "select" || kind === "status" || prop.type === "multi_select")
    return (
      <select aria-label={t("filter.value")} value={String(value ?? "")} onChange={(e) => onChange(e.target.value || undefined)} className={cls}>
        <option value="">{t("filter.choose")}</option>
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
      <select aria-label={t("filter.value")} value={v} onChange={(e) => onChange(e.target.value === ME ? { token: "me" } : e.target.value || undefined)} className={cls}>
        <option value="">{t("filter.choose")}</option>
        <option value={ME}>{t("filter.me")}</option>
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
          <span className="text-sm text-ink-3">{t("filter.between")}</span>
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
            title={t("filter.myCompanyTip")}
          >
            {t("filter.myCompany")}
          </button>
        ) : null}
        {!isCo ? (
          <input
            aria-label={t("filter.rowId")}
            value={value === undefined || value === null ? "" : String(value)}
            onChange={(e) => onChange(e.target.value || undefined)}
            placeholder={t("filter.rowIdPlaceholder")}
            className={cx(inputClass, "w-28")}
          />
        ) : null}
      </div>
    );
  }
  return (
    <input
      aria-label={t("filter.value")}
      type={kind === "number" ? "number" : "text"}
      value={value === undefined || value === null ? "" : String(value)}
      onChange={(e) => onChange(e.target.value === "" ? undefined : kind === "number" ? Number(e.target.value) : e.target.value)}
      className={cx(inputClass, "w-40")}
    />
  );
}

/** A date or a relative date ("Today", "This month", "Past 7 days"). */
function DateValue({ value, onChange, relativeOnly }: { value: unknown; onChange: (v: unknown) => void; relativeOnly?: boolean }) {
  const t = useTranslations("databaseViews");
  const rel = (value as { relative?: RelativeDate; n?: number } | null)?.relative;
  const mode = rel ?? (relativeOnly ? "" : "exact");
  return (
    <span className="flex items-center gap-2">
      <select
        aria-label={t("filter.date")}
        value={mode}
        onChange={(e) => {
          const m = e.target.value;
          onChange(m === "exact" || m === "" ? undefined : { relative: m, ...(m === "past_days" || m === "next_days" ? { n: 7 } : {}) });
        }}
        className={cx(selectClass, "w-32")}
      >
        {relativeOnly ? <option value="">{t("filter.choose")}</option> : <option value="exact">{t("filter.exactDate")}</option>}
        {RELATIVE_DATES.map((r) => (
          <option key={r} value={r}>
            {t(`filter.relative.${r}`)}
          </option>
        ))}
      </select>
      {mode === "exact" ? (
        <input aria-label={t("filter.dateValue")} type="date" value={typeof value === "string" ? value : ""} onChange={(e) => onChange(e.target.value || undefined)} className={cx(inputClass, "w-36")} />
      ) : rel === "past_days" || rel === "next_days" ? (
        <input
          aria-label={t("filter.days")}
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
