"use client";

import { DropdownMenu as DM } from "radix-ui";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useContext, useEffect, useMemo, useState, useTransition, type DragEvent, type ReactNode } from "react";
import { createPage, duplicatePage, movePage, moveTeamspace, setFavorite, trashPage } from "@/server/actions";
import { IconButton } from "@/components/ui/Button";
import { IconChevronRight, IconCopy, IconMore, IconPage, IconPlus, IconStar, IconTable, IconTrash } from "@/components/ui/icons";
import { AddMenu } from "@/components/database/AddMenu";
import { cx } from "@/components/ui/cx";
import { TeamspaceDropTarget } from "@/components/people/TeamspaceDropTarget";
import { PAGE_MIME, TEAMSPACE_MIME, carries, dropNeighbours, isId, readDrag } from "@/lib/dnd";
import { buildTrees, type TreeNode } from "@/lib/tree";
import type { Sidebar } from "@/server/pages";

/* ---------- shared state: favourites, the row being dragged ---------- */

type Ctx = {
  favIds: Set<string>;
  dragId: string | null;
  setDragId: (id: string | null) => void;
  siblingsOf: (n: TreeNode) => TreeNode[];
  parents: Map<string, string | null>;
};
const TreeCtx = createContext<Ctx | null>(null);
const useTree = () => useContext(TreeCtx)!;

export function useTrees(sidebar: Sidebar) {
  return useMemo(() => buildTrees(sidebar.pages), [sidebar.pages]);
}

export function TreeProvider({ sidebar, children }: { sidebar: Sidebar; children: ReactNode }) {
  const [dragId, setDragId] = useState<string | null>(null);
  const trees = useTrees(sidebar);
  const parents = useMemo(() => new Map(sidebar.pages.map((p) => [p.id, p.parentId])), [sidebar.pages]);
  const ctx: Ctx = {
    favIds: new Set(sidebar.favorites.map((f) => f.id)),
    dragId,
    setDragId,
    parents,
    siblingsOf: (n) => {
      if (n.parentId) {
        const find = (list: TreeNode[]): TreeNode[] | undefined => {
          for (const x of list) {
            if (x.id === n.parentId) return x.children;
            const r = find(x.children);
            if (r) return r;
          }
        };
        for (const roots of trees.values()) {
          const r = find(roots);
          if (r) return r;
        }
      }
      return trees.get(n.teamspaceId ? `ts:${n.teamspaceId}` : "mine") ?? [];
    },
  };
  return <TreeCtx.Provider value={ctx}>{children}</TreeCtx.Provider>;
}

/* ---------- which rows are open: one set per tree, so the sidebar and the Workspace page open independently ---------- */

type Expansion = { expanded: Set<string>; toggle: (id: string, open?: boolean) => void };
const ExpansionCtx = createContext<Expansion | null>(null);
const useExpansion = () => useContext(ExpansionCtx)!;

/** `storageKey` remembers open rows across visits; `followActive` also opens the ancestors of the page being viewed. */
export function ExpansionProvider({ storageKey, followActive = false, children }: { storageKey: string; followActive?: boolean; children: ReactNode }) {
  const pathname = usePathname();
  const { parents } = useTree();
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  useEffect(() => {
    try {
      setExpanded(new Set(JSON.parse(localStorage.getItem(storageKey) ?? "[]")));
    } catch {}
  }, [storageKey]);

  const activeId = followActive && pathname.startsWith("/p/") ? pathname.slice(3) : null;
  useEffect(() => {
    if (!activeId) return;
    setExpanded((prev) => {
      const next = new Set(prev);
      for (let cur = parents.get(activeId) ?? null; cur; cur = parents.get(cur) ?? null) next.add(cur);
      return next.size === prev.size ? prev : next;
    });
  }, [activeId, parents]);

  const value: Expansion = {
    expanded,
    toggle: (id, open) =>
      setExpanded((prev) => {
        const next = new Set(prev);
        if (open ?? !next.has(id)) next.add(id);
        else next.delete(id);
        localStorage.setItem(storageKey, JSON.stringify([...next].slice(-500)));
        return next;
      }),
  };
  return <ExpansionCtx.Provider value={value}>{children}</ExpansionCtx.Provider>;
}

/* ---------- a home: a teamspace or My pages ---------- */

/**
 * `href` turns the label into a link (a teamspace's overview). The header takes dropped pages and people
 * (TeamspaceDropTarget); with `order` (teamspace ids in sidebar order) it can be dragged to reorder.
 */
