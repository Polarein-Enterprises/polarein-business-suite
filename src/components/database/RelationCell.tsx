"use client";

/*
 * 7.2 relation cell (TB-5, package 3C): renders linked rows as clickable chips (or "Restricted row" when the
 * viewer lacks access to the target), and opens a popover picker searching the target table via
 * `searchRelationTargets`. Writes go through `setRelationLinks` (updating `row_links` on both sides).
 */
import { useTranslations } from "next-intl";
import { OpenBlockersBadge, useOpenBlockers } from "./more/BlockerWarning";
import { Popover as RP } from "radix-ui";
import Link from "next/link";
import { Fragment, Suspense, lazy, useEffect, useRef, useState, useTransition } from "react";
import { createLinkedRow, searchLinkObjects, searchRelationTargets, setRelationLinks } from "@/server/relation-actions";
import { OBJECT_KINDS, objectHref, parseKinds, type ObjectKind } from "@/lib/object-links";
import type { LinkItem } from "@/server/relations";
import type { AnyProp } from "@/lib/props/registry";
import { cx } from "@/components/ui/cx";
import { UndoStatus, useUndo } from "@/components/ui/UndoStatus";
import { Avatar } from "@/components/ui/Avatar";
import { TeamspaceIcon } from "@/components/ui/TeamspaceIcon";
import { IconCheck, IconClose, IconDashboard, IconDocument, IconMeetings, IconPage, IconPlus, IconTable, IconUser, IconWorkspace } from "@/components/ui/icons";

// Lazy: PropEditor → cell-registry → cells → RelationCell would be an import cycle.
const PropEditor = lazy(() => import("./PropEditor").then((m) => ({ default: m.PropEditor })));

type TargetOption = { id: string; title: string; iconEmoji: string | null; iconUrl?: string | null; kind?: ObjectKind; hint?: string | null };

const KIND_ICON = { page: IconPage, table: IconTable, row: IconDocument, dashboard: IconDashboard, meeting: IconMeetings, teamspace: IconWorkspace, person: IconUser } as const;
/** The emoji of a page, else its kind's icon (relations that link any object, 7.2.5). */
function KindMark({ kind, icon, iconUrl, title = "", size = 12 }: { kind?: ObjectKind; icon?: string | null; iconUrl?: string | null; title?: string; size?: number }) {
  if (!kind) return null;
  // Same as the sidebar: the teamspace's own icon, else its first letter.
  if (kind === "teamspace") return <TeamspaceIcon emoji={icon} url={iconUrl} size={Math.max(size, 14)} fallback={<span className="grid shrink-0 place-items-center rounded-full bg-active text-ink-2" style={{ width: Math.max(size, 14), height: Math.max(size, 14), fontSize: 9, fontWeight: 600 }}>{title.trim().charAt(0).toUpperCase() || "?"}</span>} />;
  if (kind === "person") return <Avatar name={title} seed={title} size="xs" className="size-4 text-[8px]" />;
  if (icon) return <span className="shrink-0 text-xs leading-none">{icon}</span>;
  const I = KIND_ICON[kind];
  return <I size={size} className="shrink-0 text-ink-3" />;
}

export function normalizeLinks(value: unknown): LinkItem[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((x): LinkItem | null => {
      if (typeof x === "string") return { id: x, title: x };
      if (x && typeof x === "object" && "id" in x && typeof (x as { id: unknown }).id === "string") {
        const o = x as { id: string; title?: unknown; restricted?: unknown; kind?: unknown; icon?: unknown; iconUrl?: unknown };
        const kind = OBJECT_KINDS.find((k) => k === o.kind);
        return { id: o.id, title: typeof o.title === "string" ? o.title : "Untitled", ...(o.restricted ? { restricted: true } : {}), ...(kind ? { kind } : {}), ...(typeof o.icon === "string" ? { icon: o.icon } : {}), ...(typeof o.iconUrl === "string" ? { iconUrl: o.iconUrl } : {}) };
      }
      return null;
    })
    .filter((x): x is LinkItem => Boolean(x));
}

/** Esc from a cell picker inside a table grid puts focus back on the grid, so the arrow keys keep moving the cell. */
export function useGridReturn() {
  const trigger = useRef<HTMLButtonElement>(null);
  const escaped = useRef(false);
  return {
    trigger,
    onEscapeKeyDown: () => void (escaped.current = true),
    onCloseAutoFocus: (e: Event) => {
      const grid = escaped.current ? trigger.current?.closest<HTMLElement>("[data-grid]") : null;
      escaped.current = false;
      if (!grid) return;
      e.preventDefault();
      grid.focus({ preventScroll: true });
    },
  };
}

