"use client";

/*
 * A selectable, draggable list of people. Click selects one, Shift-click a range from the anchor,
 * Cmd/Ctrl-click (or a tap on touch) toggles one. Keys: arrows move, Shift+arrows extend, Space toggles,
 * Cmd/Ctrl-A selects all, Escape clears. Drag the selection onto a TeamspaceDropTarget, or use the
 * "Add to teamspace" menu (the keyboard and phone path). `compact` shows names only (sidebar, dialogs);
 * `addTo` swaps the menu for one teamspace's "Add selected" button and a per-row "Add".
 */
import { useTranslations } from "next-intl";
import { DropdownMenu as DM } from "radix-ui";
import { useEffect, useId, useState, type ComponentProps, type KeyboardEvent } from "react";
import { useDndMonitor, useDraggable } from "@dnd-kit/core";
import { Button } from "@/components/ui/Button";
import { IconChevronDown } from "@/components/ui/icons";
import { chevTrigger, cx } from "@/components/ui/cx";
import { TeamspaceIcon } from "@/components/ui/TeamspaceIcon";
import { emptySelection, select, type Selection } from "@/lib/people-selection";
import { DragStack, handles, noNativeDrag, type DragData } from "@/components/dnd/DndProvider";
import { useAddPeople } from "./TeamspaceDropTarget";
import { PersonPanel } from "./PersonPanel";
import { TeamChip } from "@/components/settings/org/TeamChip";

export type MemberListPerson = {
  id: string;
  name: string;
  jobTitle: string | null;
  email: string;
  employeeId?: string | null;
  active?: boolean;
  /** Organisation teams, shown as chips after the name (not in compact lists). */
  teams?: { id: string; name: string; color: string; emoji: string | null }[];
};
export type MemberListTeamspace = { id: string; name: string; iconEmoji: string | null; iconUrl?: string | null };

const itemClass = "flex h-(--row-menu) cursor-default items-center gap-2.5 rounded-sm px-2.5 text-sm text-ink outline-none data-[highlighted]:bg-hover";

