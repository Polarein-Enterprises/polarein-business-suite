"use client";

/* Cell editors and displays, one per property type. Shared by the table view, a row page's property list and component blocks. */
import { rowAssigned } from "./ShareRowPrompt";
import { useUserLocale } from "@/i18n/user-locale";
import { useTranslations } from "next-intl";
import { Popover as RP } from "radix-ui";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { lazy, memo, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { uuid } from "@/lib/uuid";
import type { PropOption, PropType } from "@/lib/props/types";
import { COLOR_VAR, dateConfig, isDurationValued, nextColor, TAG_BG, TAG_INK, numberFormatOf, REGISTRY, textOf, TIME_ZONE, valueOf, type AnyProp, type AnyRow, type FileValue, isDriveFile } from "@/lib/props/registry";
import katex from "katex";
import "katex/dist/katex.min.css";
import { formulaToLatex } from "@/lib/formula/latex";
import type { FormulaAst } from "@/lib/formula";
import { fillOf, formatDuration, formatNumber, parseDuration, parseNumber } from "@/lib/number-format";
import { say } from "@/lib/say";
import { ServiceLogo } from "@/components/ui/ServiceLogo";
import { uploadFile } from "@/lib/upload-client";
import {
  IconArrowUpRight,
  IconCalendar,
  IconCheck,
  IconCheckbox,
  IconClock,
  IconClose,
  IconDocument,
  IconFlag,
  IconInbox,
  IconLink,
  IconMeetings,
  IconMultiSelect,
  IconNumber,
  IconPlay,
  IconSigma,
  IconSelect,
  IconFormula,
  IconTable,
  IconStatus,
  IconText,
  IconUpload,
  IconUser,
  IconUsers,
  type IconProps,
} from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";
import { MentionText, useAtMention, useMentionParts } from "@/components/ui/AtMention";
import { notifyTextMentions } from "@/server/mention-actions";
import { DatePicker } from "@/components/ui/DatePicker";
import { OptionMenu } from "./OptionMenu";
import { DateReminder } from "./DateReminder"; // 4C
import { RelationCell, RelationDisplay, useGridReturn } from "./RelationCell"; // 3C
import type { LinkItem } from "@/server/relations";
import { rollupRows } from "@/server/database-actions";
import { RunActionButton } from "./ButtonConfig"; // 4B
import { buttonActionsListSchema } from "@/lib/buttons";
import { SubtableCell, useSlash } from "./SubtableCell";
import { isMore } from "@/lib/props/more";
import { MoreCell } from "./more/MoreCells";
import { MORE_ICON } from "./more/icons";
import { Avatar } from "@/components/ui/Avatar";
import type { LibraryOption } from "@/server/workspace-options";
import { safeHref } from "@/lib/safe-url";
import { useCreatedText, useLibrary } from "./option-library";
import { useErrorText } from "@/components/ui/useErrorText";

export type Person = { id: string; name: string };
type Prop = AnyProp;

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
  email: IconInbox,
  phone: IconMeetings,
  files: IconDocument,
  duration: IconClock,
  formula: IconFormula,
  relation: IconArrowUpRight,
  rollup: IconSigma,
  button: IconPlay,
  subtable: IconTable,
  created_time: IconClock,
  edited_time: IconClock,
  created_by: IconUser,
  edited_by: IconUsers,
  unique_id: IconFlag,
  ...MORE_ICON,
};

// Editing (focus): the cell lifts into a small overlay with the accent ring, like a popover over the grid.
const inputClass =
  "h-9 w-full min-w-0 bg-transparent px-2 text-ink-2 outline-none placeholder:text-ink-4 focus:rounded-sm focus:bg-overlay focus:text-ink focus:shadow-md focus:outline-1 focus:-outline-offset-1 focus:outline-(--accent-mark)";

/** An option: a soft tag-palette chip (fill + text at 4.5:1 or more), the same in every view. */
export function OptionChip({ option }: { option: PropOption }) {
  return (
    <span className="inline-flex h-5 max-w-full shrink-0 items-center rounded-xs px-1.5 text-sm font-medium" style={{ background: TAG_BG[option.color] ?? TAG_BG.gray, color: TAG_INK[option.color] ?? TAG_INK.gray }}>
      <span className="truncate">{option.name}</span>
    </span>
  );
}