export function HomeSection({ label, icon, href, teamspaceId, roots, order, showProgress }: { label: string; icon?: ReactNode; href?: string; teamspaceId: string | null; roots: TreeNode[]; order?: string[]; showProgress?: boolean }) {
  const pathname = usePathname();
  const active = Boolean(href) && pathname === href;
  const [over, setOver] = useState<"before" | "after" | null>(null);
  const [, start] = useTransition();
  const reorder = Boolean(order && teamspaceId);
  const half = (e: DragEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return e.clientY < r.top + r.height / 2 ? "before" : "after";
  };
  return (
    <div className="flex flex-col">
      <TeamspaceDropTarget teamspaceId={teamspaceId} name={label}>
        <div
          draggable={reorder || undefined}
          onDragStart={(e) => {
            if (!reorder || carries(e.dataTransfer, PAGE_MIME)) return;
            e.dataTransfer.effectAllowed = "move";
            e.dataTransfer.setData(TEAMSPACE_MIME, JSON.stringify(teamspaceId));
          }}
          onDragOver={(e) => {
            if (!reorder || !carries(e.dataTransfer, TEAMSPACE_MIME)) return;
            e.preventDefault();
            setOver(half(e));
          }}
          onDragLeave={() => setOver(null)}
          onDrop={(e) => {
            if (!reorder || !carries(e.dataTransfer, TEAMSPACE_MIME)) return;
            e.preventDefault();
            setOver(null);
            const id = readDrag(e.dataTransfer, TEAMSPACE_MIME, isId);
            const to = id && dropNeighbours(order!, id, teamspaceId!, half(e));
            if (to) start(async () => void (await moveTeamspace(id, to.beforeId, to.afterId)));
          }}
          className="group relative flex h-8 items-center gap-2 px-2.5 text-sm text-ink-3"
        >
          {over ? <span aria-hidden className={cx("absolute inset-x-1 h-px bg-ink", over === "before" ? "top-0" : "bottom-0")} /> : null}
          {icon ? <span className="w-4 text-center text-sm">{icon}</span> : null}
          {href ? (
            <Link href={href} aria-current={active ? "page" : undefined} className={cx("flex-1 truncate hover:text-ink", active && "font-semibold text-ink")}>
              {label}
            </Link>
          ) : (
            <span className="flex-1 truncate">{label}</span>
          )}
          <AddMenu
            teamspaceId={teamspaceId}
            showProgress={showProgress}
            trigger={<IconButton label={`Add to ${label}`} noTooltip icon={<IconPlus size={14} />} size="sm" className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 pointer-coarse:opacity-100" />}
          />
        </div>
      </TeamspaceDropTarget>
      {roots.length ? roots.map((n) => <Row key={n.id} node={n} depth={0} />) : <p className="px-2.5 py-1 pl-8 text-sm text-ink-3">No pages</p>}
    </div>
  );
}

/* ---------- one page row ---------- */

type Drop = "before" | "inside" | "after" | null;

function Row({ node, depth, index = 0 }: { node: TreeNode; depth: number; index?: number }) {
  const router = useRouter();
  const pathname = usePathname();
  const { dragId, setDragId, siblingsOf } = useTree();
  const { expanded, toggle } = useExpansion();
  const [drop, setDrop] = useState<Drop>(null);
  const [, start] = useTransition();
  const open = expanded.has(node.id);
  const active = pathname === `/p/${node.id}`;

  const zone = (e: DragEvent<HTMLDivElement>): Drop => {
    const r = e.currentTarget.getBoundingClientRect();
    const y = (e.clientY - r.top) / r.height;
    return y < 0.28 ? "before" : y > 0.72 ? "after" : "inside";
  };
  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    const where = zone(e);
    const id = dragId;
    setDrop(null);
    setDragId(null);
    if (!id || id === node.id) return;
    if (where === "inside") {
      toggle(node.id, true);
      start(async () => void (await movePage({ pageId: id, parentId: node.id, teamspaceId: node.teamspaceId })));
      return;
    }
    const sibs = siblingsOf(node).filter((s) => s.id !== id);
    const i = sibs.findIndex((s) => s.id === node.id);
    const beforeId = where === "before" ? (sibs[i - 1]?.id ?? null) : node.id;
    const afterId = where === "before" ? node.id : (sibs[i + 1]?.id ?? null);
    start(async () => void (await movePage({ pageId: id, parentId: node.parentId, teamspaceId: node.teamspaceId, beforeId, afterId })));
  };

  return (
    <>
      <div
        draggable
        onDragStart={(e) => {
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData(PAGE_MIME, JSON.stringify({ id: node.id, title: node.title }));
          setDragId(node.id);
        }}
        onDragEnd={() => setDragId(null)}
        onDragOver={(e) => {
          if (!dragId || dragId === node.id) return;
          e.preventDefault();
          setDrop(zone(e));
        }}
        onDragLeave={() => setDrop(null)}
        onDrop={onDrop}
        style={{ paddingLeft: 4 + depth * 14, "--i": index } as React.CSSProperties}
        className={cx(
          depth > 0 && "enter",
          "group relative flex h-8 items-center gap-1 rounded-xs pr-1 text-base",
          active ? "font-semibold text-ink" : "text-ink-2 hover:text-ink",
          dragId === node.id && "opacity-45",
          drop === "inside" && "outline outline-1 -outline-offset-1 outline-ink",
        )}
      >
        {drop === "before" ? <span aria-hidden className="absolute inset-x-1 top-0 h-px bg-ink" /> : null}
        {drop === "after" ? <span aria-hidden className="absolute inset-x-1 bottom-0 h-px bg-ink" /> : null}
        <button
          type="button"
          aria-label={open ? "Collapse" : "Expand"}
          onClick={() => toggle(node.id)}
          className={cx("grid size-6 shrink-0 place-items-center text-ink-3 hover:text-ink", !node.children.length && "invisible")}
        >
          <IconChevronRight size={14} className={cx("transition-transform duration-150 motion-reduce:transition-none", open && "rotate-90")} />
        </button>
        <Link href={`/p/${node.id}`} className="flex min-w-0 flex-1 items-center gap-2" aria-current={active ? "page" : undefined}>
          <span className="w-4 shrink-0 text-center text-sm">{node.iconEmoji ?? (node.kind === "database" ? <IconTable size={15} className="inline text-ink-3" /> : <IconPage size={15} className="inline text-ink-3" />)}</span>
          <span className="truncate">{node.title || "Untitled"}</span>
        </Link>
        <span className="flex opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 has-[[data-state=open]]:opacity-100 pointer-coarse:opacity-100">
          <RowMenu node={node} />
          {node.kind !== "database" ? (
            <AddMenu parentId={node.id} onCreated={() => toggle(node.id, true)} trigger={<IconButton label="Add inside" noTooltip icon={<IconPlus size={14} />} size="sm" />} />
          ) : (
          <IconButton
            label="Add a row"
            icon={<IconPlus size={14} />}
            size="sm"
            onClick={() =>
              start(async () => {
                const r = await createPage({ parentId: node.id });
                if (r.ok) {
                  toggle(node.id, true);
                  router.push(`/p/${r.data}`);
                }
              })
            }
          />
          )}
        </span>
      </div>
      {open ? node.children.map((c, i) => <Row key={c.id} node={c} depth={depth + 1} index={i} />) : null}
    </>
  );
}

