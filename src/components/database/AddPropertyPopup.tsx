"use client";

/*
 * The one "add a property" popup: a "+" in a table header (the new column's name is typed right in the header),
 * "Add a property" in a row peek, and the header menu's type list all share TypeGrid. Pick a type and the property is
 * created with the typed name; types that need setting up open Edit property straight after.
 */
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Popover as RP } from "radix-ui";
import { Dialog } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Input";
import { IconBlocked, IconPlus, IconSearch } from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";
import { TYPE_LABEL } from "@/lib/db-props";
import { addProp } from "@/server/database-actions";
import { enableDependencies } from "@/server/relation-actions";
import { MORE_GROUPS } from "@/lib/props/more";
import type { AnyProp } from "@/lib/props/registry";
import type { Prop, PropType } from "@/lib/props/types";
import type { ViewProps } from "./DatabaseView";
import { TYPE_ICON } from "./cells";
import { PropEditor } from "./PropEditor";
import { requestRename } from "./PropLabel";
import { uniquePropName } from "@/lib/props/names";

/**
 * "Dependency" isn't a column type of its own: it adds the table's "Blocked by" / "Blocking" self-relation pair
 * (server/relation-actions.ts enableDependencies), so it only appears in this popup, never in the change-type list.
 */
export const DEPENDENCY = "dependency" as PropType;
const GROUPS: { title: string; types: PropType[] }[] = [
  { title: "Basic", types: ["text", "number", "select", "multi_select", "status", "date", "person", "files", "checkbox", "url", "phone", "email"] },
  { title: "Advanced", types: ["relation", "rollup", "formula", "button", "subtable", "unique_id", "created_time", "created_by", "edited_time", "edited_by", "duration"] },
  ...Object.entries(MORE_GROUPS).map(([title, types]) => ({ title, types: (title === "Workflow" ? [...types, DEPENDENCY] : [...types]) as PropType[] })),
];
/** The English name: what a search matches and what a new column is saved as. */
const labelOf = (t: PropType) => (t === DEPENDENCY ? "Dependency" : TYPE_LABEL[t]);
/** Words that find a type besides its name (in English, or as drawn). */
const SYNONYMS: Partial<Record<string, string>> = {
  text: "string words note description", number: "amount percent integer decimal numeric", select: "tag dropdown category choice option label",
  multi_select: "tag tags labels multiple categories", status: "state progress stage todo done", date: "time day deadline due calendar when", person: "user people member assignee owner who",
  files: "media file attachment image upload document photo", checkbox: "boolean toggle tick done yes no", url: "link website web address href", phone: "telephone mobile call tel",
  email: "mail address", relation: "link connect reference lookup database", rollup: "aggregate sum count summary", formula: "calculate compute expression function",
  button: "action click run trigger", subtable: "nested table checklist items children inside row subtasks", unique_id: "id number identifier autoincrement serial", created_time: "created date added when", created_by: "author creator who added",
  edited_time: "modified updated changed date", edited_by: "modified updated changed who editor", duration: "hours minutes length elapsed timer",
  rating: "stars star score heart hearts flag review rank grade", progress: "percent percentage bar ring complete completion done", currency: "money price cost amount dollar rupee euro usd inr budget salary fee",
  time: "clock hour hours minute o'clock time of day", place: "location address map where venue city gps coordinates lat lng", verification: "verified verify trusted check expiry expires owner audit",
  approval: "approve approved reject sign-off signoff review decision pending approver", sla: "age aging overdue due breach target deadline response time since", status_history: "cycle time lead time transitions timeline duration in status log",
  color: "colour hex swatch palette rgb", icon: "emoji symbol glyph picture", barcode: "qr qr-code code scan ean upc code39", signature: "sign signed signing handwritten autograph draw", vote: "upvote like votes poll thumbs support +1",
  dependency: "blocked by blocker blocking blocks prerequisite depends after before",
};
/** Types that open Edit property after creation. */
const NEEDS_SETUP = new Set<PropType>(["number", "select", "multi_select", "status", "relation", "rollup", "formula", "button", "subtable", "currency", "approval", "sla", "status_history"]);

/** Types that fit a search, best tier only: name starts with it, name contains it, then synonyms (every word must appear). */
function search(types: PropType[], q: string, drawn: (t: PropType) => string): PropType[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return types;
  const names = (t: PropType) => [labelOf(t).toLowerCase(), drawn(t).toLowerCase()];
  const tiers = [
    types.filter((t) => names(t).some((n) => n.startsWith(q.trim().toLowerCase()))),
    types.filter((t) => names(t).some((n) => words.every((w) => n.includes(w)))),
    types.filter((t) => words.every((w) => `${names(t).join(" ")} ${SYNONYMS[t] ?? ""}`.toLowerCase().includes(w))),
  ];
  return tiers.find((x) => x.length) ?? [];
}
const COLS = 2;

/** A new column before the server answers (`new-…` id; the real one replaces it on refresh). */
export const optimisticProp = (name: string, type: PropType): AnyProp => ({ id: `new-${Date.now()}`, name, type, options: [], config: {}, description: null });