/** Text-like input that keeps its own draft and saves on blur or Enter. Escape puts the saved value back. */
function DraftInput({
  value,
  onCommit,
  parse,
  invalid,
  onDone,
  slashRow,
  slashProp,
  mention,
  className,
  ...rest
}: { value: string; onCommit: (v: string) => void; parse?: (v: string) => boolean; /** With `parse`: what to say about text it can't read. The text then stays in the field (Escape puts the saved value back); without it the saved value returns. */ invalid?: string; onDone?: () => void; /** The row and column of a Title or Text cell: "/" opens the row's command menu (SubtableCell.tsx). */ slashRow?: string; slashProp?: string; /** Title and Text cells: "@" offers people. With the row's page and the field, a picked person is notified once the text is saved. */ mention?: { pageId?: string; field: string } } & Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange">) {
  const ref = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState(value);
  const [focused, setFocused] = useState(false);
  const at = useAtMention({ ref, set: setDraft, off: !mention || rest.readOnly });
  const chips = useMentionParts(mention ? value : "");
  useEffect(() => {
    if (document.activeElement !== ref.current) setDraft(value);
  }, [value]);
  const slash = useSlash({ rowId: slashRow, propId: slashProp, readOnly: rest.readOnly, inputRef: ref, reset: () => setDraft(value) });
  const unreadable = draft !== value && !!parse && !parse(draft);
  /** False when the text stays in the field, unsaved. */
  const commit = () => {
    if (draft === value) return true;
    if (unreadable) {
      if (!invalid) return setDraft(value), true;
      say(invalid);
      return false;
    }
    onCommit(draft);
    const userIds = at.taken(draft);
    if (mention?.pageId && userIds.length) void notifyTextMentions({ pageId: mention.pageId, field: mention.field, userIds, text: draft }).catch(() => {});
    return true;
  };
  const input = (
    <>
      <input
        ref={ref}
        value={draft}
        onChange={(e) => (slash.change(e.target.value, draft), at.change(e.target.value), setDraft(e.target.value))}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false);
          at.close();
          if (commit()) onDone?.();
        }}
        onKeyDown={(e) => {
          if (slash.key(e) || at.key(e)) return e.preventDefault();
          if (e.key === "Enter") unreadable && invalid ? (e.preventDefault(), say(invalid)) : ref.current?.blur();
          if (e.key === "Escape") {
            setDraft(value);
            requestAnimationFrame(() => ref.current?.blur());
          }
        }}
        className={className ?? inputClass}
        {...rest}
        {...at.aria}
        aria-invalid={(invalid && unreadable) || undefined}
        style={chips && !focused ? { ...rest.style, color: "transparent" } : rest.style}
      />
      {slash.menu}
      {at.menu}
    </>
  );
  if (!mention) return input;
  // Not focused, the saved text shows over the input with its "@Name" runs as chips; focused, it is plain text to edit.
  return (
    <span className="relative block min-w-0 flex-1">
      {input}
      {chips && !focused ? (
        <span aria-hidden className={cx(className ?? inputClass, "pointer-events-none absolute inset-0 flex items-center overflow-hidden")}>
          <MentionText parts={chips} />
        </span>
      ) : null}
    </span>
  );
}

export function TitleInput({ value, onCommit, mentionRow, ...rest }: { value: string; onCommit: (v: string) => void; slashRow?: string; slashProp?: string; /** The row, where there is no "/" menu (the row peek): who to tell about an "@". */ mentionRow?: string } & Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange">) {
  const t = useTranslations("database.cells");
  return <DraftInput value={value} onCommit={onCommit} placeholder={t("untitled")} maxLength={500} mention={{ pageId: rest.slashRow ?? mentionRow, field: "title" }} {...rest} />;
}

/** A link-like text cell (URL, email, phone): the input, plus a button that opens the link. */
function LinkCell({ value, href, label, onChange, open, ...rest }: { value: unknown; href: (v: string) => string | undefined; label: string; onChange: (v: unknown) => void; open: "open" | "email" | "call" } & Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange">) {
  const v = typeof value === "string" ? value : "";
  const t = useTranslations("database.cells");
  return (
    <span className="flex items-center">
      <DraftInput aria-label={label} value={v} onCommit={(x) => onChange(x.trim() || null)} className={cx(inputClass, "text-ink underline-offset-2 hover:underline focus:no-underline")} {...rest} />
      {v && href(v) ? (
        <a href={href(v)} target="_blank" rel="noreferrer" aria-label={t(open, { value: v })} className="mr-1 grid size-6 shrink-0 place-items-center rounded-xs text-ink-3 hover:bg-hover hover:text-ink">
          <IconLink size={14} />
        </a>
      ) : null}
    </span>
  );
}

/** Number display: the formatted value, as a bar or ring when the column asks for one. */
export function NumberDisplay({ prop, value }: { prop: Prop; value: unknown }) {
  if (typeof value !== "number") return null;
  const fmt = numberFormatOf(prop);
  const text = isDurationValued(prop) ? formatDuration(value) : formatNumber(value, fmt);
  if (!fmt?.display || fmt.display === "number") return <span className="num truncate">{text}</span>;
  const fill = fillOf(value, fmt);
  const stroke = COLOR_VAR[fmt.color ?? "blue"];
  return (
    <span className="flex w-full min-w-0 items-center gap-2">
      <span className="num shrink-0">{text}</span>
      {fmt.display === "bar" ? (
        <span aria-hidden className="h-1 min-w-6 flex-1 overflow-hidden rounded-full bg-line">
          <span className="block h-full rounded-full" style={{ width: `${fill * 100}%`, background: stroke }} />
        </span>
      ) : (
        <svg aria-hidden width="16" height="16" viewBox="0 0 16 16" className="shrink-0 -rotate-90">
          <circle cx="8" cy="8" r="6" fill="none" stroke="var(--line)" strokeWidth="2" />
          <circle cx="8" cy="8" r="6" fill="none" stroke={stroke} strokeWidth="2" strokeDasharray={`${fill * 37.7} 37.7`} strokeLinecap="round" />
        </svg>
      )}
    </span>
  );
}

