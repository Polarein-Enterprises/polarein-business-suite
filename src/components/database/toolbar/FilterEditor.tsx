"use client";

/*
 * Filter popover: nested and/or groups up to 3 levels, every operator per type, "Me" for people and
 * relative dates. Edits apply after a short pause (and on close), so typing a value doesn't save per key.
 */
import { useTranslations } from "next-intl";
import { Popover as RP } from "radix-ui";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Avatar } from "@/components/ui/Avatar";
import { Button } from "@/components/ui/Button";
import { cx } from "@/components/ui/cx";
import { IconCheck, IconClose, IconFilter, IconPlus } from "@/components/ui/icons";
import { parseKinds } from "@/lib/object-links";
import { TAG_BG, TAG_INK } from "@/lib/props/registry";
import type { Prop } from "@/lib/props/types";
import { searchLinkObjects, searchRelationTargets } from "@/server/relation-actions";
import {
  isGroup,
  kindOf,
  MANY_OPS,
  MAX_DAYS,
  MAX_DEPTH,
  NO_VALUE,
  opsFor,
  RELATIVE_DATES,
  type Condition,
  type FilterGroup,
  type FilterOp,
  type RelativeDate,
} from "@/lib/views/spec";
import type { Person } from "../cells";
import { countFinished, keepValue, unfinished } from "./logic";
import { activeTrigger, inputClass, popClass, selectClass, typeItem } from "./styles";

/** Wide enough for a condition on one line, two groups deep. */
const filterPopClass = popClass.replace("w-72", "w-[min(48rem,calc(100vw-24px))]");
/** A value box that waits for its value: quiet, but plainly not done. */
const waiting = "border-dashed border-ink-4! text-ink-3";
/** "Add filter rule" and its neighbours: as wide as their words, so they share a line. */
const groupButton = cx(typeItem.replace("w-full", "w-auto"), "max-md:min-h-11");
const DAY_COUNTS: RelativeDate[] = ["past_days", "next_days", "days_ago", "days_from_now"];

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
  const n = countFinished(filter); // a condition without a value doesn't filter yet, so it isn't counted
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
        <RP.Content align="end" sideOffset={4} collisionPadding={12} className={cx(filterPopClass, "max-h-(--radix-popover-content-available-height) overflow-y-auto")} aria-label={t("filter.popover")}>
          {partHidden ? <p className="mb-1.5 text-sm text-ink-3">{t("filter.partHidden")}</p> : null}
          {draft.children.length || partHidden ? null : <p className="text-sm text-ink-3">{t("filter.empty")}</p>}
          <GroupBox group={draft} depth={1} props={props} people={people} onChange={change} />
        </RP.Content>
      </RP.Portal>
    </RP.Root>
  );
}

function newCondition(props: Prop[]): Condition {
  const p = props.find((x) => x.type === "title") ?? props[0];
  return { propId: p?.id ?? "", op: p ? opsFor(p)[0] : "contains" };
}