export function RelationDisplay({ value, onRemove }: { value: unknown; onRemove?: (id: string) => void }) {
  const t = useTranslations("database.relation");
  const items = normalizeLinks(value);
  if (!items.length) return null;
  const hidden = items.filter((i) => i.restricted).length;
  return (
    <span className="flex min-w-0 items-center gap-1 overflow-hidden">
      {items.map((item) =>
        item.restricted ? null : (
          <span key={item.id} className="group/chip inline-flex h-5 max-w-40 shrink-0 items-center rounded-xs bg-hover text-sm font-medium text-ink-2 transition-colors hover:bg-active hover:text-ink">
            <Link href={objectHref(item.kind, item.id)} onClick={(e) => e.stopPropagation()} className="flex min-w-0 items-center gap-1 px-1.5 underline-offset-2 hover:underline">
              <KindMark kind={item.kind} icon={item.icon} iconUrl={item.iconUrl} title={item.title} size={11} />
              <span className="truncate">{item.title || t("untitled")}</span>
            </Link>
            {onRemove ? (
              <span
                role="button"
                aria-label={t("unlink", { title: item.title || t("untitled") })}
                onClick={(e) => (e.stopPropagation(), e.preventDefault(), onRemove(item.id))}
                className="mr-0.5 hidden size-4 shrink-0 cursor-pointer place-items-center rounded-xs text-ink-3 hover:text-ink group-hover/chip:grid"
              >
                <IconClose size={10} />
              </span>
            ) : null}
          </span>
        ),
      )}
      {hidden ? (
        <span className="inline-flex h-5 shrink-0 items-center rounded-xs bg-hover px-1.5 text-sm text-ink-3">
          <span className="truncate">{t("hidden", { count: hidden })}</span>
        </span>
      ) : null}
    </span>
  );
}

/** The empty-query target list, fetched when the pointer reaches a cell so the picker opens with options; reused for 5 s. */
const warm = new Map<string, { at: number; p: ReturnType<typeof searchRelationTargets> }>();
function emptyTargets(id: string, ex?: { rowId: string; propId: string }) {
  const key = `${id}:${ex?.rowId}:${ex?.propId}`;
  const hit = warm.get(key);
  if (hit && Date.now() - hit.at < 5000) return hit.p;
  const p = searchRelationTargets(id, "", 0, ex);
  warm.set(key, { at: Date.now(), p });
  p.catch(() => warm.delete(key));
  return p;
}