/** Number or duration: shows the formatted value, edits the raw one. */
function NumberCell({ prop, value, label, onChange }: { prop: Prop; value: unknown; label: string; onChange: (v: unknown) => void }) {
  const [edit, setEdit] = useState(false);
  const t = useTranslations("database.cells");
  const duration = prop.type === "duration";
  const n = typeof value === "number" ? value : null;
  if (edit)
    return (
      <DraftInput
        autoFocus
        onFocus={(e) => e.currentTarget.select()}
        aria-label={label}
        inputMode={duration ? "text" : "decimal"}
        placeholder={duration ? "hh:mm" : undefined}
        className={cx(inputClass, "num text-right")}
        value={n === null ? "" : duration ? formatDuration(n) : String(n)}
        parse={(v) => !v.trim() || (duration ? parseDuration(v) : parseNumber(v)) !== null}
        invalid={duration ? t("badDuration") : undefined}
        onCommit={(v) => onChange(v.trim() ? (duration ? parseDuration(v) : parseNumber(v)) : null)}
        onDone={() => setEdit(false)}
      />
    );
  return (
    <button type="button" aria-label={label} onClick={() => setEdit(true)} onFocus={() => setEdit(true)} className={cx(inputClass, "flex items-center justify-end text-right")}>
      {duration ? n !== null ? <span className="num">{formatDuration(n)}</span> : null : <NumberDisplay prop={prop} value={value} />}
    </button>
  );
}

export const Cell = memo(function Cell({
  prop,
  value,
  people,
  onChange,
  onOptions,
  label,
  row,
  onLinks,
}: {
  prop: Prop;
  value: unknown;
  people: Person[];
  onChange: (v: unknown) => void;
  /** Relation cells: saves the linked rows through the view (see RelationCell). */
  onLinks?: (items: LinkItem[]) => Promise<void>;
  /** New option list (an option was created in the picker). Resolves once saved. */
  onOptions: (options: PropOption[]) => Promise<unknown>;
  /** Accessible name, e.g. "Status of Fix login". */
  label: string;
  /** The row, for types that read it rather than a stored cell (created time, unique ID, formula). */
  row?: AnyRow;
}) {
  if (isMore(prop.type)) return <MoreCell prop={prop} value={value} label={label} onChange={onChange} row={row} people={people} />;
  switch (prop.type) {
    case "title":
      return null;
    case "text":
      return <DraftInput aria-label={label} value={(value as string) ?? ""} onCommit={(v) => onChange(v || null)} slashRow={row?.id} slashProp={prop.id} mention={{ pageId: row?.id, field: prop.id }} />;
    case "url":
      return <LinkCell value={value} label={label} onChange={onChange} open="open" href={(v) => safeHref(/^[a-z]+:/i.test(v) ? v : v.includes("@") ? `mailto:${v}` : `https://${v}`)} />;
    case "email":
      return <LinkCell value={value} label={label} onChange={onChange} open="email" type="email" href={(v) => `mailto:${v}`} />;
    case "phone":
      return <LinkCell value={value} label={label} onChange={onChange} open="call" type="tel" href={(v) => `tel:${v.replace(/[^\d+]/g, "")}`} />;
    case "number":
    case "duration":
      return <NumberCell prop={prop} value={value} label={label} onChange={onChange} />;
    case "date":
      return <DateCell prop={prop} value={value} label={label} onChange={onChange} rowId={row?.id} />;
    case "checkbox":
      return (
        <span className="flex h-9 items-center px-2 max-sm:h-11">
          {/* Phones: the label makes the 16 px box a 44 px target. */}
          <label className="grid place-items-center max-sm:-mx-3.5 max-sm:size-11">
            <input type="checkbox" aria-label={label} checked={value === true} onChange={(e) => onChange(e.target.checked)} className="size-4 accent-(--accent)" />
          </label>
        </span>
      );
    case "select":
    case "status":
    case "multi_select":
      return <OptionPicker prop={prop} value={value} onChange={onChange} onOptions={onOptions} label={label} />;
    case "person":
      return <PersonPicker people={people} single={prop.config?.person?.limit === 1} value={Array.isArray(value) ? (value as string[]) : []} onChange={onChange} label={label} rowId={row?.id} />;
    case "files":
      return <FilesCell prop={prop} value={value} label={label} onChange={onChange} rowId={row?.id} />;
    case "relation":
      return <RelationCell prop={prop} value={value} rowId={row?.id} label={label} onLinks={onLinks} />;
    case "subtable":
      return <SubtableCell prop={prop} row={row} label={label} />;
    case "rollup":
      return <RollupCell prop={prop} value={value} row={row} people={people} label={label} />;
    case "button": {
      const cfg = prop.config?.button;
      const parsed = buttonActionsListSchema.safeParse(cfg?.actions ?? []);
      return (
        <span className="flex h-9 items-center px-2">
          <RunActionButton label={cfg?.label || prop.name} actions={parsed.success ? parsed.data : []} rowId={row?.id} />
        </span>
      );
    }
    default:
      return <CellDisplay prop={prop} value={row ? valueOf(row, prop) : value} people={people} />;
  }
});

type Counted = { items: { id: string; title: string; value: string; error: boolean }[]; total?: number; hidden: number; skipped: number; target: string | null };

