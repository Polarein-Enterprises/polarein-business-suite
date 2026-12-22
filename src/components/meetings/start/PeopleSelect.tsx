"use client";

/*
 * 7.3 phase C: choose several people the way the Mac does. Click selects one, Cmd/Ctrl-click toggles, Shift-click
 * selects a range, Cmd/Ctrl+A selects everything shown, Shift+arrows extend, plain arrows move and select, Space
 * toggles, Enter confirms, Esc leaves. The checkbox on each row toggles that person alone. Searching keeps the
 * selection. A teamspace's members can be added in one go. Clients (guests) carry a "Client" badge. The selection
 * logic is select.ts (pure and tested); this is only the list around it.
 *
 * `onLinkDrop` makes every row a drop target for the join-link chip (drag type application/x-pbs-join-link).
 */
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Avatar } from "@/components/settings/org/TeamChip";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { cx } from "@/components/ui/cx";
import { IconClose } from "@/components/ui/icons";
import { rankPeople } from "@/lib/people-search";
import { pick, selectAll, step, type Selection } from "./select";

export type PickPerson = { id: string; name: string; email?: string; guest?: boolean };
export type PickTeamspace = { id: string; name: string; memberIds: string[] };
export const LINK_DRAG = "application/x-pbs-join-link";

export function PeopleSelect({
  people,
  teamspaces = [],
  exclude,
  confirmLabel,
  busy,
  onConfirm,
  onLinkDrop,
  hint,
}: {
  people: PickPerson[];
  teamspaces?: PickTeamspace[];
  /** People already in: not offered again. */
  exclude?: ReadonlySet<string>;
  /** "Add" -> "Add 3 people". */
  confirmLabel: (n: number) => string;
  busy?: boolean;
  onConfirm: (ids: string[]) => void;
  onLinkDrop?: (personId: string, meetingId: string) => void;
  hint?: string;
}) {
  const t = useTranslations("meetings.people");
  const [q, setQ] = useState("");
  const [sel, setSel] = useState<Selection>({ ids: new Set(), anchor: null });
  const [focus, setFocus] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const uid = useId();
  const pool = useMemo(() => people.filter((p) => !exclude?.has(p.id)), [people, exclude]);
  const shown = useMemo(() => {
    return rankPeople(pool, q, (p) => [p.name, p.email ?? ""]);
  }, [pool, q]);
  const order = useMemo(() => shown.map((p) => p.id), [shown]);
  const byId = useMemo(() => new Map(pool.map((p) => [p.id, p])), [pool]);
  const n = sel.ids.size;

  // People who leave the pool (just added or shared) leave the selection too.
  useEffect(() => {
    setSel((c) => ([...c.ids].some((id) => !byId.has(id)) ? { ...c, ids: new Set([...c.ids].filter((id) => byId.has(id))) } : c));
  }, [byId, pool]);
  useEffect(() => {
    if (focus) document.getElementById(`${uid}-${focus}`)?.scrollIntoView({ block: "nearest" });
  }, [focus, uid]);

  const click = (e: { metaKey: boolean; ctrlKey: boolean; shiftKey: boolean }, id: string, forceToggle = false) => {
    setFocus(id);
    setSel((c) => pick(order, c, id, { toggle: forceToggle || e.metaKey || e.ctrlKey, range: e.shiftKey }));
  };
  const all = () => setSel((c) => selectAll(order, c));
  const confirm = () => n && !busy && onConfirm([...sel.ids]);
  const addTeamspace = (s: PickTeamspace) => {
    const ids = s.memberIds.filter((id) => byId.has(id));
    setSel((c) => ({ ids: new Set([...c.ids, ...ids]), anchor: c.anchor ?? ids[0] ?? null }));
  };

  const onKey = (e: React.KeyboardEvent) => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === "a") {
      e.preventDefault();
      all();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const to = step(order, focus, e.key === "ArrowDown" ? 1 : -1);
      if (!to) return;
      setFocus(to);
      if (mod) return; // Cmd/Ctrl+arrow moves the focus only, as in Finder's list with Space to toggle
      setSel((c) => (e.shiftKey ? pick(order, c.anchor ? c : { ...c, anchor: focus ?? to }, to, { range: true }) : pick(order, c, to)));
    } else if (e.key === " " && focus) {
      e.preventDefault();
      setSel((c) => pick(order, c, focus, { toggle: true }));
    } else if (e.key === "Enter") {
      e.preventDefault();
      confirm();
    } else if (e.key === "Escape") setSel({ ids: new Set(), anchor: null });
    else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      const to = e.key === "Home" ? order[0] : order.at(-1);
      if (!to) return;
      setFocus(to);
      setSel((c) => (e.shiftKey ? pick(order, c.anchor ? c : { ...c, anchor: focus ?? to }, to, { range: true }) : pick(order, c, to)));
    }
  };

  const chips = [...sel.ids].map((id) => byId.get(id)).filter((p): p is PickPerson => Boolean(p));
  return (
    <div className="flex flex-col gap-2">
      <Input
        type="search"
        aria-label={t("search")}
        placeholder={t("search")}
        value={q}
        autoFocus
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a" && !q) (e.preventDefault(), all()); // an empty field has no text to select
          else if (e.key === "ArrowDown") (e.preventDefault(), list.current?.focus(), setFocus((f) => f ?? order[0] ?? null));
          else if (e.key === "Enter") (e.preventDefault(), confirm());
        }}
      />
      {teamspaces.length ? (
        <div className="flex flex-wrap items-center gap-1" aria-label={t("wholeTeamspace")}>
          <span className="text-xs text-ink-3">{t("teamspace")}</span>
          {teamspaces.map((s) => (
            <button key={s.id} type="button" onClick={() => addTeamspace(s)} className="h-6 rounded-full border border-line px-2 text-xs text-ink-2 hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-(--accent-mark)" title={t("addAll", { count: s.memberIds.length })}>
              {s.name} <span className="text-ink-3">{s.memberIds.length}</span>
            </button>
          ))}
        </div>
      ) : null}
      <div className="flex items-center gap-1 text-xs text-ink-3">
        <span role="status" aria-live="polite" className="num mr-auto">{t("selected", { count: n })}</span>
        <Button size="sm" variant="ghost" onClick={all} disabled={!order.length}>{t("selectAll")}</Button>
        <Button size="sm" variant="ghost" onClick={() => setSel({ ids: new Set(), anchor: null })} disabled={!n}>{t("clear")}</Button>
      </div>
      {chips.length ? (
        <ul aria-label={t("selectedList")} className="flex max-h-16 flex-wrap gap-1 overflow-y-auto">
          {chips.map((p) => (
            <li key={p.id} className="inline-flex h-6 max-w-44 items-center gap-1 rounded-full border border-line bg-surface-raised pr-0.5 pl-2 text-xs text-ink">
              <span className="truncate">{p.name}</span>
              <button type="button" aria-label={t("deselect", { name: p.name })} onClick={() => setSel((c) => ({ ...c, ids: new Set([...c.ids].filter((x) => x !== p.id)) }))} className="grid size-5 place-items-center rounded-full text-ink-3 hover:bg-hover hover:text-ink">
                <IconClose size={10} />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <ul
        ref={list}
        role="listbox"
        aria-multiselectable="true"
        aria-label={t("list")}
        aria-activedescendant={focus ? `${uid}-${focus}` : undefined}
        tabIndex={0}
        onKeyDown={onKey}
        className="flex max-h-56 flex-col overflow-y-auto rounded-sm p-0.5 outline-none focus-visible:shadow-[inset_0_0_0_1px_var(--accent-mark)]"
      >
        {shown.map((p) => {
          const on = sel.ids.has(p.id);
          return (
            <li
              key={p.id}
              id={`${uid}-${p.id}`}
              role="option"
              aria-selected={on}
              onClick={(e) => click(e, p.id)}
              onDragOver={onLinkDrop ? (e) => e.dataTransfer.types.includes(LINK_DRAG) && (e.preventDefault(), setOver(p.id)) : undefined}
              onDragLeave={onLinkDrop ? () => setOver((o) => (o === p.id ? null : o)) : undefined}
              onDrop={onLinkDrop ? (e) => e.dataTransfer.types.includes(LINK_DRAG) && (e.preventDefault(), setOver(null), onLinkDrop(p.id, e.dataTransfer.getData(LINK_DRAG))) : undefined}
              className={cx(
                "flex min-h-8 cursor-default items-center gap-2.5 rounded-sm px-2 text-sm text-ink select-none pointer-coarse:min-h-11",
                on ? "bg-active" : "hover:bg-hover",
                focus === p.id && "shadow-[inset_0_0_0_1px_var(--accent-mark)]",
                over === p.id && "bg-active outline-2 outline-(--accent-mark)",
              )}
            >
              <input
                type="checkbox"
                tabIndex={-1}
                aria-label={t("select", { name: p.name })}
                checked={on}
                onChange={() => undefined}
                onClick={(e) => (e.stopPropagation(), click(e, p.id, true))}
                className="size-4 shrink-0 accent-(--color-accent)"
              />
              <Avatar name={p.name} />
              <span className="min-w-0 flex-1 truncate">{p.name}</span>
              {p.guest ? <span className="shrink-0 rounded-full bg-surface-sunken px-1.5 py-0.5 text-xs text-ink-2">{t("client")}</span> : null}
            </li>
          );
        })}
        {!shown.length ? <li className="px-2 py-1.5 text-sm text-ink-3">{pool.length ? t("noMatch") : t("allHere")}</li> : null}
      </ul>
      {hint ? <p className="text-xs text-ink-3">{hint}</p> : null}
      <Button size="sm" disabled={!n || busy} onClick={confirm} className="self-end">
        {confirmLabel(n)}
      </Button>
    </div>
  );
}