export function MemberList({
  people,
  teamspaces,
  meId,
  label: labelProp,
  compact = false,
  hint: hintProp,
  addTo,
  onOpen: onOpenProp,
}: {
  people: MemberListPerson[];
  teamspaces: MemberListTeamspace[];
  /** Marks "You" on that row. */
  meId?: string;
  /** Accessible name of the list. */
  label?: string;
  /** Names only, short rows. */
  compact?: boolean;
  /** Shown when nothing is selected. */
  hint?: string;
  /** Add straight to this teamspace: "Add selected" and a per-row "Add" replace the menu. */
  addTo?: MemberListTeamspace;
  /** Open a person (their panel): double-click or Enter, as in Finder. A single click only selects. */
  onOpen?: (p: MemberListPerson) => void;
}) {
  const t = useTranslations("workspaceTools.people");
  const label = labelProp ?? t("label");
  const hint = hintProp ?? t("hint");
  const [sel, setSel] = useState<Selection>(emptySelection);
  const [active, setActive] = useState<string | null>(null);
  // With no onOpen, opening a person shows their PersonPanel (one per list).
  const [opened, setOpened] = useState<MemberListPerson | null>(null);
  const onOpen = onOpenProp ?? setOpened;
  const { status, add } = useAddPeople();
  const uid = useId();
  const optId = (id: string) => `${uid}-${id}`;
  const ids = people.map((p) => p.id);
  const showId = people.some((p) => p.employeeId !== undefined);
  const selectedSet = new Set(sel.selected);
  /** Inactive people can be selected but are never sent: the server only adds active people. */
  const sendable = (s: Selection) => people.filter((p) => s.selected.includes(p.id) && p.active !== false);

  /** Who a drag from `p` carries: the selection if `p` is in it, else just `p`; `p` first. */
  const dragged = (p: MemberListPerson) => (selectedSet.has(p.id) ? [p, ...people.filter((x) => x.id !== p.id && selectedSet.has(x.id))] : [p]);
  const dragData = (p: MemberListPerson): DragData => ({
    kind: "people",
    label: dragged(p).length === 1 ? p.name : t("many", { count: dragged(p).length }),
    ids: () => dragged(p).filter((x) => x.active !== false).map((x) => x.id),
    overlay: () => {
      const list = dragged(p);
      const top = document.getElementById(optId(p.id))?.getBoundingClientRect().top ?? 0;
      return <DragStack names={list.map((x) => x.name)} from={list.map((x) => (document.getElementById(optId(x.id))?.getBoundingClientRect().top ?? top) - top)} />;
    },
  });
  // Dragging an unselected row selects just it, as in Finder; every dragged row dims while its copy is away.
  const [lifted, setLifted] = useState<Set<string>>(new Set());
  useDndMonitor({
    onDragStart: ({ active: a }) => {
      const id = String(a.id);
      const p = id.startsWith(`${uid}:`) && people.find((x) => x.id === id.slice(uid.length + 1));
      if (!p) return;
      if (!selectedSet.has(p.id)) setSel((s) => select(ids, s, p.id, "one"));
      setActive(p.id);
      setLifted(new Set(dragged(p).map((x) => x.id)));
    },
    onDragEnd: () => setLifted(new Set()),
    onDragCancel: () => setLifted(new Set()),
  });

  /**
   * Rubber-band selection, Finder style: press on empty space in the list and drag; a translucent rectangle selects
   * every row it crosses. Shift or Cmd keeps the rows already selected.
   */
  const marquee = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || e.pointerType !== "mouse" || (e.target as Element).closest('[role="option"]')) return;
    e.preventDefault();
    e.currentTarget.focus();
    const x0 = e.clientX;
    const y0 = e.clientY;
    const keep = e.shiftKey || e.metaKey || e.ctrlKey ? sel.selected : [];
    const rows = people.flatMap((p) => {
      const r = document.getElementById(optId(p.id))?.getBoundingClientRect();
      return r ? [{ id: p.id, r }] : [];
    });
    const box = document.createElement("div");
    box.className = "marquee";
    document.body.append(box);
    let last = "";
    const move = (ev: PointerEvent) => {
      const [l, r, t, b] = [Math.min(x0, ev.clientX), Math.max(x0, ev.clientX), Math.min(y0, ev.clientY), Math.max(y0, ev.clientY)];
      box.style.cssText = `left:${l}px;top:${t}px;width:${r - l}px;height:${b - t}px`;
      const hit = rows.filter((x) => x.r.top < b && x.r.bottom > t && x.r.left < r && x.r.right > l).map((x) => x.id);
      const key = hit.join();
      if (key === last) return;
      last = key;
      setSel({ selected: ids.filter((id) => keep.includes(id) || hit.includes(id)), anchor: hit[0] ?? null });
      if (hit[0]) setActive(hit[0]);
    };
    const up = () => {
      box.remove();
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  useEffect(() => {
    if (active) document.getElementById(optId(active))?.scrollIntoView({ block: "nearest" });
  }, [active]); // eslint-disable-line react-hooks/exhaustive-deps

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!ids.length) return;
    const i = active ? ids.indexOf(active) : -1;
    const to = { ArrowDown: Math.min(i + 1, ids.length - 1), ArrowUp: Math.max(i - 1, 0), Home: 0, End: ids.length - 1 }[e.key];
    if (to !== undefined) {
      e.preventDefault();
      const id = ids[to];
      setSel((s) => (e.shiftKey ? select(ids, { ...s, anchor: s.anchor ?? active ?? id }, id, "range") : select(ids, s, id, "one")));
      setActive(id);
    } else if (e.key === " " && active) {
      e.preventDefault();
      setSel((s) => select(ids, s, active, "toggle"));
    } else if (e.key === "Enter" && active && onOpen) {
      e.preventDefault();
      const p = people.find((x) => x.id === active);
      if (p) onOpen(p);
    } else if (e.key === "Escape" && sel.selected.length) {
      e.preventDefault();
      setSel(emptySelection);
    } else if (e.key.toLowerCase() === "a" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      setSel({ selected: ids, anchor: active ?? ids[0] });
    }
  };

  // Columns follow the list's own width (container queries), so it fits a narrow side column or a full page.
  const grid = compact ? "flex items-center gap-2 px-2.5" : cx(
    "grid grid-cols-1 items-center px-2 @min-[400px]:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)] @min-[400px]:gap-4",
    showId ? "@min-[640px]:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1.5fr)_96px]" : "@min-[640px]:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1.5fr)]",
  );
  // Counts only people still listed: someone selected may have just been added and left the list.
  const n = people.filter((p) => selectedSet.has(p.id)).length;

  return (
    <div className="@container flex flex-col gap-2">
      <div className="flex min-h-8 flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        {n ? (
          <>
            <span className="num font-semibold text-ink">{t("selected", { count: n })}</span>
            {addTo ? (
              <Button size="sm" onClick={() => add(addTo.id, addTo.name, sendable(sel).map((p) => p.id))}>
                {t("addSelected")}
              </Button>
            ) : (
            <DM.Root>
              <DM.Trigger asChild>
                <Button size="sm" disabled={!teamspaces.length} className={chevTrigger}>
                  {t("addToTeamspace")} <IconChevronDown size={16} className="shrink-0" />
                </Button>
              </DM.Trigger>
              <DM.Portal>
                <DM.Content align="start" sideOffset={4} className="pop-in z-50 max-h-80 min-w-52 overflow-y-auto rounded-md bg-overlay p-1">
                  {teamspaces.map((s) => (
                    <DM.Item key={s.id} className={itemClass} onSelect={() => add(s.id, s.name, sendable(sel).map((p) => p.id))}>
                      <span className="flex w-4 justify-center"><TeamspaceIcon emoji={s.iconEmoji} url={s.iconUrl} /></span>
                      <span className="truncate">{s.name}</span>
                    </DM.Item>
                  ))}
                </DM.Content>
              </DM.Portal>
            </DM.Root>
            )}
            <Button size="sm" variant="ghost" onClick={() => setSel(emptySelection)}>
              {t("clear")}
            </Button>
          </>
        ) : (
          <span className="text-ink-3">
            {hint}
            {compact ? null : t("shiftHint")}
          </span>
        )}
        <span role="status" aria-live="polite" className="text-ink-2">
          {status}
        </span>
      </div>

      {compact ? null : (
      <div aria-hidden className={cx(grid, "border-b border-line py-2 text-xs font-medium text-ink-3")}>
        <span>{t("name")}</span>
        <span className="hidden @min-[400px]:block">{t("roleColumn")}</span>
        <span className="hidden @min-[640px]:block">{t("email")}</span>
        {showId ? <span className="hidden @min-[640px]:block">{t("employeeId")}</span> : null}
      </div>
      )}
      <div
        role="listbox"
        aria-label={label}
        aria-multiselectable
        aria-activedescendant={active ? optId(active) : undefined}
        tabIndex={0}
        onKeyDown={onKeyDown}
        onFocus={() => !active && ids[0] && setActive(ids[0])}
        onPointerDown={marquee}
        // Room below the rows to start a rubber band from.
        className={cx("group/list flex flex-col outline-none", compact ? "pb-4" : "-mt-2 pb-8")}
      >
        {people.map((p, i) => {
          const on = selectedSet.has(p.id);
          return (
            <DraggableRow
              key={p.id}
              dragId={`${uid}:${p.id}`}
              data={dragData(p)}
              lifted={lifted.has(p.id)}
              style={{ "--i": i } as React.CSSProperties}
              id={optId(p.id)}
              role="option"
              aria-selected={on}
              data-selected={on || undefined}
              data-active={p.id === active || undefined}
              onClick={(e) => {
                const touch = (e.nativeEvent as PointerEvent).pointerType === "touch";
                setSel((s) => select(ids, s, p.id, e.shiftKey ? "range" : e.metaKey || e.ctrlKey || touch ? "toggle" : "one"));
                setActive(p.id);
              }}
              onDoubleClick={onOpen && (() => onOpen(p))}
              className={cx(
                "enter",
                grid,
                "select-row",
                compact ? "min-h-7 cursor-default select-none text-base" : "min-h-11 cursor-default py-1.5 select-none text-base",
                "rounded-sm transition-colors group-focus-visible/list:data-active:outline group-focus-visible/list:data-active:outline-2 group-focus-visible/list:data-active:-outline-offset-2 group-focus-visible/list:data-active:outline-(--accent-mark)",
                on ? "text-ink" : "text-ink-2 hover:bg-hover hover:text-ink",
              )}
            >
              <span className={cx("truncate", compact && "flex-1", (on || p.active !== false) && "text-ink")}>
                {/* The name is a link to the profile; a plain click opens the panel (and still selects the row). */}
                <a
                  href={`/people/${p.id}`}
                  onClick={(e) => {
                    e.preventDefault();
                    if (!e.shiftKey && !e.metaKey && !e.ctrlKey) onOpen(p);
                  }}
                  className="hover:underline hover:decoration-ink-3 hover:underline-offset-4"
                >
                  {p.name}
                </a>
                {p.id === meId ? <span className="ml-2 text-sm font-normal text-ink-3">{t("you")}</span> : null}
                {p.active === false ? <span className="ml-2 text-sm font-normal text-ink-3">{t("inactive")}</span> : null}
                {!compact && p.teams?.length
                  ? p.teams.slice(0, 2).map((team) => <TeamChip key={team.id} team={team} className="ml-1.5 align-[1px] max-w-28" />)
                  : null}
                {!compact && (p.teams?.length ?? 0) > 2 ? <span className="num ml-1 text-xs text-ink-3">+{p.teams!.length - 2}</span> : null}
              </span>
              {compact ? null : (
                <>
                  <span className={cx("truncate text-sm @min-[400px]:text-base", !on && "text-ink-3 @min-[400px]:text-ink-2")}>{p.jobTitle ?? "—"}</span>
                  <span className="hidden truncate @min-[640px]:block">{p.email}</span>
                  {showId ? <span className={cx("num hidden truncate @min-[640px]:block", !on && "text-ink-3")}>{p.employeeId ?? "—"}</span> : null}
                </>
              )}
              {addTo ? (
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={t("addNamed", { name: p.name })}
                  disabled={p.active === false}
                  onMouseDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    add(addTo.id, addTo.name, [p.id]);
                  }}
                >
                  {t("add")}
                </Button>
              ) : null}
            </DraggableRow>
          );
        })}
      </div>
      {opened ? <PersonPanel key={opened.id} userId={opened.id} name={opened.name} open onOpenChange={(o) => !o && setOpened(null)} /> : null}
    </div>
  );
}

/** A person row that drags (mouse: press and move 4 px; touch: hold 250 ms). The keyboard path is the menu above. */
function DraggableRow({ dragId, data, lifted, className, ...props }: ComponentProps<"div"> & { dragId: string; data: DragData; lifted: boolean }) {
  const { listeners, setNodeRef } = useDraggable({ id: dragId, data });
  return <div ref={setNodeRef} {...props} {...noNativeDrag} {...handles(listeners).pointer} className={cx(className, "touch-manipulation transition-opacity", lifted && "opacity-40")} />;
}