/** Optimistically adds a column through a view's `act` and resolves with the real id the server gave it. */
export async function addPropRow(act: ViewProps["act"], databaseId: string, name: string, type: PropType, onOptimistic?: (tempId: string) => void) {
  let id: string | undefined;
  if (type === DEPENDENCY) {
    await act((s) => s, async () => enableDependencies(databaseId) as never);
    return undefined;
  }
  const temp = optimisticProp(name, type);
  onOptimistic?.(temp.id); // the caller can open the new column's name field before the server answers
  await act(
    (s) => ({ ...s, props: [...s.props, temp as Prop] }),
    async () => {
      const r = await addProp(databaseId, { name, type: type as never });
      if (r.ok) id = r.data;
      return r;
    },
  );
  return id;
}

/** Arrow-key handler for the inputs that sit above a TypeGrid: Left/Right only at the caret's edge so editing still works. */
function useGridKeys(list: PropType[], onPick: (t: PropType) => void) {
  const [i, setI] = useState(0);
  const at = Math.min(i, list.length - 1);
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    const el = e.currentTarget;
    const step = { ArrowDown: COLS, ArrowUp: -COLS, ArrowRight: el.selectionStart === el.value.length ? 1 : 0, ArrowLeft: el.selectionEnd === 0 ? -1 : 0 }[e.key as string];
    if (step) {
      e.preventDefault();
      setI(Math.max(0, Math.min(list.length - 1, at + step)));
    } else if (e.key === "Enter" && list[at]) {
      e.preventDefault();
      onPick(list[at]);
    }
  };
  return { active: at, setActive: setI, onKeyDown };
}