/** A rollup's value. Click it to see the linked rows it counted (TB-6); a paused rollup says its source table is in Trash. */
function RollupCell({ prop, value, row, people, label }: { prop: Prop; value: unknown; row?: AnyRow; people: Person[]; label: string }) {
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<Counted | null>(null);
  const t = useTranslations("database.cells");
  const v = row ? valueOf(row, prop) : value;
  const paused = Boolean(prop.config?.rollup?.paused);
  const skipped = Number(row?.computed?.[`${prop.id}:skipped`] ?? 0);
  const tip = [paused ? t("sourceTrashed") : "", skipped ? t("errorsSkipped", { count: skipped }) : ""].filter(Boolean).join(" · ");
  useEffect(() => {
    if (!open || !row) return;
    let live = true;
    setList(null);
    void rollupRows(row.id, prop.id).then((r) => live && setList(r.ok ? (r.data as Counted) : { items: [], hidden: 0, skipped: 0, target: null }));
    return () => {
      live = false;
    };
  }, [open, row?.id, prop.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = (
    <span className={cx("-mx-2 flex min-w-0 flex-1 items-center", paused && "opacity-60")} title={tip || undefined}>
      <span className="min-w-0 flex-1">
        <CellDisplay prop={prop} value={v} people={people} />
      </span>
      {paused ? <span className="truncate pr-2 text-xs text-ink-3">{t("sourceTrashed")}</span> : null}
    </span>
  );
  if (!row || !prop.config?.rollup?.targetPropId) return shown; // not set up yet: "Set up rollup", not a list of counted rows
  return (
    <Picker label={label} display={shown} open={open} setOpen={setOpen}>
      <div className="flex max-h-72 flex-col overflow-y-auto">
        {list === null ? <span className="px-2 py-1.5 text-sm text-ink-3">{t("loading")}</span> : null}
        {list?.items.map((i) => (
          <Link key={i.id} href={`/p/${i.id}`} className="flex items-center justify-between gap-3 rounded-sm px-2 py-1.5 text-sm hover:bg-hover">
            <span className="truncate">{i.title || t("untitled")}</span>
            <span className={cx("num shrink-0", i.error ? "text-danger-ink" : "text-ink-3")}>{i.value}</span>
          </Link>
        ))}
        {list && !list.items.length && !list.hidden ? <span className="px-2 py-1.5 text-sm text-ink-3">{t("noRows")}</span> : null}
        {list?.hidden ? <span className="px-2 py-1.5 text-sm text-ink-3">{t("restrictedRows", { count: list.hidden })}</span> : null}
        {list?.skipped ? <span className="px-2 py-1.5 text-xs text-ink-3">{t("errorsSkipped", { count: list.skipped })}</span> : null}
        {list?.total && list.total > list.items.length ? <span className="px-2 py-1.5 text-xs text-ink-3">{t("showing", { shown: list.items.length, total: list.total })}</span> : null}
      </div>
    </Picker>
  );
}

/** Asks whoever shows this column's menu (table header, row label) to open its editor. False when nobody on screen may edit the column. */
export const askColumn = (propId: string, action: "edit" | "can-edit") => !window.dispatchEvent(new CustomEvent("pbs:col-action", { detail: { propId, action }, cancelable: true }));

/** Whether someone on screen may edit this column; asked after mount, once the menus listen. */
function useCanEditColumn(propId: string) {
  const [can, setCan] = useState(false);
  useEffect(() => {
    const id = requestAnimationFrame(() => setCan(askColumn(propId, "can-edit")));
    return () => cancelAnimationFrame(id);
  }, [propId]);
  return can;
}

/** A formula column with no formula yet (or a rollup not set up yet): a quiet way in for people who can edit it, nothing for others. */
function AddFormula({ propId, text = "addFormula" }: { propId: string; text?: "addFormula" | "setUpRollup" }) {
  const t = useTranslations("database.cells");
  if (!useCanEditColumn(propId)) return <span className="flex h-9" />;
  return (
    <button type="button" onClick={() => askColumn(propId, "edit")} className="flex h-9 w-full items-center px-2 text-left text-sm text-ink-4 outline-none hover:text-ink-2 focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-(--accent-mark)">
      {t(text)}
    </button>
  );
}

/** One value of a formula's list result as its chip reads. */
export const listItemText = (x: unknown) => (x && typeof x === "object" ? String((x as { name?: string; title?: string; start?: string }).name ?? (x as { title?: string }).title ?? (x as { start?: string }).start ?? "") : String(x));

/** A yes/no formula result: read-only, so words and not a checkbox. */
export function YesNo({ value }: { value: boolean }) {
  const t = useTranslations("database.cells");
  return value ? (
    <span className="flex shrink-0 items-center gap-1 text-ink">
      <IconCheck size={14} className="text-accent-text" /> {t("yes")}
    </span>
  ) : (
    <span className="shrink-0 text-ink-3">{t("no")}</span>
  );
}

/** Display-only: the result first (it never shrinks away), then the formula set as an equation, which may be cut. */
function FormulaEquation({ ast, result, title }: { ast: FormulaAst; result: ReactNode; title?: string }) {
  const html = useMemo(() => {
    try {
      return katex.renderToString(formulaToLatex(ast), { throwOnError: true });
    } catch {
      return null;
    }
  }, [ast]);
  return (
    <span className="flex h-9 min-w-0 items-center gap-2 overflow-hidden px-2" title={title}>
      <span className="num max-w-[70%] shrink-0 truncate text-ink">{result}</span>
      {html ? <span className="min-w-0 flex-1 overflow-hidden whitespace-nowrap text-sm text-ink-3" dangerouslySetInnerHTML={{ __html: html }} /> : null}
    </span>
  );
}

/** TB-7 (10): a formula cell showing "Error"; a click says why and links to the formula editor. */
function FormulaErrorCell({ propId, message }: { propId: string; message: string }) {
  const t = useTranslations("database.cells");
  const [canEdit, setCanEdit] = useState(false);
  return (
    <RP.Root onOpenChange={(o) => o && setCanEdit(askColumn(propId, "can-edit"))}>
      <RP.Trigger className="flex h-9 w-full items-center px-2 text-left text-sm text-danger-ink outline-none focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-(--accent-mark)">{t("error")}</RP.Trigger>
      <RP.Portal>
        <RP.Content align="start" sideOffset={2} collisionPadding={12} className="pop-in z-50 flex w-64 flex-col gap-2 rounded-md bg-overlay p-3 text-sm text-ink">
          <span>{message}</span>
          {canEdit ? (
            <RP.Close asChild>
              <button type="button" onClick={() => askColumn(propId, "edit")} className="self-start text-accent hover:underline">
                {t("editFormula")}
              </button>
            </RP.Close>
          ) : null}
        </RP.Content>
      </RP.Portal>
    </RP.Root>
  );
}

/** Its own component so only a cell in error reads the language files. */
function ErrorText({ title }: { title: string }) {
  const t = useTranslations("database.cells");
  return <span className="flex h-9 items-center px-2 text-sm text-danger-ink" title={title}>{t("error")}</span>;
}

/** A value shown read-only: computed and automatic types, and any type where editing isn't allowed. */
export function CellDisplay({ prop, value, people }: { prop: Prop; value: unknown; people: Person[] }) {
  const { timeZone, firmTimeZone: relativeIn = TIME_ZONE } = useUserLocale(); // relative words go by the organisation's day
  const map = useMemo(() => new Map(people.map((p) => [p.id, { name: p.name }])), [people]);
  const err = value && typeof value === "object" && "error" in value ? String((value as { error: unknown }).error) : null;
  if (err) return prop.type === "formula" ? <FormulaErrorCell propId={prop.id} message={err} /> : <ErrorText title={err} />;
  const f = prop.type === "formula" ? prop.config?.formula : undefined;
  if (prop.type === "formula" && !f?.text?.trim() && (value === null || value === undefined)) return <AddFormula propId={prop.id} />;
  if (prop.type === "rollup" && !prop.config?.rollup?.targetPropId) return <AddFormula propId={prop.id} text="setUpRollup" />;
  if (prop.type === "formula" && Array.isArray(value) && value.length) {
    const names = value.map(listItemText);
    return ( // TB-7 (12): a list result shows as chips, which shrink with … like option chips
      <span className="flex h-9 min-w-0 items-center gap-1 overflow-hidden px-2" title={names.join(", ")}>
        {names.map((x, i) => (
          <span key={i} className="max-w-40 min-w-6 truncate rounded-xs bg-hover px-1.5 text-sm text-ink-2">
            {x}
          </span>
        ))}
      </span>
    );
  }
  if (prop.type === "relation") return <span className="flex h-9 min-w-0 items-center px-2"><RelationDisplay value={value} /></span>;
  if (f?.latex && f.ast) {
    const result = typeof value === "number" ? formatNumber(value, f.format) : textOf(prop, value, { people: map, timeZone, relativeIn });
    return <FormulaEquation ast={f.ast as FormulaAst} result={typeof value === "boolean" ? <YesNo value={value} /> : result} title={typeof value === "boolean" ? undefined : result} />;
  }
  if (prop.type === "number" || ((prop.type === "formula" || prop.type === "rollup") && typeof value === "number")) return <span className="flex h-9 items-center justify-end px-2"><NumberDisplay prop={prop} value={value} /></span>;
  if (prop.type === "formula" && typeof value === "boolean")
    return (
      <span className="flex h-9 items-center px-2 text-sm">
        <YesNo value={value} />
      </span>
    );
  const text = REGISTRY[prop.type] ? textOf(prop, value, { people: map, timeZone, relativeIn }) : "";
  const numeric = typeof value === "number" || prop.type === "unique_id";
  return <span className={cx("flex h-9 min-w-0 items-center px-2 text-ink-2", numeric && "num justify-end")}><span className="truncate" title={prop.type === "formula" ? text : undefined}>{text}</span></span>;
}

function Picker({ label, display, children, open, setOpen }: { label: string; display: ReactNode; children: ReactNode; open: boolean; setOpen: (o: boolean) => void }) {
  const back = useGridReturn();
  return (
    <RP.Root open={open} onOpenChange={setOpen}>
      <RP.Trigger
        ref={back.trigger}
        aria-label={label}
        className="flex h-9 w-full min-w-0 items-center gap-1 overflow-hidden px-2 text-left outline-none focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-(--accent-mark) data-[state=open]:rounded-sm data-[state=open]:outline-1 data-[state=open]:-outline-offset-1 data-[state=open]:outline-(--accent-mark)"
      >
        {display}
      </RP.Trigger>
      <RP.Portal>
        <RP.Content align="start" sideOffset={2} collisionPadding={12} onEscapeKeyDown={back.onEscapeKeyDown} onCloseAutoFocus={back.onCloseAutoFocus} className="pop-in z-50 flex w-64 flex-col rounded-md bg-overlay p-1">
          {children}
        </RP.Content>
      </RP.Portal>
    </RP.Root>
  );
}

/**
 * A picker's search box. Multi pickers show what's picked in it as removable chips (as Notion does).
 * Enter on an empty search, Tab or Escape (Radix) closes; Backspace on an empty search removes the last chip.
 */
function PickSearch({ q, setQ, chips, onEnter, onRemoveLast, close, label, placeholder }: { q: string; setQ: (q: string) => void; chips?: ReactNode; onEnter: () => void; onRemoveLast?: () => void; close: () => void; label: string; placeholder: string }) {
  return (
    <div className="mb-1 flex min-h-8 flex-wrap items-center gap-1 border-b border-line px-2 py-1">
      {chips}
      <input
        autoFocus
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            if (q.trim()) onEnter();
            else close();
          } else if (e.key === "Backspace" && !q && onRemoveLast) {
            e.preventDefault();
            onRemoveLast();
          } else if (e.key === "Tab") close();
        }}
        placeholder={chips ? undefined : placeholder}
        maxLength={100}
        aria-label={label}
        className="h-6 min-w-16 flex-1 bg-transparent text-base text-ink outline-none placeholder:text-ink-3"
      />
    </div>
  );
}