/** Also the alert rule form's conditions (components/automations/alerts). */
export function GroupBox({ group, depth, props, people, onChange, onRemove }: { group: FilterGroup; depth: number; props: Prop[]; people: Person[]; onChange: (g: FilterGroup) => void; onRemove?: () => void }) {
  const t = useTranslations("databaseViews");
  const set = (i: number, c: Condition | FilterGroup) => onChange({ ...group, children: group.children.map((x, j) => (j === i ? c : x)) });
  const remove = (i: number) => onChange({ ...group, children: group.children.filter((_, j) => j !== i) });
  return (
    <div className={cx("flex min-w-0 flex-col gap-2", depth > 1 && "rounded-md bg-surface p-2")}>
      {group.children.map((c, i) => (
        // Phones: the joining word sits above its condition, and each condition is its own box.
        <div key={i} className={cx("flex min-w-0 flex-col gap-1 md:flex-row md:items-start md:gap-2", !isGroup(c) && "max-md:rounded-md max-md:border max-md:border-line max-md:p-2")}>
          <span className="flex shrink-0 items-center text-sm text-ink-2 md:h-8 md:w-20">
            {i === 0 ? (
              t("filter.where")
            ) : i === 1 ? (
              <select aria-label={t("filter.match")} value={group.op} onChange={(e) => onChange({ ...group, op: e.target.value as "and" | "or" })} className={cx(selectClass, "w-24 md:w-20")}>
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
        <button type="button" className={groupButton} onClick={() => onChange({ ...group, children: [...group.children, newCondition(props)] })}>
          <IconPlus size={14} /> {t("filter.addRule")}
        </button>
        {depth < MAX_DEPTH ? (
          <button type="button" className={groupButton} onClick={() => onChange({ ...group, children: [...group.children, { op: "and", children: [newCondition(props)] }] })}>
            <IconPlus size={14} /> {t("filter.addGroup")}
          </button>
        ) : null}
        {onRemove ? (
          <button type="button" className={cx(groupButton, "ml-auto")} onClick={onRemove}>
            <IconClose size={14} /> {t("filter.removeGroup")}
          </button>
        ) : null}
      </div>
    </div>
  );
}

/**
 * One condition: column, operator, value, remove. On one line where there is room (its own width, not the window's), else column
 * and operator above the value. Shared by the table filter, alerts, workflow conditions and a view's colour rules.
 */
export function ConditionRow({ c, props, people, onChange, onRemove }: { c: Condition; props: Prop[]; people: Person[]; onChange: (c: Condition) => void; onRemove: () => void }) {
  const t = useTranslations("databaseViews");
  const prop = props.find((p) => p.id === c.propId);
  const ops = prop ? opsFor(prop) : [];
  const hasValue = Boolean(prop) && !NO_VALUE.includes(c.op);
  const wide = hasValue && c.op === "between";
  return (
    <div className="@container min-w-0" title={hasValue && unfinished(c) ? t("filter.notYet") : undefined}>
      <div className={cx("grid items-center gap-2", hasValue ? "grid-cols-2" : "grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]", "@[30rem]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.9fr)]")}>
        <select
          aria-label={t("filter.property")}
          value={c.propId}
          onChange={(e) => {
            const p = props.find((x) => x.id === e.target.value);
            if (p) onChange({ propId: p.id, op: opsFor(p)[0] });
          }}
          className={cx(selectClass, "w-full")}
        >
          {prop ? null : <option value={c.propId}>{t("filter.deletedProperty")}</option>}
          {props.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <select
          aria-label={t("filter.condition")}
          value={c.op}
          onChange={(e) => {
            const op = e.target.value as FilterOp;
            onChange({ ...c, op, value: keepValue(c.op, op, c.value, prop ? kindOf(prop) === "date" : false) });
          }}
          className={cx(selectClass, "w-full")}
        >
          {ops.map((o) => (
            <option key={o} value={o}>
              {t(`op.${o === "any_of" && prop?.type === "multi_select" ? "contains_any" : o}`)}
            </option>
          ))}
        </select>
        <div className={cx("flex min-w-0 items-center gap-2", wide ? "col-span-full" : hasValue && "col-span-2", !wide && "@[30rem]:col-span-1")}>
          {prop && hasValue ? <ValueInput prop={prop} op={c.op} value={c.value} people={people} onChange={(value) => onChange({ ...c, value })} /> : null}
          <button type="button" aria-label={t("filter.removeRule")} onClick={onRemove} className="ml-auto inline-flex size-8 shrink-0 items-center justify-center rounded-sm text-ink-3 hover:bg-hover hover:text-ink max-md:size-11 pointer-coarse:size-11">
            <IconClose size={14} />
          </button>
        </div>
      </div>
    </div>
  );
}

function ValueInput({ prop, op, value, people, onChange }: { prop: Prop; op: FilterOp; value: unknown; people: Person[]; onChange: (v: unknown) => void }) {
  const t = useTranslations("databaseViews");
  const kind = kindOf(prop);
  const cls = (blank: boolean) => cx(selectClass, "min-w-0 flex-1", blank && waiting);
  const isPerson = prop.type === "person" || prop.type === "created_by" || prop.type === "edited_by";
  const hasOptions = kind === "select" || kind === "status" || prop.type === "multi_select";
  if (kind === "status" && (op === "group_is" || op === "group_is_not")) {
    const v = STATUS_GROUPS.find((k) => k === value) ?? "";
    return (
      <select aria-label={t("filter.value")} value={v} onChange={(e) => onChange(e.target.value || undefined)} className={cls(!v)}>
        <option value="">{t("filter.chooseValue")}</option>
        {STATUS_GROUPS.map((k) => (
          <option key={k} value={k}>
            {t(`filter.statusGroup.${k}`)}
          </option>
        ))}
      </select>
    );
  }
  if (MANY_OPS.includes(op) && (hasOptions || isPerson)) {
    const items: PickItem[] = hasOptions
      ? prop.options.map((o) => ({ key: o.id, value: o.id, node: <Chip name={o.name} color={o.color} /> }))
      : [{ key: ME, value: { token: "me" }, node: t("filter.me") }, ...people.map((p) => ({ key: p.id, value: p.id as unknown, node: <PersonMark p={p} /> }))];
    const keys = (Array.isArray(value) ? value : []).map((x) => ((x as { token?: string } | null)?.token === "me" ? ME : String(x)));
    return <MultiPick items={items} keys={keys} onChange={(next) => onChange(next.length ? next : undefined)} />;
  }
  if (hasOptions) {
    // Text typed into an old colour rule is no option: it never matched, so it shows as not chosen.
    const v = prop.options.some((o) => o.id === value) ? String(value) : "";
    return (
      <select aria-label={t("filter.value")} value={v} onChange={(e) => onChange(e.target.value || undefined)} className={cls(!v)}>
        <option value="">{t("filter.chooseValue")}</option>
        {prop.options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </select>
    );
  }
  if (isPerson) {
    const v = (value as { token?: string } | null)?.token === "me" ? ME : people.some((p) => p.id === value) ? String(value) : "";
    return (
      <select aria-label={t("filter.value")} value={v} onChange={(e) => onChange(e.target.value === ME ? { token: "me" } : e.target.value || undefined)} className={cls(!v)}>
        <option value="">{t("filter.chooseValue")}</option>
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
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <DateValue value={a} onChange={(x) => onChange([x, b])} />
          <span className="basis-full text-sm text-ink-3 @[30rem]:basis-auto">{t("filter.between")}</span>
          <DateValue value={b} onChange={(x) => onChange([a, x])} />
        </span>
      );
    }
    return <DateValue value={value} onChange={onChange} relativeOnly={op === "relative"} />;
  }
  if (prop.type === "relation") {
    const isCo = (value as { token?: string } | null)?.token === "my_company";
    return (
      <div className="flex min-w-0 flex-1 items-center gap-1">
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
        {!isCo ? <RowPick prop={prop} value={value} onChange={onChange} /> : null}
      </div>
    );
  }
  const blank = value === undefined || value === null || value === "";
  if (kind === "number") return <NumBox aria-label={t("filter.value")} value={blank || !Number.isFinite(Number(value)) ? undefined : Number(value)} onValue={onChange} placeholder={t("filter.typeValue")} className={cx(inputClass, "num min-w-0 flex-1", blank && waiting)} />;
  return <input aria-label={t("filter.value")} type="text" value={blank ? "" : String(value)} onChange={(e) => onChange(e.target.value === "" ? undefined : e.target.value)} placeholder={t("filter.typeValue")} className={cx(inputClass, "min-w-0 flex-1", blank && "border-dashed border-ink-4!")} />;
}

/** A number box that can be emptied and typed freely ("-", "1."): it keeps the typed text and passes on a number, or nothing while there is none; `ok` says which numbers count. */
function NumBox({ value, onValue, ok, ...rest }: { value: number | undefined; onValue: (n: number | undefined) => void; ok?: (n: number) => boolean } & Omit<React.ComponentProps<"input">, "value" | "onChange" | "type">) {
  const [text, setText] = useState<string | null>(null);
  return (
    <input
      type="number"
      {...rest}
      value={text ?? (value === undefined ? "" : String(value))}
      onChange={(e) => {
        setText(e.target.value);
        const n = Number(e.target.value);
        if (!e.target.value.trim()) {
          if (!ok) onValue(undefined);
        } else if (Number.isFinite(n) && (!ok || ok(n))) onValue(n);
      }}
      onBlur={() => setText(null)}
    />
  );
}

/** An option in its colour, as the cells draw it (cells.tsx OptionChip; not imported: cells sits in an import ring with the column editor). */
const Chip = ({ name, color }: { name: string; color: string }) => (
  <span className="inline-flex h-5 min-w-0 max-w-full items-center rounded-xs px-1.5 text-sm font-medium" style={{ background: TAG_BG[color as keyof typeof TAG_BG] ?? TAG_BG.gray, color: TAG_INK[color as keyof typeof TAG_INK] ?? TAG_INK.gray }}>
    <span className="truncate">{name}</span>
  </span>
);

const PersonMark = ({ p }: { p: Person }) => (
  <span className="flex min-w-0 items-center gap-1.5">
    <Avatar name={p.name} seed={p.id} size="xs" className="size-4 text-[8px]" />
    <span className="truncate">{p.name}</span>
  </span>
);

const pickRow = "flex min-h-8 w-full items-center gap-2 rounded-sm px-2 text-left text-base text-ink-2 outline-none transition-colors hover:bg-hover hover:text-ink focus-visible:bg-hover focus-visible:text-ink focus-visible:outline-1 focus-visible:outline-(--accent-mark) max-md:min-h-11";
const pickPop = "pop-in z-50 flex w-64 max-w-[calc(100vw-24px)] flex-col rounded-md bg-overlay p-1";
const pickList = "flex max-h-64 flex-col overflow-y-auto";

type PickItem = { key: string; value: unknown; node: ReactNode };
/** Several values for "is any of", "is none of" and "contains all of": a box of chips that opens a ticked list. */
function MultiPick({ items, keys, onChange }: { items: PickItem[]; keys: string[]; onChange: (values: unknown[]) => void }) {
  const t = useTranslations("databaseViews");
  const chosen = items.filter((i) => keys.includes(i.key));
  const toggle = (k: string) => onChange(items.filter((i) => (i.key === k) !== keys.includes(i.key)).map((i) => i.value));
  return (
    <RP.Root>
      <RP.Trigger aria-label={t("filter.value")} className={cx(selectClass, "flex min-w-0 flex-1 items-center gap-1 overflow-hidden text-left", !chosen.length && waiting)}>
        {chosen.length ? (
          <>
            {chosen.slice(0, 2).map((i) => (
              <span key={i.key} className="flex min-w-0 shrink items-center text-sm">
                {i.node}
              </span>
            ))}
            {chosen.length > 2 ? <span className="num shrink-0 text-sm text-ink-3">{t("filter.more", { count: chosen.length - 2 })}</span> : null}
          </>
        ) : (
          <span className="truncate">{t("filter.chooseValue")}</span>
        )}
      </RP.Trigger>
      <RP.Portal>
        <RP.Content align="start" sideOffset={2} collisionPadding={12} className={pickPop}>
          <div className={pickList}>
            {items.map((i) => {
              const on = keys.includes(i.key);
              return (
                <button key={i.key} type="button" aria-pressed={on} onClick={() => toggle(i.key)} className={pickRow}>
                  <span className="flex min-w-0 flex-1 items-center">{i.node}</span>
                  {on ? <IconCheck size={14} className="shrink-0 text-accent-text" /> : null}
                </button>
              );
            })}
          </div>
        </RP.Content>
      </RP.Portal>
    </RP.Root>
  );
}

type RowOption = { id: string; title: string; iconEmoji: string | null };
/** Titles of rows met so far, by id. null: this person can't open it, so no title is shown. */
const rowTitles = new Map<string, string | null>();

/** A relation's value: one row of the related table, found by title, 30 at a time (as RelationCell). The filter keeps its id; the screen shows its title. */
function RowPick({ prop, value, onChange }: { prop: Prop; value: unknown; onChange: (v: unknown) => void }) {
  const t = useTranslations("databaseViews");
  const tr = useTranslations("database.relation");
  const targetDbId = prop.config?.relation?.databaseId;
  const kinds = prop.config?.links ? parseKinds(prop.config.links.kinds) : null;
  const id = typeof value === "string" ? value : "";
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [options, setOptions] = useState<RowOption[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [, redraw] = useState(0);
  const search = (cursor: number) =>
    kinds
      ? searchLinkObjects(kinds, q, cursor).then((r) => ({ rows: r.items.map((i): RowOption => ({ id: i.id, title: i.title, iconEmoji: i.iconEmoji })), next: r.next }))
      : searchRelationTargets(targetDbId!, q, cursor);

  // A saved id: its title, through the search that already matches a whole id (and only returns rows this person can open).
  // ponytail: a relation that links any object has no lookup by id, so its saved value reads "Hidden row" until picked again; add one if such filters get used.
  useEffect(() => {
    if (!id || rowTitles.has(id)) return;
    if (!targetDbId || kinds) return void (rowTitles.set(id, null), redraw((n) => n + 1));
    let live = true;
    searchRelationTargets(targetDbId, id)
      .then((r) => rowTitles.set(id, r.rows.find((x) => x.id === id)?.title ?? null))
      .catch(() => rowTitles.set(id, null))
      .finally(() => live && redraw((n) => n + 1));
    return () => void (live = false);
  }, [id, targetDbId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open || (!targetDbId && !kinds)) return;
    let live = true;
    setLoading(true);
    const timer = setTimeout(() => {
      search(0)
        .then((r) => live && (setOptions(r.rows), setNext(r.next)))
        .catch(() => live && (setOptions([]), setNext(null)))
        .finally(() => live && setLoading(false));
    }, q ? 120 : 0);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [open, targetDbId, q]); // eslint-disable-line react-hooks/exhaustive-deps

  const more = () => {
    if (next === null) return;
    setLoading(true);
    void search(next)
      .then((r) => (setOptions((o) => [...o, ...r.rows.filter((x) => !o.some((y) => y.id === x.id))]), setNext(r.next)))
      .finally(() => setLoading(false));
  };
  const pick = (o: RowOption) => {
    rowTitles.set(o.id, o.title);
    onChange(o.id === id ? undefined : o.id);
    setOpen(false);
  };
  const title = rowTitles.get(id);
  return (
    <RP.Root open={open} onOpenChange={(o) => (setOpen(o), setQ(""))}>
      <RP.Trigger aria-label={t("filter.row")} className={cx(selectClass, "min-w-0 flex-1 truncate text-left", !id && waiting)}>
        {!id ? t("filter.chooseValue") : title === undefined ? tr("loading") : title === null ? t("filter.hiddenRow") : title || tr("untitled")}
      </RP.Trigger>
      <RP.Portal>
        <RP.Content align="start" sideOffset={2} collisionPadding={12} className={pickPop}>
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={kinds ? tr("search") : tr("searchRows")} aria-label={tr("searchLabel")} className="mb-1 h-8 w-full border-b border-line bg-transparent px-2 text-base text-ink outline-none placeholder:text-ink-4 max-md:h-11" />
          <div className={pickList}>
            {options.map((o) => (
              <button key={o.id} type="button" aria-pressed={o.id === id} onClick={() => pick(o)} className={pickRow}>
                <span className="flex-1 truncate">
                  {o.iconEmoji ? `${o.iconEmoji} ` : ""}
                  {o.title || tr("untitled")}
                </span>
                {o.id === id ? <IconCheck size={14} className="shrink-0 text-accent-text" /> : null}
              </button>
            ))}
            {next !== null ? (
              <button type="button" onClick={more} disabled={loading} className={cx(pickRow, "text-sm text-ink-3")}>
                {loading ? tr("loading") : tr("loadMore")}
              </button>
            ) : null}
            {loading && !options.length ? <p className="px-2 py-1.5 text-sm text-ink-3">{tr("loading")}</p> : null}
            {!loading && !options.length ? <p className="px-2 py-1.5 text-sm text-ink-3">{tr("noMatch")}</p> : null}
          </div>
        </RP.Content>
      </RP.Portal>
    </RP.Root>
  );
}

/** A date or a relative date ("Today", "This month", "Past 7 days"). */
function DateValue({ value, onChange, relativeOnly }: { value: unknown; onChange: (v: unknown) => void; relativeOnly?: boolean }) {
  const t = useTranslations("databaseViews");
  const rel = (value as { relative?: RelativeDate; n?: number } | null)?.relative;
  const mode = rel ?? (relativeOnly ? "" : "exact");
  const date = typeof value === "string" ? value : "";
  return (
    <span className="flex min-w-0 flex-1 basis-full flex-wrap items-center gap-2 @[30rem]:basis-48">
      <select
        aria-label={t("filter.date")}
        value={mode}
        onChange={(e) => {
          const m = e.target.value as RelativeDate | "exact" | "";
          onChange(m === "exact" || m === "" ? undefined : { relative: m, ...(DAY_COUNTS.includes(m) ? { n: (value as { n?: number } | null)?.n ?? 7 } : {}) });
        }}
        className={cx(selectClass, "min-w-[7rem] flex-1", mode === "" && waiting)}
      >
        {relativeOnly ? <option value="">{t("filter.chooseValue")}</option> : <option value="exact">{t("filter.exactDate")}</option>}
        {RELATIVE_DATES.map((r) => (
          <option key={r} value={r}>
            {t(`filter.relative.${r}`)}
          </option>
        ))}
      </select>
      {mode === "exact" ? (
        <input aria-label={t("filter.dateValue")} type="date" value={date} onChange={(e) => onChange(e.target.value || undefined)} className={cx(inputClass, "min-w-[8.5rem] flex-1 basis-[8.5rem]", !date && waiting)} />
      ) : rel && DAY_COUNTS.includes(rel) ? (
        <NumBox aria-label={t("filter.days")} min={1} max={MAX_DAYS} value={(value as { n?: number }).n ?? 7} ok={(n) => Number.isInteger(n) && n >= 1 && n <= MAX_DAYS} onValue={(n) => onChange({ relative: rel, n })} className={cx(inputClass, "num w-16 shrink-0")} />
      ) : null}
    </span>
  );
}
