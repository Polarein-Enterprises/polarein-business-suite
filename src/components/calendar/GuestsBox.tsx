"use client";

/*
 * 7.4 CA-4 guests: chips for each guest with a busy or free marker for the chosen time, a box to type a name or email
 * (suggestions from searchAttendees; Enter on a full email adds an outside guest) and the 7.3 people list for picking
 * several at once. Clients never appear (the server leaves them out). At most 100 (MAX_GUESTS).
 */
import { useEffect, useId, useRef, useState } from "react";
import { PeopleSelect, type PickPerson } from "@/components/meetings/start/PeopleSelect";
import { Avatar } from "@/components/settings/org/TeamChip";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Popover } from "@/components/ui/Popover";
import { Tooltip } from "@/components/ui/Tooltip";
import { cx } from "@/components/ui/cx";
import { IconClose, IconUserPlus } from "@/components/ui/icons";
import { MAX_GUESTS } from "@/lib/calendar/event-body";
import { searchAttendeesAction } from "@/server/calendar-event-actions";

export type Marker = "busy" | "free" | "unknown";
export type GuestInfo = { email: string; name?: string; outside?: boolean };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MARK: Record<Marker, { dot: string; text: string }> = { busy: { dot: "bg-danger", text: "Busy at this time" }, free: { dot: "bg-success", text: "Free at this time" }, unknown: { dot: "bg-line-strong", text: "Availability unknown" } };

export function GuestsBox({ value, onChange, markers, onError }: { value: GuestInfo[]; onChange: (g: GuestInfo[]) => void; markers: Record<string, Marker>; onError: (m: string | null) => void }) {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<GuestInfo[]>([]);
  const [open, setOpen] = useState(false);
  const [browse, setBrowse] = useState<PickPerson[] | null>(null);
  const listId = useId();
  const seq = useRef(0);
  const have = new Set(value.map((g) => g.email));

  useEffect(() => {
    if (!q.trim()) return setHits([]);
    const n = ++seq.current;
    const t = setTimeout(async () => {
      const r = await searchAttendeesAction(q);
      if (n === seq.current && r.ok) setHits(r.data.filter((h) => !have.has(h.email)));
    }, 180);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  const add = (g: GuestInfo[]) => {
    const next = [...value, ...g.filter((x) => !have.has(x.email))];
    if (next.length > MAX_GUESTS) return onError("Add up to 100 guests");
    onError(null);
    onChange(next);
    setQ("");
    setHits([]);
  };
  const commit = () => {
    const typed = q.trim().toLowerCase();
    if (hits[0]) return add([hits[0]]);
    if (EMAIL.test(typed)) return add([{ email: typed, outside: true }]);
  };
  const loadAll = async () => {
    if (browse) return;
    const r = await searchAttendeesAction("");
    if (r.ok) setBrowse(r.data.filter((h) => !h.outside).map((h) => ({ id: h.email, name: h.name, email: h.email })));
  };

  return (
    <div className="flex flex-col gap-2">
      {value.length ? (
        <ul className="flex flex-wrap gap-1.5">
          {value.map((g) => {
            const m = MARK[markers[g.email] ?? "unknown"];
            return (
              <li key={g.email} className="inline-flex h-7 max-w-64 items-center gap-1.5 rounded-full border border-line bg-surface-raised pr-1 pl-0.5 text-sm text-ink">
                <Avatar name={g.name || g.email} />
                <span className="truncate">{g.name || g.email}</span>
                {g.outside ? <span className="shrink-0 text-xs text-ink-3">outside</span> : null}
                <Tooltip content={m.text}>
                  <span role="img" aria-label={m.text} className={cx("size-2 shrink-0 rounded-full", m.dot)} />
                </Tooltip>
                <button type="button" aria-label={`Remove ${g.name || g.email}`} onClick={() => onChange(value.filter((x) => x.email !== g.email))} className="grid size-5 shrink-0 place-items-center rounded-full text-ink-3 hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-(--accent-mark) pointer-coarse:size-7">
                  <IconClose size={12} />
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
      <div className="flex items-center gap-2">
        <div className="relative min-w-0 flex-1">
          <Input
            role="combobox"
            aria-expanded={open && hits.length > 0}
            aria-controls={listId}
            aria-label="Add guests"
            placeholder="Add guests by name or email"
            value={q}
            maxLength={100}
            onChange={(e) => (setQ(e.target.value), setOpen(true))}
            onBlur={() => setTimeout(() => setOpen(false), 120)}
            onKeyDown={(e) => {
              if (e.key === "Enter") (e.preventDefault(), commit());
              if (e.key === "Escape" && open) (e.stopPropagation(), setOpen(false));
            }}
          />
          {open && hits.length ? (
            <ul id={listId} role="listbox" className="absolute top-full right-0 left-0 z-20 mt-1 max-h-56 overflow-auto rounded-md bg-overlay p-1 shadow-md">
              {hits.map((h) => (
                <li key={h.email} role="option" aria-selected={false}>
                  <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => add([h])} className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm hover:bg-hover">
                    <Avatar name={h.name || h.email} />
                    <span className="min-w-0 flex-1 truncate">{h.name || h.email}</span>
                    <span className="truncate text-xs text-ink-3">{h.outside ? "outside" : h.email}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
        <Popover
          className="w-80 p-1"
          trigger={
            <Button size="sm" variant="ghost" icon={<IconUserPlus size={14} />} aria-label="Pick from your team" onClick={loadAll} />
          }
        >
          {browse ? <PeopleSelect people={browse} exclude={have} confirmLabel={(n) => (n ? `Add ${n} ${n === 1 ? "person" : "people"}` : "Add")} onConfirm={(ids) => add(ids.map((id) => ({ email: id, name: browse.find((p) => p.id === id)?.name })))} /> : <p className="p-3 text-sm text-ink-3">Loading…</p>}
        </Popover>
      </div>
    </div>
  );
}