/** A picked value inside PickSearch, with its remove button. */
function PickChip({ name, onRemove, children }: { name: string; onRemove: () => void; children: ReactNode }) {
  const t = useTranslations("database.cells");
  return (
    <span className="inline-flex max-w-full min-w-0 items-center gap-0.5">
      {children}
      <button type="button" aria-label={t("remove", { name })} onClick={onRemove} className="grid size-5 shrink-0 place-items-center rounded-xs text-ink-3 hover:bg-hover hover:text-ink">
        <IconClose size={11} />
      </button>
    </span>
  );
}

const pickItem = "flex min-h-8 w-full items-center gap-2 rounded-sm px-2 text-left text-base text-ink-2 outline-none transition-colors hover:bg-hover hover:text-ink focus-visible:bg-hover focus-visible:text-ink focus-visible:outline-1 focus-visible:outline-(--accent-mark) disabled:opacity-45";

function DateCell({ prop, value, label, onChange, rowId }: { prop: Prop; value: unknown; label: string; onChange: (v: unknown) => void; rowId?: string }) {
  const { timeZone, firmTimeZone: relativeIn = TIME_ZONE } = useUserLocale(); // relative words go by the organisation's day
  const [open, setOpen] = useState(false);
  const cfg = dateConfig(prop);
  return (
    <Picker label={label} open={open} setOpen={setOpen} display={<span className="num truncate text-ink-2">{textOf(prop, value, { timeZone, relativeIn })}</span>}>
      <div className="p-1">
        {/* A picked day closes it, unless a time is still to set; a range closes once its end is picked. */}
        <DatePicker value={typeof value === "string" ? value : null} onChange={onChange} time={cfg.time !== "none"} range={cfg.range} onDone={() => cfg.time === "none" && setOpen(false)} />
        {rowId ? <DateReminder rowId={rowId} propId={prop.id} timed={cfg.time !== "none"} hasDate={typeof value === "string" && value !== ""} /> /* 4C */ : null}
      </div>
    </Picker>
  );
}

