"use client";

/*
 * 7.3 Attendees (spec List "Attendees" chip, Start dialog): members of the firm, plus "Add someone outside the firm"
 * with a name and an optional email (stored for reference, nothing is sent). The value is what startMeeting and
 * setMeetingAttendees take.
 */
import { useState } from "react";
import { Avatar } from "@/components/settings/org/TeamChip";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Popover } from "@/components/ui/Popover";
import { cx } from "@/components/ui/cx";
import { IconCheck, IconClose, IconUserPlus } from "@/components/ui/icons";

export type Person = { id: string; name: string };
export type Attendee = { userId: string } | { name: string; email?: string | null };

const rowClass = "flex min-h-8 w-full items-center gap-2.5 rounded-sm px-2 text-left text-sm text-ink hover:bg-hover focus-visible:bg-hover focus-visible:outline-none pointer-coarse:min-h-11";

export function AttendeePicker({ people, value, onChange }: { people: Person[]; value: Attendee[]; onChange: (next: Attendee[]) => void }) {
  const [q, setQ] = useState("");
  const [outside, setOutside] = useState({ name: "", email: "" });
  const byId = new Map(people.map((p) => [p.id, p]));
  const picked = new Set(value.flatMap((a) => ("userId" in a ? [a.userId] : [])));
  const shown = people.filter((p) => p.name.toLowerCase().includes(q.trim().toLowerCase()));
  const toggle = (id: string) => onChange(picked.has(id) ? value.filter((a) => !("userId" in a && a.userId === id)) : [...value, { userId: id }]);
  const emailOk = !outside.email.trim() || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(outside.email.trim());
  const addOutside = () => {
    if (!outside.name.trim() || !emailOk) return;
    onChange([...value, { name: outside.name.trim(), email: outside.email.trim() || null }]);
    setOutside({ name: "", email: "" });
  };

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {value.map((a, i) => {
        const name = "userId" in a ? (byId.get(a.userId)?.name ?? "Former member") : a.name;
        return (
          <span key={"userId" in a ? a.userId : `x${i}`} className="inline-flex h-7 max-w-56 items-center gap-1.5 rounded-full border border-line bg-surface-raised pr-1 pl-0.5 text-sm text-ink">
            <Avatar name={name} />
            <span className="truncate">{name}</span>
            {"userId" in a ? null : <span className="shrink-0 text-xs text-ink-3">Guest</span>}
            <button
              type="button"
              aria-label={`Remove ${name}`}
              onClick={() => onChange(value.filter((_, j) => j !== i))}
              className="grid size-5 shrink-0 place-items-center rounded-full text-ink-3 hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-(--accent-mark) pointer-coarse:size-7"
            >
              <IconClose size={12} />
            </button>
          </span>
        );
      })}
      <Popover
        className="w-72 p-1"
        trigger={
          <Button size="sm" variant="ghost" icon={<IconUserPlus size={14} />}>
            {value.length ? "Add" : "Add attendees"}
          </Button>
        }
      >
        <div className="p-1">
          <Input aria-label="Search people" placeholder="Search people" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
        </div>
        <ul aria-label="People" className="flex max-h-56 flex-col overflow-y-auto p-0.5">
          {shown.map((p) => (
            <li key={p.id}>
              <button type="button" role="menuitemcheckbox" aria-checked={picked.has(p.id)} onClick={() => toggle(p.id)} className={rowClass}>
                <Avatar name={p.name} />
                <span className="min-w-0 flex-1 truncate">{p.name}</span>
                <IconCheck size={14} className={cx("shrink-0 text-accent", picked.has(p.id) ? "" : "invisible")} />
              </button>
            </li>
          ))}
          {!shown.length ? <li className="px-2 py-1.5 text-sm text-ink-3">No one by that name.</li> : null}
        </ul>
        <form
          // Portaled, but React events still bubble to a form around the picker: keep this submit here.
          onSubmit={(e) => (e.preventDefault(), e.stopPropagation(), addOutside())}
          className="mt-1 flex flex-col gap-1.5 border-t border-line p-1.5 pt-2"
          aria-label="Add someone outside the firm"
        >
          <span className="text-xs font-medium text-ink-3">Add someone outside the firm</span>
          <Input aria-label="Name" placeholder="Name" maxLength={80} value={outside.name} onChange={(e) => setOutside({ ...outside, name: e.target.value })} />
          <Input
            aria-label="Email (optional)"
            type="email"
            placeholder="Email (optional)"
            maxLength={200}
            value={outside.email}
            aria-invalid={emailOk ? undefined : true}
            onChange={(e) => setOutside({ ...outside, email: e.target.value })}
          />
          <Button type="submit" size="sm" disabled={!outside.name.trim() || !emailOk} className="self-end">
            Add
          </Button>
        </form>
      </Popover>
    </div>
  );
}