export function RelationCell({
  prop,
  value,
  rowId,
  label,
  onLinks,
}: {
  prop: AnyProp;
  value: unknown;
  rowId?: string;
  label: string;
  /** A view's write path (act + mapRow, M6): saves the links and merges the recomputed rows. */
  onLinks?: (items: LinkItem[]) => Promise<void>;
}) {
  const targetDbId = prop.config?.relation?.databaseId;
  const anyKinds = prop.config?.links ? parseKinds(prop.config.links.kinds) : null; // 7.2.5: links any object
  const [setup, setSetup] = useState(false);
  const [kindFilter, setKindFilter] = useState<ObjectKind | null>(null);
  const limitOne = prop.config?.relation?.limit === 1;
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [options, setOptions] = useState<TargetOption[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [draft, setDraft] = useState<LinkItem[] | null>(null);
  const [, start] = useTransition();
  const toast = useUndo(6000);
  const back = useGridReturn();
  const tr = useTranslations("database.relation");
  const tKind = useTranslations("labels.objectKind");

  useEffect(() => setDraft(null), [value]);
  const current = draft ?? normalizeLinks(value);
  const selectedIds = new Set(current.map((c) => c.id));
  const stillBlocked = useOpenBlockers(prop.config?.relation?.blockedBy, current.map((c) => c.id));

  useEffect(() => {
    if (!open || (!targetDbId && !anyKinds)) return;
    let live = true;
    setLoading(true);
    const ex = rowId ? { rowId, propId: prop.id } : undefined;
    const t = setTimeout(() => {
      (anyKinds
        ? searchLinkObjects(kindFilter ? [kindFilter] : anyKinds, q, 0, ex).then((r) => ({ rows: r.items.map((i): TargetOption => ({ id: i.id, title: i.title, iconEmoji: i.iconEmoji, iconUrl: i.iconUrl, kind: i.kind, hint: i.hint })), next: r.next }))
        : q
          ? searchRelationTargets(targetDbId!, q, 0, ex)
          : emptyTargets(targetDbId!, ex)
      )
        .then((r) => live && (setOptions(r.rows), setNext(r.next)))
        .catch(() => live && (setOptions([]), setNext(null)))
        .finally(() => live && setLoading(false));
    }, q ? 120 : 0);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [open, targetDbId, q, rowId, prop.id, kindFilter]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!targetDbId && !anyKinds) {
    // A relation with no target yet (Change type to Relation): the cell opens its settings.
    return (
      <>
        <button type="button" onClick={() => setSetup(true)} className="flex h-9 w-full items-center px-2 text-left text-sm text-ink-3 outline-none hover:text-ink focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-(--accent-mark)">
          {tr("configure")}
        </button>
        {setup ? <Suspense fallback={null}><PropEditor prop={prop} open onOpenChange={setSetup} /></Suspense> : null}
      </>
    );
  }
  if (!rowId) {
    return (
      <span className="flex h-9 items-center px-2 text-sm text-ink-3">
        <RelationDisplay value={value} />
      </span>
    );
  }

  const more = () => {
    if (next === null || (!targetDbId && !anyKinds)) return;
    setLoading(true);
    const ex = rowId ? { rowId, propId: prop.id } : undefined;
    void (anyKinds
      ? searchLinkObjects(kindFilter ? [kindFilter] : anyKinds, q, next, ex).then((r) => ({ rows: r.items.map((i): TargetOption => ({ id: i.id, title: i.title, iconEmoji: i.iconEmoji, iconUrl: i.iconUrl, kind: i.kind, hint: i.hint })), next: r.next }))
      : searchRelationTargets(targetDbId!, q, next, ex)
    )
      .then((r) => (setOptions((o) => [...o, ...r.rows.filter((x) => !o.some((y) => y.id === x.id))]), setNext(r.next)))
      .finally(() => setLoading(false));
  };

  const create = () => {
    const title = q.trim();
    if (!title || !rowId || anyKinds) return;
    start(async () => {
      const r = await createLinkedRow(rowId, prop.id, title);
      if (!r.ok) return void toast.show(r.error);
      const item = { id: r.data.row.id, title: r.data.row.title || "Untitled" };
      setQ("");
      const nextItems = limitOne ? [item] : [...current.filter((c) => c.id !== item.id), item];
      setDraft(nextItems);
      if (limitOne) setOpen(false);
      if (onLinks) void onLinks(nextItems);
    });
  };

  const unlink = (id: string) => toggle({ id, title: "", iconEmoji: null });

  const toggle = (opt: TargetOption) => {
    const exists = selectedIds.has(opt.id);
    const next: LinkItem[] = exists
      ? current.filter((c) => c.id !== opt.id)
      : limitOne
        ? [{ id: opt.id, title: opt.title || "Untitled", ...(opt.kind ? { kind: opt.kind, icon: opt.iconEmoji, iconUrl: opt.iconUrl } : {}) }]
        : [...current, { id: opt.id, title: opt.title || "Untitled", ...(opt.kind ? { kind: opt.kind, icon: opt.iconEmoji, iconUrl: opt.iconUrl } : {}) }];

    setDraft(next);
    if (limitOne && !exists) setOpen(false);
    if (onLinks) return void onLinks(next);
    start(async () => {
      const r = await setRelationLinks(
        rowId,
        prop.id,
        next.map((n) => n.id),
      );
      if (!r.ok) {
        setDraft(null);
        toast.show(r.error);
      }
    });
  };

  return (
    <RP.Root open={open} onOpenChange={(o) => (setOpen(o), setQ(""))}>
      <RP.Trigger
        ref={back.trigger}
        aria-label={label}
        onPointerEnter={() => void (targetDbId && emptyTargets(targetDbId, rowId ? { rowId, propId: prop.id } : undefined).catch(() => {}))}
        className="flex h-9 w-full min-w-0 items-center gap-1 overflow-hidden px-2 text-left outline-none focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-(--accent-mark) data-[state=open]:rounded-sm data-[state=open]:outline-1 data-[state=open]:-outline-offset-1 data-[state=open]:outline-(--accent-mark)"
      >
        {current.length ? (
          <>
            <RelationDisplay value={current} onRemove={unlink} />
            {stillBlocked ? <OpenBlockersBadge n={stillBlocked} /> : null}
          </>
        ) : (
          <span className="flex items-center gap-1 text-sm text-ink-3 opacity-0 group-hover:opacity-100">
            <IconPlus size={12} /> {tr("link")}
          </span>
        )}
      </RP.Trigger>
      <RP.Portal>
        <RP.Content align="start" sideOffset={2} collisionPadding={12} onEscapeKeyDown={back.onEscapeKeyDown} onCloseAutoFocus={back.onCloseAutoFocus} className="pop-in z-50 flex w-64 flex-col rounded-md bg-overlay p-1">
          <input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            // Same close rules as the other pickers (cells.tsx PickSearch): Enter on empty or Tab closes, Backspace on empty unlinks the last row.
            onKeyDown={(e) => {
              const last = current[current.length - 1];
              if (e.key === "Enter") {
                e.preventDefault();
                if (!q.trim()) setOpen(false);
                else if (options[0]) toggle(options[0]);
                else return create();
                setQ("");
              } else if (e.key === "Backspace" && !q && last) {
                e.preventDefault();
                toggle({ id: last.id, title: last.title, iconEmoji: null });
              } else if (e.key === "Tab") setOpen(false);
            }}
            placeholder={anyKinds ? tr("search") : tr("searchRows")}
            aria-label={tr("searchLabel")}
            className="mb-1 h-8 w-full border-b border-line bg-transparent px-2 text-base text-ink outline-none placeholder:text-ink-4"
          />
          {anyKinds && anyKinds.length > 1 ? (
            <div className="mb-1 flex flex-wrap gap-1 px-1">
              {[null, ...anyKinds].map((k) => (
                <button key={k ?? "all"} type="button" aria-pressed={kindFilter === k} onClick={() => setKindFilter(k)} className={cx("h-6 rounded-full px-2 text-xs outline-none transition-colors", kindFilter === k ? "bg-active text-ink" : "text-ink-3 hover:bg-hover hover:text-ink")}>
                  {k ? tKind(k) : tr("all")}
                </button>
              ))}
            </div>
          ) : null}
          <div className="flex max-h-64 flex-col overflow-y-auto">
            {(() => {
              const list = [...current.filter((c) => !c.restricted && (!q || c.title.toLowerCase().includes(q.toLowerCase())) && (!kindFilter || c.kind === kindFilter)).map((c): TargetOption => ({ id: c.id, title: c.title, iconEmoji: c.icon ?? null, iconUrl: c.iconUrl, kind: c.kind })), ...options.filter((o) => !selectedIds.has(o.id))];
              // Linked ones first as ticked, then the matches; with several kinds the matches are grouped by kind.
              const ordered = anyKinds ? [...list.filter((o) => selectedIds.has(o.id)), ...OBJECT_KINDS.flatMap((k) => list.filter((o) => !selectedIds.has(o.id) && o.kind === k))] : list;
              return ordered.map((opt, i) => {
              const on = selectedIds.has(opt.id);
              const head = anyKinds && !on && opt.kind && (i === 0 || ordered[i - 1].kind !== opt.kind || selectedIds.has(ordered[i - 1].id));
              return (
                <Fragment key={opt.id}>
                {head ? <p className="px-2 pt-1.5 pb-0.5 text-xs font-medium text-ink-3">{tKind(opt.kind!)}</p> : null}
                <button
                  type="button"
                  aria-pressed={on}
                  onClick={() => toggle(opt)}
                  className={cx(
                    "flex min-h-8 w-full items-center gap-2 rounded-sm px-2 text-left text-base text-ink-2 outline-none transition-colors hover:bg-hover hover:text-ink focus-visible:bg-hover focus-visible:text-ink focus-visible:outline-1 focus-visible:outline-(--accent-mark)",
                  )}
                >
                  {opt.kind ? <KindMark kind={opt.kind} icon={opt.iconEmoji} iconUrl={opt.iconUrl} title={opt.title} size={14} /> : null}
                  <span className="flex-1 truncate">
                    {!opt.kind && opt.iconEmoji ? `${opt.iconEmoji} ` : ""}
                    {opt.title || tr("untitled")}
                  </span>
                  {opt.hint ? <span className="max-w-24 shrink-0 truncate text-xs text-ink-4">{opt.hint}</span> : null}
                  {on ? <IconCheck size={14} className="text-accent-text" /> : null}
                </button>
                </Fragment>
              );
              });
            })()}
            {next !== null ? (
              <button type="button" onClick={more} disabled={loading} className="flex min-h-8 w-full items-center rounded-sm px-2 text-left text-sm text-ink-3 outline-none hover:bg-hover hover:text-ink">
                {loading ? tr("loading") : tr("loadMore")}
              </button>
            ) : null}
            {loading && !options.length ? <p className="px-2 py-1.5 text-sm text-ink-3">{tr("loading")}</p> : null}
            {!loading && !options.length && !current.length ? <p className="px-2 py-1.5 text-sm text-ink-3">{tr("noMatch")}</p> : null}
          </div>
          {q.trim() && !anyKinds ? (
            <button type="button" onClick={create} className="mt-1 flex min-h-8 w-full items-center gap-2 rounded-sm border-t border-line px-2 text-left text-base text-ink-2 outline-none hover:bg-hover hover:text-ink">
              <IconPlus size={12} className="shrink-0" />
              <span className="truncate">{tr("create", { title: q.trim() })}</span>
            </button>
          ) : null}
        </RP.Content>
      </RP.Portal>
      {toast.status ? <UndoStatus status={toast.status} toast /> : null}
    </RP.Root>
  );
}