/* ---------- row menu ---------- */

const itemClass = "flex h-8 cursor-default items-center gap-2.5 rounded-xs px-2.5 text-base text-ink-2 outline-none data-[highlighted]:text-ink";

export function RowMenu({ node }: { node: Pick<TreeNode, "id" | "title"> }) {
  const router = useRouter();
  const pathname = usePathname();
  const { favIds } = useTree();
  const fav = favIds.has(node.id);
  const [, start] = useTransition();
  return (
    <DM.Root>
      <DM.Trigger asChild>
        <IconButton label={`More actions for ${node.title || "Untitled"}`} icon={<IconMore size={14} />} size="sm" />
      </DM.Trigger>
      <DM.Portal>
        <DM.Content align="start" sideOffset={4} className="pop-in z-50 min-w-48 rounded-md border border-line bg-canvas p-1">
          <DM.Item className={itemClass} onSelect={() => start(async () => void (await setFavorite(node.id, !fav)))}>
            <IconStar size={15} /> {fav ? "Remove from Favorites" : "Add to Favorites"}
          </DM.Item>
          <DM.Item
            className={itemClass}
            onSelect={() =>
              start(async () => {
                const r = await duplicatePage(node.id);
                if (r.ok) router.push(`/p/${r.data}`);
              })
            }
          >
            <IconCopy size={15} /> Duplicate
          </DM.Item>
          <DM.Separator className="my-1 h-px bg-line" />
          <DM.Item
            className={itemClass}
            onSelect={() =>
              start(async () => {
                await trashPage(node.id);
                if (pathname === `/p/${node.id}`) router.push("/");
              })
            }
          >
            <IconTrash size={15} /> Move to Trash
          </DM.Item>
        </DM.Content>
      </DM.Portal>
    </DM.Root>
  );
}
