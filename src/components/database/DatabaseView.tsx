"use client";

/*
 * 7.2 database page: header like a page (breadcrumbs, icon, title), then the table view.
 * Cell and column edits are optimistic (useOptimistic); each goes through one server action.
 * Sort and filters live in the URL (?sort=…&filter=…).
 * ponytail: one unsaved view per URL; saved views per database (TB-4) come later in 7.2.
 */
import { DropdownMenu as DM, Popover as RP } from "radix-ui";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Fragment, useEffect, useLayoutEffect, useMemo, useOptimistic, useRef, useState, useTransition, type ReactNode, type RefObject } from "react";
import { useDndMonitor } from "@dnd-kit/core";
import { SortableContext, arrayMove, horizontalListSortingStrategy, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { DragCard, noNativeDrag, type DragData } from "@/components/dnd/DndProvider";
import { sortDrop } from "@/lib/dnd";
import { setFavorite, trashPage, updatePageMeta } from "@/server/actions";
import { addProp, addRow, changePropType, deleteProp, moveProp, saveDbTemplate, setCell, updateProp } from "@/server/database-actions";
import { Button, IconButton } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { TeamspaceIcon } from "@/components/ui/TeamspaceIcon";
import { Field, Input, fieldClass } from "@/components/ui/Input";
import { cx } from "@/components/ui/cx";
import { IconArrowUpRight, IconCheck, IconClose, IconFilter, IconMore, IconPlus, IconSort, IconStar, IconStarFilled, IconTable, IconTrash } from "@/components/ui/icons";
import {
  applyView,
  convertColumn,
  formatFilter,
  formatSort,
  hasOptions,
  OP_LABEL,
  opsFor,
  parseFilter,
  parseSort,
  PROP_TYPES,
  TYPE_LABEL,
  type Filter,
  type FilterOp,
  type Prop,
  type PropOption,
  type PropType,
  type Row,
} from "@/lib/db-props";
import dynamic from "next/dynamic";
import type { ComponentType } from "react";
import { CommentsButton } from "@/components/editor/CommentsButton";
import { PublicBanner, ShareButton } from "@/components/share/SharePopover";
import { atLeast, type Level } from "@/lib/access";
import { itemClass, menuClass } from "./AddMenu";
import { Cell, TitleInput, TYPE_ICON, type Person } from "./cells";

// The table page's own comments (page-level threads in its doc): the editor in comments-only mode.
const Editor = dynamic(() => import("@/components/page/Editor"), { ssr: false }) as ComponentType<{ pageId: string; userName: string; level?: Level; commentsOnly?: boolean }>;

type Crumb = { id: string; title: string; iconEmoji: string | null };
type State = { props: Prop[]; rows: Row[] };
type Res = { ok: true } | { ok: false; error: string };

const WIDTH: Partial<Record<PropType, number>> = { title: 280, number: 120, checkbox: 96, date: 150 };
const widthOf = (p: Prop) => WIDTH[p.type] ?? 180;
const EMOJIS = "📄 📝 📌 📁 🗂️ 📊 📈 📅 🗓️ ✅ ☑️ 🎯 🚀 💡 🔥 ⭐ 🏢 👥 🤝 💬 📞 🧾 💰 🛠️ ⚙️ 🔒 🧪 🎨 🧭 📦 🚚 📣".split(" ");

export function DatabaseView({
  page,
  home,
  crumbs,
  isFavorite,
  props,
  rows,
  people,
  level = "edit",
  publicLink = null,
  userName = "",
  commentCounts = {},
}: {
  page: { id: string; title: string; iconEmoji: string | null };
  home: { name: string; iconEmoji: string | null; iconUrl?: string | null; href: string };
  crumbs: Crumb[];
  isFavorite: boolean;
  props: Prop[];
  rows: Row[];
  people: Person[];
  /** My access (7.6): below edit the table is read-only; rows still open and take comments. */
  level?: Level;
  publicLink?: "view" | "comment" | null;
  userName?: string;
  /** Open comment threads per row (rows are pages; their comments live in the row's doc). */
  commentCounts?: Record<string, number>;
}) {
  const router = useRouter();
  const ro = !atLeast(level, "edit");
  const pathname = usePathname();
  const params = useSearchParams();
  const server = useMemo<State>(() => ({ props, rows }), [props, rows]);
  const [state, update] = useOptimistic(server, (s: State, f: (s: State) => State) => f(s));
  const [, start] = useTransition();
  const [adding, startAdd] = useTransition();
  const [focusRow, setFocusRow] = useState<string | null>(null);

  /** Optimistic change plus its server action; a failure rolls back and says why. */
  const act = (f: (s: State) => State, call: () => Promise<Res | { ok: true; data: unknown }>) =>
    new Promise<void>((resolve) =>
      start(async () => {
        update(f);
        const r = await call();
        if (!r.ok) alert(r.error);
        resolve();
      }),
    );
  const mapRow = (id: string, f: (r: Row) => Row) => (s: State) => ({ ...s, rows: s.rows.map((r) => (r.id === id ? f(r) : r)) });
  const mapProp = (id: string, f: (p: Prop) => Prop) => (s: State) => ({ ...s, props: s.props.map((p) => (p.id === id ? f(p) : p)) });

  const sort = parseSort(params.get("sort"));
  const filters = params.getAll("filter").map(parseFilter).filter((f): f is Filter => Boolean(f));
  const setParams = (fn: (q: URLSearchParams) => void) => {
    const q = new URLSearchParams(params);
    fn(q);
    const s = q.toString();
    router.replace(s ? `${pathname}?${s}` : pathname, { scroll: false });
  };
  const visible = applyView(state.rows, state.props, { sort, filters });
  const titleProp = state.props.find((p) => p.type === "title");

  useEffect(() => {
    if (!focusRow) return;
    const el = document.querySelector<HTMLInputElement>(`[data-row-title="${focusRow}"]`);
    if (el) {
      el.focus();
      setFocusRow(null);
    }
  }, [focusRow, state.rows]);

  const newRow = () =>
    startAdd(async () => {
      const r = await addRow(page.id);
      if (r.ok) setFocusRow(r.data);
      else alert(r.error);
    });

  const setOptions = (propId: string) => (options: PropOption[]) => act(mapProp(propId, (p) => ({ ...p, options })), () => updateProp(propId, { options }));

  /*
   * Column drag (@dnd-kit/sortable): headers slide aside on the list spring, and the body cells follow through a
   * CSS variable per column that the header writes, so no row re-renders while the pointer moves.
   */
  const table = useRef<HTMLTableElement>(null);
  const [colDrag, setColDrag] = useState<string | null>(null);
  const mine = (d: unknown): d is DragData => (d as DragData | undefined)?.kind === "column" && (d as DragData).scope === page.id;
  useDndMonitor({
    onDragStart: ({ active }) => mine(active.data.current) && setColDrag(active.data.current.id ?? null),
    onDragCancel: () => setColDrag(null),
    onDragEnd: ({ active, over }) => {
      setColDrag(null);
      const a = active.data.current;
      const o = over?.data.current as DragData | undefined;
      if (!mine(a) || !a.id || !o?.id) return;
      const ids = state.props.map((p) => p.id);
      const to = sortDrop(ids, a.id, o.id);
      if (!to) return;
      const from = ids.indexOf(a.id);
      const into = ids.indexOf(o.id);
      void act((s) => ({ ...s, props: arrayMove(s.props, from, into) }), () => moveProp(a.id!, to.beforeId, to.afterId));
    },
  });
  const cellStyle = (p: Prop): React.CSSProperties | undefined =>
    colDrag ? { transform: `translateX(var(--dx-${p.id}, 0px))`, opacity: p.id === colDrag ? 0.4 : undefined, transition: "transform var(--duration-spring-list) var(--ease-spring-list)" } : undefined;

  const tableWidth = state.props.reduce((n, p) => n + widthOf(p), 0) + 48;

  return (
    <article className="flex flex-col gap-6">
      <Header
        page={page}
        home={home}
        crumbs={crumbs}
        isFavorite={isFavorite}
        readOnly={ro}
        actions={
          <>
            {ro ? <span className="mr-1 text-sm text-ink-3">{level === "comment" ? "Can comment" : "View only"}</span> : null}
            <ShareButton pageId={page.id} />
            <CommentsButton />
          </>
        }
      />
      <PublicBanner level={publicLink} />
      <Editor pageId={page.id} userName={userName} level={level} commentsOnly />

      <div className="flex flex-col">
        <div className="flex h-10 items-center gap-1 border-b border-line">
          <span className="-mb-px flex h-10 items-center gap-2 border-b-2 border-ink pr-1 text-base font-semibold text-ink">
            <IconTable size={15} /> Table
          </span>
          <span className="ml-auto flex items-center gap-1">
            <FilterButton props={state.props} people={people} onAdd={(f) => setParams((q) => q.append("filter", formatFilter(f)))} />
            <SortButton props={state.props} sort={sort} onSort={(s) => setParams((q) => (s ? q.set("sort", formatSort(s)) : q.delete("sort")))} />
            {ro ? null : (
              <Button size="sm" variant="primary" icon={<IconPlus size={14} />} onClick={newRow} disabled={adding} className="ml-1">
                New
              </Button>
            )}
          </span>
        </div>

        {sort || filters.length ? (
          <div className="flex flex-wrap items-center gap-1.5 border-b border-line py-2">
            {sort && state.props.find((p) => p.id === sort.propId) ? (
              <ViewChip onRemove={() => setParams((q) => q.delete("sort"))} label="Remove sort">
                <IconSort size={13} /> {state.props.find((p) => p.id === sort.propId)!.name} {sort.dir === "asc" ? "↑" : "↓"}
              </ViewChip>
            ) : null}
            {filters.map((f, i) => {
              const p = state.props.find((x) => x.id === f.propId);
              if (!p) return null;
              return (
                <ViewChip
                  key={i}
                  label="Remove filter"
                  onRemove={() =>
                    setParams((q) => {
                      const all = q.getAll("filter");
                      q.delete("filter");
                      all.forEach((x, j) => j !== i && q.append("filter", x));
                    })
                  }
                >
                  <IconFilter size={13} /> {p.name} {OP_LABEL[f.op]} {f.op === "equals" || f.op === "contains" ? <span className="text-ink">{filterValueLabel(p, f.value, people)}</span> : null}
                </ViewChip>
              );
            })}
          </div>
        ) : null}

        <div className="max-h-[calc(100dvh-320px)] min-h-48 overflow-auto">
          <table ref={table} className="num table-fixed border-collapse text-base" style={{ width: tableWidth }}>
            <colgroup>
              {state.props.map((p) => (
                <col key={p.id} style={{ width: widthOf(p) }} />
              ))}
              <col style={{ width: 48 }} />
            </colgroup>
            <thead className="sticky top-0 z-10 bg-canvas" inert={ro || undefined}>
              <tr className="border-b border-line">
                <SortableContext items={state.props.map((p) => `col:${p.id}`)} strategy={horizontalListSortingStrategy}>
                {state.props.map((p) => (
                  <SortableTh key={p.id} prop={p} scope={page.id} table={table}>
                    <ColumnMenu
                      prop={p}
                      sort={sort}
                      onRename={(name) => act(mapProp(p.id, (x) => ({ ...x, name })), () => updateProp(p.id, { name }))}
                      onType={(type) =>
                        act(
                          (s) => {
                            const out = convertColumn(p, type, s.rows.map((r) => r.props[p.id] ?? null));
                            return {
                              props: s.props.map((x) => (x.id === p.id ? { ...x, type, options: out.options } : x)),
                              rows: s.rows.map((r, i) => ({ ...r, props: { ...r.props, [p.id]: out.values[i] } })),
                            };
                          },
                          () => changePropType(p.id, type),
                        )
                      }
                      onDelete={() => act((s) => ({ ...s, props: s.props.filter((x) => x.id !== p.id) }), () => deleteProp(p.id))}
                      onSort={(dir) => setParams((q) => q.set("sort", formatSort({ propId: p.id, dir })))}
                    />
                  </SortableTh>
                ))}
                </SortableContext>
                <th scope="col" className="h-8 p-0">
                  <AddColumn
                    onAdd={(name, type) =>
                      act((s) => ({ ...s, props: [...s.props, { id: `new-${Date.now()}`, name, type, options: [] }] }), () => addProp(page.id, { name, type }))
                    }
                    count={state.props.length}
                  />
                </th>
              </tr>
            </thead>
            <tbody>
              {visible.map((r, i) => (
                <tr key={r.id} style={{ "--i": i } as React.CSSProperties} className="enter group h-9 border-b border-line hover:text-ink">
                  {state.props.map((p) => (
                    <td key={p.id} style={cellStyle(p)} className="h-9 overflow-hidden p-0 align-middle">
                      {p.type === "title" ? (
                        <span className="flex items-center">
                          <TitleInput
                            readOnly={ro}
                            data-row-title={r.id}
                            aria-label={`${titleProp?.name ?? "Name"} of row`}
                            value={r.title}
                            onCommit={(title) => act(mapRow(r.id, (x) => ({ ...x, title })), () => updatePageMeta(r.id, { title }))}
                            className="h-9 w-full min-w-0 bg-transparent px-2 font-medium text-ink outline-none placeholder:text-ink-3 focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-ink-3"
                          />
                          <Link
                            href={`/p/${r.id}`}
                            className="mr-1 flex h-6 shrink-0 items-center gap-1 rounded-xs border border-line-strong px-1.5 text-xs text-ink-2 opacity-0 group-hover:opacity-100 hover:text-ink focus-visible:opacity-100 pointer-coarse:opacity-100"
                          >
                            <IconArrowUpRight size={12} /> Open
                          </Link>
                          <Link
                            href={`/p/${r.id}?comments=1`}
                            aria-label={commentCounts[r.id] ? `${commentCounts[r.id]} comment${commentCounts[r.id] === 1 ? "" : "s"} on ${r.title || "Untitled"}` : `Comment on ${r.title || "Untitled"}`}
                            className={cx(
                              "num mr-1 flex h-6 shrink-0 items-center gap-1 px-1 text-xs text-ink-3 hover:text-ink focus-visible:opacity-100",
                              commentCounts[r.id] ? null : "opacity-0 group-hover:opacity-100 pointer-coarse:opacity-100",
                            )}
                          >
                            <svg width={13} height={13} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                              <path d="M3.6 4.4h12.8v9H9.2l-3.6 2.8v-2.8h-2z" />
                            </svg>
                            {commentCounts[r.id] || null}
                          </Link>
                        </span>
                      ) : (
                        <div inert={ro || undefined} className="contents">
                          <Cell
                            prop={p}
                            value={r.props[p.id] ?? null}
                            people={people}
                            label={`${p.name} of ${r.title || "Untitled"}`}
                            onChange={(v) => act(mapRow(r.id, (x) => ({ ...x, props: { ...x.props, [p.id]: v } })), () => setCell(r.id, p.id, v))}
                            onOptions={setOptions(p.id)}
                          />
                        </div>
                      )}
                    </td>
                  ))}
                  <td />
                </tr>
              ))}
              <tr hidden={ro}>
                <td colSpan={state.props.length + 1} className="p-0">
                  <button type="button" onClick={newRow} disabled={adding} className="flex h-9 w-full items-center gap-2 px-2 text-left text-base text-ink-3 hover:text-ink disabled:opacity-45">
                    <IconPlus size={14} /> New
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p className="num border-t border-line pt-2 text-sm text-ink-3">
          {visible.length === state.rows.length ? `${state.rows.length} ${state.rows.length === 1 ? "row" : "rows"}` : `${visible.length} of ${state.rows.length} rows`}
        </p>
      </div>
    </article>
  );
}

function filterValueLabel(p: Prop, v: string, people: Person[]) {
  if (hasOptions(p.type)) return p.options.find((o) => o.id === v)?.name ?? v;
  if (p.type === "person") return people.find((x) => x.id === v)?.name ?? v;
  return v;
}

function ViewChip({ children, onRemove, label }: { children: ReactNode; onRemove: () => void; label: string }) {
  return (
    <span className="inline-flex h-6 items-center gap-1.5 rounded-xs border border-line-strong pr-0.5 pl-2 text-sm text-ink-2">
      {children}
      <button type="button" onClick={onRemove} aria-label={label} className="inline-flex size-6 items-center justify-center rounded-xs text-ink-3 hover:text-ink">
        <IconClose size={12} />
      </button>
    </span>
  );
}

const popClass = "pop-in z-50 flex w-72 flex-col gap-3 rounded-md border border-line bg-canvas p-3 text-base";
const selectClass = cx(fieldClass, "border-line-input h-8 px-2 text-base [color-scheme:dark]");
const itemBase = "flex h-8 w-full items-center gap-2 rounded-xs px-2 text-left text-base focus-visible:outline-1 focus-visible:outline-ink-3 disabled:opacity-45";
const typeItem = `${itemBase} text-ink-2 hover:text-ink focus-visible:text-ink`;
const dangerItem = `${itemBase} text-danger hover:text-danger-hover`;

/* ---------- header: breadcrumbs, favourite, menu, icon and title (the minimal bits of PageView's header) ---------- */

function Header({
  page,
  home,
  crumbs,
  isFavorite,
  readOnly = false,
  actions,
}: {
  page: { id: string; title: string; iconEmoji: string | null };
  home: { name: string; iconEmoji: string | null; iconUrl?: string | null; href: string };
  crumbs: Crumb[];
  isFavorite: boolean;
  readOnly?: boolean;
  actions?: ReactNode;
}) {
  const router = useRouter();
  const [title, setTitle] = useState(page.title);
  const [icon, setIcon] = useState(page.iconEmoji);
  const [fav, setFav] = useState(isFavorite);
  const [saving, setSaving] = useState(false);
  const [iconOpen, setIconOpen] = useState(false);
  const [, start] = useTransition();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const sep = <span className="text-ink-3">/</span>;
  const pickIcon = (v: string | null) => {
    setIcon(v);
    setIconOpen(false);
    start(async () => void (await updatePageMeta(page.id, { iconEmoji: v })));
  };
  return (
    <>
      <div className="flex items-center gap-2">
        <nav aria-label="Breadcrumb" className="flex min-w-0 flex-wrap items-center gap-1.5 text-sm text-ink-2">
          <Link href={home.href} className="hover:text-ink">
            <TeamspaceIcon emoji={home.iconEmoji} url={home.iconUrl} size={14} className="mr-1 align-[-2px]" />
            {home.name}
          </Link>
          {crumbs.map((c) => (
            <Fragment key={c.id}>
              {sep}
              <Link href={`/p/${c.id}`} className="max-w-48 truncate hover:text-ink">
                {c.iconEmoji ? `${c.iconEmoji} ` : ""}
                {c.title || "Untitled"}
              </Link>
            </Fragment>
          ))}
          {sep}
          <span aria-current="page" className="max-w-48 truncate text-ink">
            {title || "Untitled"}
          </span>
        </nav>
        <span className="ml-auto flex items-center">
          {actions}
          <IconButton
            label={fav ? "Remove from Favorites" : "Add to Favorites"}
            icon={fav ? <IconStarFilled size={16} /> : <IconStar size={16} />}
            onClick={() => {
              setFav(!fav);
              start(async () => void (await setFavorite(page.id, !fav)));
            }}
          />
          <DM.Root modal={false}>
            <DM.Trigger asChild>
              <IconButton label="More actions for this table" icon={<IconMore size={16} />} />
            </DM.Trigger>
            <DM.Portal>
              <DM.Content align="end" sideOffset={4} className={menuClass}>
                <DM.Item className={itemClass} onSelect={() => setSaving(true)}>
                  <IconTable size={15} /> Save as template…
                </DM.Item>
                <DM.Separator className="my-1 h-px bg-line" />
                <DM.Item
                  className={itemClass}
                  onSelect={() =>
                    start(async () => {
                      await trashPage(page.id);
                      router.push(crumbs.length ? `/p/${crumbs[crumbs.length - 1].id}` : home.href);
                    })
                  }
                >
                  <IconTrash size={15} /> Move to Trash
                </DM.Item>
              </DM.Content>
            </DM.Portal>
          </DM.Root>
        </span>
      </div>
      <header className="flex flex-col gap-3 pt-4">
        <RP.Root open={iconOpen} onOpenChange={(o) => setIconOpen(o && !readOnly)}>
          <RP.Trigger asChild>
            {icon ? (
              <button type="button" aria-label="Change icon" className="w-fit text-page-icon">
                {icon}
              </button>
            ) : (
              <Button variant="ghost" size="sm" className="-ml-2.5 w-fit">
                Add icon
              </Button>
            )}
          </RP.Trigger>
          <RP.Portal>
            <RP.Content align="start" sideOffset={6} className="pop-in z-50 w-72 rounded-md border border-line bg-canvas p-2">
              <div className="grid grid-cols-8 gap-1">
                {EMOJIS.map((e) => (
                  <button key={e} type="button" onClick={() => pickIcon(e)} className="grid size-8 place-items-center rounded-xs text-lg hover:outline hover:outline-1 hover:outline-line-strong">
                    {e}
                  </button>
                ))}
              </div>
              {icon ? (
                <Button variant="ghost" size="sm" className="mt-2 w-full" onClick={() => pickIcon(null)}>
                  Remove icon
                </Button>
              ) : null}
            </RP.Content>
          </RP.Portal>
        </RP.Root>
        <input
          value={title}
          maxLength={500}
          onChange={(e) => {
            const v = e.target.value;
            setTitle(v);
            clearTimeout(timer.current);
            timer.current = setTimeout(() => start(async () => void (await updatePageMeta(page.id, { title: v }))), 500);
          }}
          placeholder="Untitled"
          autoFocus={!page.title}
          aria-label="Table title"
          readOnly={readOnly}
          className="w-full bg-transparent text-page-title font-semibold text-ink outline-none placeholder:text-ink-3"
        />
      </header>
      {saving ? <SaveTemplate databaseId={page.id} defaultName={title} onClose={() => setSaving(false)} /> : null}
    </>
  );
}

function SaveTemplate({ databaseId, defaultName, onClose }: { databaseId: string; defaultName: string; onClose: () => void }) {
  const [name, setName] = useState(defaultName);
  const [description, setDescription] = useState("");
  const [includeRows, setIncludeRows] = useState(false);
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const save = () =>
    start(async () => {
      const r = await saveDbTemplate(databaseId, { name, description, includeRows });
      if (!r.ok) return setError(r.error);
      onClose();
    });
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Save as template"
      description="Anyone in the workspace can then make a table like this from the + menu, in any teamspace."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={save} disabled={pending}>
            Save template
          </Button>
        </>
      }
    >
      <form className="flex flex-col gap-4" onSubmit={(e) => (e.preventDefault(), save())}>
        <Field label="Name" error={error}>
          {(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} maxLength={100} autoFocus />}
        </Field>
        <Field label={<>Description <span className="text-xs font-normal text-ink-3">Optional</span></>}>
          {(p) => <Input {...p} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={200} placeholder="One line on what it's for" />}
        </Field>
        <label className="flex h-7 items-center gap-2 text-base text-ink-2">
          <input type="checkbox" checked={includeRows} onChange={(e) => setIncludeRows(e.target.checked)} className="size-4 accent-[var(--ink)]" />
          Include rows <span className="text-sm text-ink-3">(titles and values, not page bodies)</span>
        </label>
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

/* ---------- column header menu: rename, type, sort, delete ---------- */

/**
 * A column header that drags to reorder: grab it anywhere (4 px of travel, so a click still opens the menu), or
 * focus it and press Space. It writes its slide to `--dx-<id>` on the table, which the column's cells follow.
 */
function SortableTh({ prop, scope, table, children }: { prop: Prop; scope: string; table: RefObject<HTMLTableElement | null>; children: ReactNode }) {
  const Icon = TYPE_ICON[prop.type];
  const s = useSortable({
    id: `col:${prop.id}`,
    transition: { duration: 400, easing: "var(--ease-spring-list)" },
    attributes: { role: "columnheader", roleDescription: "sortable column" },
    data: {
      kind: "column",
      id: prop.id,
      label: prop.name,
      scope,
      accepts: ["column"],
      overlay: () => (
        <DragCard className="gap-1.5 px-2 text-sm text-ink-2">
          <Icon size={14} />
          <span className="truncate">{prop.name}</span>
        </DragCard>
      ),
    } satisfies DragData & { accepts: DragData["kind"][] },
  });
  const x = s.transform?.x ?? 0;
  useLayoutEffect(() => {
    table.current?.style.setProperty(`--dx-${prop.id}`, `${x}px`);
  }, [table, prop.id, x]);
  return (
    <th
      ref={s.setNodeRef}
      scope="col"
      {...s.attributes}
      {...s.listeners}
      {...noNativeDrag}
      style={{ transform: CSS.Translate.toString(s.transform), transition: s.transition }}
      className={cx("relative h-8 touch-manipulation p-0 text-left font-normal outline-offset-[-2px]", s.isDragging && "opacity-40")}
    >
      {children}
    </th>
  );
}

function ColumnMenu({
  prop,
  sort,
  onRename,
  onType,
  onDelete,
  onSort,
}: {
  prop: Prop;
  sort: { propId: string; dir: "asc" | "desc" } | null;
  onRename: (name: string) => void;
  onType: (t: PropType) => void;
  onDelete: () => void;
  onSort: (dir: "asc" | "desc") => void;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(prop.name);
  const [confirm, setConfirm] = useState(false);
  const Icon = TYPE_ICON[prop.type];
  const commit = () => {
    const n = name.trim();
    if (n && n !== prop.name) onRename(n);
    else setName(prop.name);
  };
  return (
    <RP.Root
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        setConfirm(false);
        if (o) setName(prop.name);
        else commit();
      }}
    >
      <RP.Trigger className="flex h-8 w-full min-w-0 items-center gap-1.5 px-2 text-sm text-ink-3 outline-none hover:text-ink focus-visible:text-ink focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-ink-3">
        <Icon size={14} className="shrink-0" />
        <span className="truncate">{prop.name}</span>
        {sort?.propId === prop.id ? <span aria-label={sort.dir === "asc" ? "sorted ascending" : "sorted descending"}>{sort.dir === "asc" ? "↑" : "↓"}</span> : null}
      </RP.Trigger>
      <RP.Portal>
        <RP.Content align="start" sideOffset={2} collisionPadding={12} className={popClass}>
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                commit();
                setOpen(false);
              }
            }}
            maxLength={100}
            aria-label="Column name"
            autoFocus
          />
          <div className="flex flex-col">
            <p className="px-2 pb-1 text-xs text-ink-3">Type</p>
            {prop.type === "title" ? (
              <p className="px-2 text-sm text-ink-3">The title column is each row&apos;s page name.</p>
            ) : (
              <div className="grid grid-cols-2">
                {PROP_TYPES.filter((t) => t !== "title").map((t) => {
                  const TI = TYPE_ICON[t];
                  return (
                    <button
                      key={t}
                      type="button"
                      aria-pressed={t === prop.type}
                      className={cx(typeItem, t === prop.type && "font-semibold text-ink")}
                      onClick={() => {
                        if (t !== prop.type) onType(t);
                        setOpen(false);
                      }}
                    >
                      <TI size={14} /> {TYPE_LABEL[t]}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          <div className="flex flex-col border-t border-line pt-2">
            <button type="button" className={typeItem} onClick={() => (onSort("asc"), setOpen(false))}>
              <IconSort size={14} /> Sort ascending
            </button>
            <button type="button" className={typeItem} onClick={() => (onSort("desc"), setOpen(false))}>
              <IconSort size={14} /> Sort descending
            </button>
            {prop.type !== "title" ? (
              confirm ? (
                <span className="flex items-center gap-2 px-2 pt-1">
                  <span className="flex-1 text-sm text-ink-2">Delete it and its values?</span>
                  <Button size="sm" variant="danger" onClick={() => (onDelete(), setOpen(false))}>
                    Delete
                  </Button>
                </span>
              ) : (
                <button type="button" className={dangerItem} onClick={() => setConfirm(true)}>
                  <IconTrash size={14} /> Delete column
                </button>
              )
            ) : null}
          </div>
        </RP.Content>
      </RP.Portal>
    </RP.Root>
  );
}

function AddColumn({ onAdd, count }: { onAdd: (name: string, type: PropType) => void; count: number }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  return (
    <RP.Root open={open} onOpenChange={(o) => (setOpen(o), setName(""))}>
      <RP.Trigger aria-label="Add a column" className="grid h-8 w-full place-items-center text-ink-3 outline-none hover:text-ink focus-visible:text-ink focus-visible:outline-1 focus-visible:outline-ink-3">
        <IconPlus size={14} />
      </RP.Trigger>
      <RP.Portal>
        <RP.Content align="end" sideOffset={2} collisionPadding={12} className={popClass}>
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} placeholder={`Column ${count}`} aria-label="New column name" autoFocus />
          <div className="flex flex-col">
            <p className="px-2 pb-1 text-xs text-ink-3">Pick a type to add it</p>
            <div className="grid grid-cols-2">
              {PROP_TYPES.filter((t) => t !== "title").map((t) => {
                const TI = TYPE_ICON[t];
                return (
                  <button
                    key={t}
                    type="button"
                    className={typeItem}
                    onClick={() => {
                      onAdd(name.trim() || TYPE_LABEL[t], t);
                      setOpen(false);
                    }}
                  >
                    <TI size={14} /> {TYPE_LABEL[t]}
                  </button>
                );
              })}
            </div>
          </div>
        </RP.Content>
      </RP.Portal>
    </RP.Root>
  );
}

/* ---------- sort and filter controls ---------- */

function SortButton({ props, sort, onSort }: { props: Prop[]; sort: { propId: string; dir: "asc" | "desc" } | null; onSort: (s: { propId: string; dir: "asc" | "desc" } | null) => void }) {
  const [open, setOpen] = useState(false);
  const [propId, setPropId] = useState(sort?.propId ?? props[0]?.id ?? "");
  const [dir, setDir] = useState<"asc" | "desc">(sort?.dir ?? "asc");
  return (
    <RP.Root open={open} onOpenChange={setOpen}>
      <RP.Trigger asChild>
        <Button size="sm" variant="ghost" icon={<IconSort size={14} />} className={cx(sort && "text-ink")}>
          Sort
        </Button>
      </RP.Trigger>
      <RP.Portal>
        <RP.Content align="end" sideOffset={4} collisionPadding={12} className={popClass}>
          <div className="grid grid-cols-[1fr_auto] gap-2">
            <select aria-label="Sort by" value={propId} onChange={(e) => setPropId(e.target.value)} className={selectClass}>
              {props.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <select aria-label="Direction" value={dir} onChange={(e) => setDir(e.target.value as "asc" | "desc")} className={selectClass}>
              <option value="asc">Ascending</option>
              <option value="desc">Descending</option>
            </select>
          </div>
          <div className="flex justify-end gap-2">
            {sort ? (
              <Button size="sm" variant="ghost" onClick={() => (onSort(null), setOpen(false))}>
                Clear
              </Button>
            ) : null}
            <Button size="sm" variant="primary" icon={<IconCheck size={14} />} onClick={() => (onSort({ propId, dir }), setOpen(false))}>
              Apply
            </Button>
          </div>
        </RP.Content>
      </RP.Portal>
    </RP.Root>
  );
}

function FilterButton({ props, people, onAdd }: { props: Prop[]; people: Person[]; onAdd: (f: Filter) => void }) {
  const [open, setOpen] = useState(false);
  const [propId, setPropId] = useState(props[0]?.id ?? "");
  const prop = props.find((p) => p.id === propId) ?? props[0];
  const ops = prop ? opsFor(prop.type) : [];
  const [op, setOp] = useState<FilterOp>(ops[0] ?? "equals");
  const [value, setValue] = useState("");
  const realOp = ops.includes(op) ? op : ops[0];
  const needsValue = realOp === "equals" || realOp === "contains";
  const choices = prop && hasOptions(prop.type) ? prop.options.map((o) => ({ id: o.id, name: o.name })) : prop?.type === "person" ? people : null;
  return (
    <RP.Root open={open} onOpenChange={(o) => (setOpen(o), setValue(""))}>
      <RP.Trigger asChild>
        <Button size="sm" variant="ghost" icon={<IconFilter size={14} />}>
          Filter
        </Button>
      </RP.Trigger>
      <RP.Portal>
        <RP.Content align="end" sideOffset={4} collisionPadding={12} className={popClass}>
          <div className="grid grid-cols-2 gap-2">
            <select aria-label="Column" value={prop?.id} onChange={(e) => (setPropId(e.target.value), setValue(""))} className={selectClass}>
              {props.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <select aria-label="Condition" value={realOp} onChange={(e) => setOp(e.target.value as FilterOp)} className={selectClass}>
              {ops.map((o) => (
                <option key={o} value={o}>
                  {OP_LABEL[o]}
                </option>
              ))}
            </select>
          </div>
          {needsValue ? (
            choices ? (
              <select aria-label="Value" value={value} onChange={(e) => setValue(e.target.value)} className={selectClass}>
                <option value="">Choose…</option>
                {choices.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            ) : (
              <Input
                aria-label="Value"
                type={prop?.type === "date" ? "date" : prop?.type === "number" ? "number" : "text"}
                value={value}
                onChange={(e) => setValue(e.target.value)}
                className="[color-scheme:dark]"
                autoFocus
              />
            )
          ) : null}
          <div className="flex justify-end">
            <Button
              size="sm"
              variant="primary"
              disabled={!prop || (needsValue && !value)}
              onClick={() => {
                onAdd({ propId: prop.id, op: realOp, value: needsValue ? value : "" });
                setOpen(false);
              }}
            >
              Add filter
            </Button>
          </div>
        </RP.Content>
      </RP.Portal>
    </RP.Root>
  );
}
