"use client";

/*
 * A selectable, draggable list of people. Click selects one, Shift-click a range from the anchor,
 * Cmd/Ctrl-click (or a tap on touch) toggles one. Keys: arrows move, Shift+arrows extend, Space toggles,
 * Cmd/Ctrl-A selects all, Escape clears. Drag the selection onto a TeamspaceDropTarget, or use the
 * "Add to teamspace" menu (the keyboard and phone path). `compact` shows names only (sidebar, dialogs);
 * `addTo` swaps the menu for one teamspace's "Add selected" button and a per-row "Add".
 */
import { DropdownMenu as DM } from "radix-ui";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { Button } from "@/components/ui/Button";
import { IconChevronDown } from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";
import { TeamspaceIcon } from "@/components/ui/TeamspaceIcon";
import { emptySelection, select, type Selection } from "@/lib/people-selection";
import { PEOPLE_MIME } from "@/lib/dnd";
import { useAddPeople } from "./TeamspaceDropTarget";

export type MemberListPerson = { id: string; name: string; jobTitle: string | null; email: string; employeeId?: string | null; active?: boolean };
export type MemberListTeamspace = { id: string; name: string; iconEmoji: string | null; iconUrl?: string | null };

const itemClass = "flex h-8 cursor-default items-center gap-2.5 rounded-xs px-2.5 text-base text-ink-2 outline-none data-[highlighted]:text-ink";

export function MemberList({
  people,
  teamspaces,
  meId,
  label = "People",
  compact = false,
  hint = "Drag people onto a teamspace",
  addTo,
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
}) {
  const [sel, setSel] = useState<Selection>(emptySelection);
  const [active, setActive] = useState<string | null>(null);
  const ghost = useRef<HTMLDivElement>(null);
  const { status, add } = useAddPeople();
  const uid = useId();
  const optId = (id: string) => `${uid}-${id}`;
  const ids = people.map((p) => p.id);
  const showId = people.some((p) => p.employeeId !== undefined);
  const selectedSet = new Set(sel.selected);
  /** Inactive people can be selected but are never sent: the server only adds active people. */
  const sendable = (s: Selection) => people.filter((p) => s.selected.includes(p.id) && p.active !== false);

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
            <span className="num font-semibold text-ink">{n} selected</span>
            {addTo ? (
              <Button size="sm" onClick={() => add(addTo.id, addTo.name, sendable(sel).map((p) => p.id))}>
                Add selected
              </Button>
            ) : (
            <DM.Root>
              <DM.Trigger asChild>
                <Button size="sm" disabled={!teamspaces.length}>
                  Add to teamspace <IconChevronDown size={14} />
                </Button>
              </DM.Trigger>
              <DM.Portal>
                <DM.Content align="start" sideOffset={4} className="pop-in z-50 max-h-80 min-w-52 overflow-y-auto rounded-md border border-line bg-canvas p-1">
                  {teamspaces.map((t) => (
                    <DM.Item key={t.id} className={itemClass} onSelect={() => add(t.id, t.name, sendable(sel).map((p) => p.id))}>
                      <span className="flex w-4 justify-center"><TeamspaceIcon emoji={t.iconEmoji} url={t.iconUrl} /></span>
                      <span className="truncate">{t.name}</span>
                    </DM.Item>
                  ))}
                </DM.Content>
              </DM.Portal>
            </DM.Root>
            )}
            <Button size="sm" variant="ghost" onClick={() => setSel(emptySelection)}>
              Clear
            </Button>
          </>
        ) : (
          <span className="text-ink-3">
            {hint}
            {compact ? null : ". Shift-click to select several."}
          </span>
        )}
        <span role="status" aria-live="polite" className="text-ink-2">
          {status}
        </span>
      </div>

      {compact ? null : (
      <div aria-hidden className={cx(grid, "border-b border-line py-2 text-sm text-ink-3")}>
        <span>Name</span>
        <span className="hidden @min-[400px]:block">Role</span>
        <span className="hidden @min-[640px]:block">Email</span>
        {showId ? <span className="hidden @min-[640px]:block">Employee ID</span> : null}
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
        className={cx("group/list flex flex-col outline-none", !compact && "-mt-2")}
      >
        {people.map((p, i) => {
          const on = selectedSet.has(p.id);
          return (
            <div
              key={p.id}
              style={{ "--i": i } as React.CSSProperties}
              id={optId(p.id)}
              role="option"
              aria-selected={on}
              data-active={p.id === active || undefined}
              draggable
              onClick={(e) => {
                const touch = (e.nativeEvent as PointerEvent).pointerType === "touch";
                setSel((s) => select(ids, s, p.id, e.shiftKey ? "range" : e.metaKey || e.ctrlKey || touch ? "toggle" : "one"));
                setActive(p.id);
              }}
              onDragStart={(e) => {
                const next = on ? sel : select(ids, sel, p.id, "one");
                setSel(next);
                setActive(p.id);
                const chosen = sendable(next);
                e.dataTransfer.effectAllowed = "copy";
                e.dataTransfer.setData(PEOPLE_MIME, JSON.stringify(chosen.map((x) => x.id)));
                if (ghost.current) {
                  ghost.current.textContent = chosen.length === 1 ? chosen[0].name : `${chosen.length} people`;
                  e.dataTransfer.setDragImage(ghost.current, -12, -12);
                }
              }}
              className={cx(
                "enter",
                grid,
                compact ? "min-h-8 cursor-default select-none rounded-xs text-base" : "min-h-11 cursor-default py-1.5 select-none rounded-xs border-b border-line text-base",
                "group-focus-visible/list:data-active:outline group-focus-visible/list:data-active:outline-1 group-focus-visible/list:data-active:-outline-offset-1 group-focus-visible/list:data-active:outline-ink",
                on ? "font-semibold text-ink" : "text-ink-2 hover:text-ink",
              )}
            >
              <span className={cx("truncate", compact && "flex-1", (on || p.active !== false) && "text-ink")}>
                {p.name}
                {p.id === meId ? <span className="ml-2 text-sm font-normal text-ink-3">You</span> : null}
                {p.active === false ? <span className="ml-2 text-sm font-normal text-ink-3">Inactive</span> : null}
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
                  aria-label={`Add ${p.name}`}
                  disabled={p.active === false}
                  onClick={(e) => {
                    e.stopPropagation();
                    add(addTo.id, addTo.name, [p.id]);
                  }}
                >
                  Add
                </Button>
              ) : null}
            </div>
          );
        })}
      </div>
      <div ref={ghost} aria-hidden className="fixed top-0 -left-[9999px] rounded-xs border border-ink bg-canvas px-2 py-1 text-sm font-semibold text-ink" />
    </div>
  );
}