// Drive files: lazy, so Drive code (and its server actions) never load with every table, and cells.tsx gains no import cycle.
const DriveCardView = lazy(() => import("@/components/drive/DriveCards").then((m) => ({ default: m.DriveCardView })));
const DriveAddPicker = lazy(() => import("@/components/drive/DriveCards").then((m) => ({ default: m.DriveAddPicker })));
const useGoogleConnected = () => {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let alive = true;
    void import("@/components/drive/google-connected").then((m) => m.googleConnected()).then((v) => alive && setOn(v));
    return () => void (alive = false);
  }, []);
  return on;
};
const NewGoogleFileDialog = lazy(() => import("@/components/drive/NewGoogleFileDialog").then((m) => ({ default: m.NewGoogleFileDialog })));

function FilesCell({ prop, value, label, onChange, rowId }: { prop: Prop; value: unknown; label: string; onChange: (v: unknown) => void; rowId?: string }) {
  const errText = useErrorText();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [drive, setDrive] = useState(false);
  const [making, setMaking] = useState(false);
  const googleOn = useGoogleConnected();
  const t = useTranslations("database.cells");
  const [canSave, setCanSave] = useState(true); // "Allow saving to Drive" off: New Google file is greyed
  useEffect(() => {
    if (!open || !rowId || !googleOn) return;
    void import("@/server/drive-create-actions").then((m) => m.canSaveToDrive()).then((r) => r.ok && setCanSave(r.data)).catch(() => {});
  }, [open, rowId, googleOn]);
  const input = useRef<HTMLInputElement>(null);
  const files = Array.isArray(value) ? (value as FileValue[]) : [];
  const max = prop.config?.files?.max ?? 100;
  const add = async (list: FileList | null) => {
    if (!list?.length) return;
    setBusy(true);
    setError(null);
    try {
      const added: FileValue[] = [];
      for (const f of [...list].slice(0, Math.max(0, max - files.length))) added.push({ name: f.name.slice(0, 255), url: await uploadFile(f, rowId, { ask: true }) });
      onChange(max === 1 ? added.slice(-1) : [...files, ...added]);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  };
  return (
    <Picker label={label} open={open} setOpen={setOpen} display={<span className="truncate text-ink-2">{files.map((f) => f.name).join(", ")}</span>}>
      <div className="flex max-h-64 flex-col overflow-y-auto">
        {files.map((f, i) => (
          <span key={(isDriveFile(f) ? f.linkId : f.url) + i} className="flex min-h-8 items-center gap-2 px-2">
            {isDriveFile(f) ? (
              <Suspense fallback={<span className="flex-1 truncate text-base text-ink-2">{f.name}</span>}>
                <DriveCardView linkId={f.linkId} pageId={rowId ?? null} className="flex-1" />
              </Suspense>
            ) : (
              <a href={f.url} target="_blank" rel="noreferrer" className="flex-1 truncate text-base text-ink underline-offset-2 hover:underline">
                {f.name}
              </a>
            )}
            <button type="button" aria-label={t("remove", { name: f.name })} onClick={() => onChange(files.filter((_, j) => j !== i))} className="grid size-6 place-items-center rounded-xs text-ink-3 hover:bg-hover hover:text-ink">
              <IconClose size={14} />
            </button>
          </span>
        ))}
      </div>
      <input ref={input} type="file" multiple={max > 1} hidden onChange={(e) => void add(e.target.files)} />
      <button type="button" className={pickItem} disabled={busy || (max > 1 && files.length >= max)} onClick={() => input.current?.click()}>
        <IconUpload size={14} /> {busy ? t("uploading") : files.length && max === 1 ? t("replaceFile") : t("uploadFile")}
      </button>
      {rowId && googleOn ? (
        <button type="button" className={pickItem} disabled={max > 1 && files.length >= max} onClick={() => setDrive(true)}>
          <ServiceLogo id="google_drive" size={16} decorative /> {t("addFromDrive")}
        </button>
      ) : null}
      {rowId && googleOn ? (
        <button type="button" className={pickItem} disabled={!canSave || (max > 1 && files.length >= max)} title={canSave ? undefined : t("allowDrive")} onClick={() => setMaking(true)}>
          <ServiceLogo id="google_drive" size={16} decorative /> {t("newGoogleFile")}
        </button>
      ) : null}
      {drive && rowId ? (
        <Suspense fallback={null}>
          <DriveAddPicker pageId={rowId} open onOpenChange={setDrive} onLinked={({ linkId, card }) => onChange(max === 1 ? [{ name: card.name, type: "drive", linkId }] : [...files, { name: card.name, type: "drive", linkId }])} />
        </Suspense>
      ) : null}
      {making && rowId ? (
        <Suspense fallback={null}>
          <NewGoogleFileDialog open onOpenChange={setMaking} pageId={rowId} onCreated={({ linkId, card }) => onChange(max === 1 ? [{ name: card.name, type: "drive", linkId }] : [...files, { name: card.name, type: "drive", linkId }])} />
        </Suspense>
      ) : null}
      {error ? <p role="alert" className="px-2 py-1 text-sm text-danger-ink">{error}</p> : null}
    </Picker>
  );
}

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
  const lib = useLibrary(open);
  const createdText = useCreatedText();
  const t = useTranslations("database.cells");
  const kind = prop.type === "status" ? "status" : "select";
  const query = q.trim().toLowerCase();
  const inColumn = new Set(prop.options.map((o) => o.name.toLowerCase()));
  const offered = lib.options.filter((l) => l.kind === kind && !inColumn.has(l.name.toLowerCase()) && l.name.toLowerCase().includes(query));
  const known = lib.options.find((l) => l.kind === kind && l.name.toLowerCase() === query);
  const add = async (option: PropOption) => {
    setQ("");
    await onOptions([...prop.options, option]);
    if (multi) onChange([...selected, option.id]);
    else {
      onChange(option.id);
      setOpen(false);
    }
  };
  // A workspace option is added to this column under a new id with its name, colour, group and creator.
  const fromLibrary = (l: LibraryOption) => add({ id: uuid().slice(0, 8), name: l.name, color: l.color, ...(l.group ? { group: l.group } : {}), createdBy: l.createdBy, createdAt: l.createdAt });
  const create = async () => {
    const name = q.trim();
    if (!name) return;
    if (known) return fromLibrary(known);
    await add({ id: uuid().slice(0, 8), name, color: nextColor(prop.options), ...(prop.type === "status" ? { group: "todo" as const } : {}) });
  };
  return (
    <Picker
      label={label}
      open={open}
      setOpen={(o) => (setOpen(o), setQ(""))}
      display={selected.map((id) => prop.options.find((o) => o.id === id)).filter((o): o is PropOption => Boolean(o)).map((o) => (
        <OptionMenu key={o.id} prop={prop as AnyProp} option={o} onOptions={onOptions}>
          <OptionChip option={o} />
        </OptionMenu>
      ))}
    >
      <PickSearch
        q={q}
        setQ={setQ}
        close={() => (setOpen(false), setQ(""))}
        onEnter={() => (exact ? pick(exact.id) : void create())}
        onRemoveLast={multi && selected.length ? () => onChange(selected.slice(0, -1)) : undefined}
        chips={
          multi && selected.length
            ? selected.map((id) => prop.options.find((o) => o.id === id)).filter((o): o is PropOption => Boolean(o)).map((o) => (
                <PickChip key={o.id} name={o.name} onRemove={() => onChange(selected.filter((x) => x !== o.id))}>
                  <OptionChip option={o} />
                </PickChip>
              ))
            : undefined
        }
        placeholder={prop.options.length || offered.length ? t("searchOrCreate") : t("typeToCreate")}
        label={t("searchOrCreate")}
      />
      <div className="flex max-h-64 flex-col overflow-y-auto">
        {shown.map((o) => (
          <button key={o.id} type="button" className={pickItem} title={createdText(o, lib.names)} onClick={() => pick(o.id)} aria-pressed={selected.includes(o.id)}>
            <span className="flex min-w-0 flex-1">
              <OptionMenu prop={prop as AnyProp} option={o} onOptions={onOptions}>
                <OptionChip option={o} />
              </OptionMenu>
            </span>
            {selected.includes(o.id) ? <IconCheck size={14} className="text-accent-text" /> : null}
          </button>
        ))}
        {offered.length ? <p className="px-2 pt-2 pb-1 text-xs font-medium text-ink-3">{t("workspace")}</p> : null}
        {offered.map((l) => (
          <button key={l.id} type="button" className={pickItem} title={createdText(l, lib.names)} onClick={() => void fromLibrary(l)}>
            <span className="flex min-w-0 flex-1">
              <OptionChip option={{ id: l.id, name: l.name, color: l.color }} />
            </span>
          </button>
        ))}
        {q.trim() && !exact && !known ? (
          <button type="button" className={pickItem} onClick={() => void create()}>
            {t("create")} <OptionChip option={{ id: "new", name: q.trim(), color: nextColor(prop.options) }} />
          </button>
        ) : null}
        {!shown.length && !offered.length && !q.trim() ? <p className="px-2 py-1.5 text-sm text-ink-3">{t("noOptions")}</p> : null}
      </div>
    </Picker>
  );
}