/** Grouped two-column type list; `active` is highlighted (keyboard), `current` marks the column's present type. */
export function TypeGrid({ list, active, onActive, onPick, current }: { list: PropType[]; active?: number; onActive?: (i: number) => void; onPick: (t: PropType) => void; current?: PropType }) {
  const ref = useRef<HTMLDivElement>(null);
  const tr = useTranslations("database.addProperty");
  const tt = useTranslations("database.propType");
  useEffect(() => void ref.current?.querySelector("[data-active=true]")?.scrollIntoView({ block: "nearest" }), [active]);
  let n = -1;
  if (!list.length) return <p className="px-2 py-3 text-sm text-ink-3">{tr("noTypes")}</p>;
  return (
    <div ref={ref} className="flex flex-col gap-2">
      {GROUPS.map((g) => {
        const types = g.types.filter((t) => list.includes(t));
        if (!types.length) return null;
        return (
          <div key={g.title} role="group" aria-label={tr(`group.${g.title}`)}>
            <p className="px-2 pb-1 text-xs font-medium text-ink-3">{tr(`group.${g.title}`)}</p>
            <div className="grid grid-cols-2 gap-x-1">
              {types.map((t) => {
                const i = ++n;
                const TI = t === DEPENDENCY ? IconBlocked : TYPE_ICON[t];
                return (
                  <button
                    key={t}
                    type="button"
                    data-active={active === i}
                    aria-pressed={current === undefined ? undefined : t === current}
                    onMouseMove={() => onActive?.(i)}
                    onClick={() => onPick(t)}
                    className={cx(
                      "flex h-10 min-w-0 items-center gap-2 rounded-sm px-2 text-left text-sm text-ink-2 transition-colors outline-none hover:bg-hover hover:text-ink",
                      (active === i || t === current) && "bg-hover text-ink",
                    )}
                  >
                    <TI size={16} className="shrink-0 text-ink-3" />
                    <span className="truncate">{t === DEPENDENCY ? tr("dependency") : tt(t)}</span>
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** The popup body: "Select type" with a search field over the grid. `onKeys` lets the header's name input steer it too. */
function Picker({ list, active, setActive, onPick, q, setQ, onKeyDown, first }: { list: PropType[]; active: number; setActive: (i: number) => void; onPick: (t: PropType) => void; q: string; setQ: (s: string) => void; onKeyDown: (e: KeyboardEvent<HTMLInputElement>) => void; first?: ReactNode }) {
  const tr = useTranslations("database.addProperty");
  return (
    <>
      {first}
      <div className="flex flex-col gap-2">
        <p className="px-2 text-xs font-medium text-ink-3">{tr("selectType")}</p>
        <div className="relative">
          <IconSearch size={14} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-ink-3" />
          <Input value={q} onChange={(e) => (setQ(e.target.value), setActive(0))} onKeyDown={onKeyDown} placeholder={tr("searchPlaceholder")} aria-label={tr("searchLabel")} className="pl-8! min-[768px]:pl-8!" />
        </div>
      </div>
      <TypeGrid list={list} active={active} onActive={setActive} onPick={onPick} />
    </>
  );
}

const flat = GROUPS.flatMap((g) => g.types);
export const TYPE_LIST = flat.filter((t) => t !== DEPENDENCY);

/**
 * "+" column button (header) or "Add a property" row (`label`). `onAdd` creates the property and returns its real id
 * (once known) so a type that needs setting up can open Edit property; `props` is the live column list to find it in.
 */
export function AddColumn({ onAdd, label, props }: { onAdd: (name: string, type: PropType, onOptimistic?: (tempId: string) => void) => Promise<string | undefined> | void; label?: string; props: AnyProp[] }) {
  const [open, setOpen] = useState(false);
  const [phone, setPhone] = useState(false);
  const [name, setName] = useState("");
  const [q, setQ] = useState("");
  const [editId, setEditId] = useState<string | null>(null);
  const tr = useTranslations("database.addProperty");
  const tt = useTranslations("database.propType");
  const anchor = useRef<HTMLDivElement>(null);
  const naming = useRef(false); // the new property's name menu is opening: closing this popup mustn't steal the focus back
  const list = search(flat, q, (t) => (t === DEPENDENCY ? tr("dependency") : tt(t)));
  const close = () => (setOpen(false), setName(""), setQ(""));
  const pick = (t: PropType) => {
    const typed = name.trim();
    const n = typed || uniquePropName(labelOf(t), props.map((p) => p.name)); // "Checkbox", "Checkbox 2"…
    close();
    // An untyped name: ask for the real one right away, on the temporary column (it carries over to the real one).
    void Promise.resolve(onAdd(n, t, (tempId) => !typed && !NEEDS_SETUP.has(t) && ((naming.current = true), requestRename(tempId, label ? "label" : "column")))).then((id) => {
      if (id && NEEDS_SETUP.has(t)) setEditId(id);
    });
  };
  const keys = useGridKeys(list, pick);
  const start = () => (setPhone(window.matchMedia("(max-width: 639px)").matches), setOpen(true));
  const inline = !label && !phone;
  const nameField = (
    <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} placeholder={tr("namePlaceholder")} aria-label={tr("nameLabel")} autoFocus onKeyDown={keys.onKeyDown} />
  );
  const picker = <Picker list={list} active={keys.active} setActive={keys.setActive} onPick={pick} q={q} setQ={setQ} onKeyDown={keys.onKeyDown} first={inline ? null : nameField} />;
  const editing = editId ? props.find((p) => p.id === editId) : undefined;
  return (
    <>
      {phone ? (
        <Dialog open={open} onOpenChange={(o) => !o && close()} title={tr("title")}>
          <div className="flex flex-col gap-3">{picker}</div>
        </Dialog>
      ) : null}
      <RP.Root open={open && !phone} onOpenChange={(o) => !o && close()}>
        <RP.Anchor asChild>
          <div ref={anchor} className={cx(!label && "relative")}>
            {label ? (
              <button type="button" onClick={start} className="-mx-1.5 flex h-9 items-center gap-2 rounded-sm px-1.5 text-sm text-ink-3 outline-none transition-colors hover:bg-hover hover:text-ink focus-visible:outline-1 focus-visible:outline-(--accent-mark)">
                <IconPlus size={14} className="shrink-0" /> {label}
              </button>
            ) : (
              <>
                <button type="button" aria-label={tr("addColumn")} onClick={start} className="grid h-8 w-full place-items-center text-ink-3 outline-none transition-colors hover:bg-hover hover:text-ink focus-visible:text-ink focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-(--accent-mark)">
                  <IconPlus size={14} />
                </button>
                {open && !phone ? (
                  <div className="absolute top-0 left-0 z-20 flex h-8 w-60 items-center gap-1.5 bg-surface-sunken pr-1 pl-1.5 shadow-sm outline-1 -outline-offset-1 outline-(--accent-mark)">
                    <span className="grid size-6 shrink-0 place-items-center rounded-sm text-ink-3">
                      <TYPE_ICON.text size={14} />
                    </span>
                    <input
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      onKeyDown={keys.onKeyDown}
                      maxLength={100}
                      placeholder={tr("namePlaceholder")}
                      aria-label={tr("nameLabel")}
                      autoFocus
                      className="h-full min-w-0 flex-1 bg-transparent text-sm text-ink outline-none placeholder:text-ink-4"
                    />
                  </div>
                ) : null}
              </>
            )}
          </div>
        </RP.Anchor>
        <RP.Portal>
          <RP.Content
            align="start"
            sideOffset={4}
            collisionPadding={12}
            onOpenAutoFocus={(e) => inline && e.preventDefault()}
            onCloseAutoFocus={(e) => naming.current && (e.preventDefault(), (naming.current = false))}
            onInteractOutside={(e) => anchor.current?.contains(e.target as Node) && e.preventDefault()}
            className="pop-in z-50 flex max-h-[min(70vh,var(--radix-popover-content-available-height))] w-[min(30rem,calc(100vw-24px))] flex-col gap-3 overflow-y-auto overscroll-contain rounded-md bg-overlay p-3 text-base shadow-lg"
          >
            {picker}
          </RP.Content>
        </RP.Portal>
      </RP.Root>
      {editing ? <PropEditor prop={editing} open onOpenChange={(o) => !o && setEditId(null)} /> : null}
    </>
  );
}