function PersonPicker({ people, value, onChange, label, single, rowId }: { people: Person[]; value: string[]; onChange: (v: unknown) => void; label: string; single?: boolean; rowId?: string }) {
  const [open, setOpen] = useState(false);
  const added = useRef(new Set<string>()); // TB-2 logic 9: asked about once, when the picker closes
  const close = () => {
    if (rowId) rowAssigned(rowId, [...added.current]);
    added.current.clear();
  };
  const [q, setQ] = useState("");
  const router = useRouter();
  const t = useTranslations("database.cells");
  const names = value.map((id) => people.find((p) => p.id === id)?.name ?? t("formerMember"));
  const shown = people.filter((p) => p.name.toLowerCase().includes(q.trim().toLowerCase()));
  // Limit to one: a pick sets it and closes. Otherwise a pick adds a chip and the picker stays open for more.
  const pick = (id: string) => {
    const on = value.includes(id);
    if (on) added.current.delete(id);
    else added.current.add(id);
    if (single) {
      onChange(on ? null : [id]);
      setOpen(false);
      close();
    } else onChange(on ? (value.length > 1 ? value.filter((x) => x !== id) : null) : [...value, id]);
    setQ("");
  };
  return (
    <Picker
      label={label}
      open={open}
      setOpen={(o) => (setOpen(o), setQ(""), o || close())}
      display={
        <span className="flex min-w-0 items-center gap-2 text-ink-2">
          {value.map((id, i) => (
            <span
              key={id}
              role="link"
              title={t("profile", { name: names[i] })}
              onClick={(e) => (e.stopPropagation(), router.push(`/people/${id}`))}
              className="flex min-w-0 items-center gap-1.5 underline-offset-2 hover:text-ink hover:underline"
            >
              <Avatar seed={id} name={names[i]} size="xs" />
              <span className="truncate">{names[i]}</span>
            </span>
          ))}
        </span>
      }
    >
      <PickSearch
        q={q}
        setQ={setQ}
        close={() => (setOpen(false), setQ(""))}
        onEnter={() => shown[0] && pick(shown[0].id)}
        onRemoveLast={!single && value.length ? () => onChange(value.length > 1 ? value.slice(0, -1) : null) : undefined}
        chips={
          !single && value.length
            ? value.map((id, i) => (
                <PickChip key={id} name={names[i]} onRemove={() => onChange(value.length > 1 ? value.filter((x) => x !== id) : null)}>
                  <span className="inline-flex h-6 min-w-0 items-center gap-1.5 rounded-xs bg-hover pr-1.5 pl-0.5 text-sm text-ink">
                    <Avatar seed={id} name={names[i]} size="xs" />
                    <span className="truncate">{names[i]}</span>
                  </span>
                </PickChip>
              ))
            : undefined
        }
        placeholder={t("searchPeople")}
        label={t("searchPeople")}
      />
      <div className="flex max-h-64 flex-col overflow-y-auto">
        {shown.map((p) => {
          const on = value.includes(p.id);
          return (
            <button key={p.id} type="button" className={pickItem} aria-pressed={on} onClick={() => pick(p.id)}>
              <Avatar seed={p.id} name={p.name} size="xs" />
              <span className="flex-1 truncate">{p.name}</span>
              {on ? <IconCheck size={14} className="text-accent-text" /> : null}
            </button>
          );
        })}
        {!shown.length ? <p className="px-2 py-1.5 text-sm text-ink-3">{t("noOne")}</p> : null}
      </div>
    </Picker>
  );
}
