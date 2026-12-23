"use client";

/*
 * 7.3 Attendees (spec List "Attendees" chip, Start dialog): members of the firm picked the Mac way (PeopleSelect: click,
 * Cmd/Ctrl-click, Shift-click, Cmd/Ctrl+A, arrows, Space, Enter), plus "Add someone outside the firm" with a name and an
 * optional email (stored for reference, nothing is sent). The value is what startMeeting and setMeetingAttendees take.
 */
import { useState } from "react";
import { useTranslations } from "next-intl";
import { Avatar } from "@/components/settings/org/TeamChip";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Popover } from "@/components/ui/Popover";
import { IconClose, IconUserPlus } from "@/components/ui/icons";
import { PeopleSelect } from "./PeopleSelect";

export type Person = { id: string; name: string };
export type Attendee = { userId: string } | { name: string; email?: string | null };

export function AttendeePicker({ people, value, onChange }: { people: Person[]; value: Attendee[]; onChange: (next: Attendee[]) => void }) {
  const t = useTranslations("meetings.attendeePicker");
  const [open, setOpen] = useState(false);
  const [outside, setOutside] = useState({ name: "", email: "" });
  const byId = new Map(people.map((p) => [p.id, p]));
  const picked = new Set(value.flatMap((a) => ("userId" in a ? [a.userId] : [])));
  const emailOk = !outside.email.trim() || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(outside.email.trim());
  const addOutside = () => {
    if (!outside.name.trim() || !emailOk) return;
    onChange([...value, { name: outside.name.trim(), email: outside.email.trim() || null }]);
    setOutside({ name: "", email: "" });
  };

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {value.map((a, i) => {
        const name = "userId" in a ? (byId.get(a.userId)?.name ?? t("former")) : a.name;
        return (
          <span key={"userId" in a ? a.userId : `x${i}`} className="inline-flex h-7 max-w-56 items-center gap-1.5 rounded-full border border-line bg-surface-raised pr-1 pl-0.5 text-sm text-ink">
            <Avatar name={name} />
            <span className="truncate">{name}</span>
            {"userId" in a ? null : <span className="shrink-0 text-xs text-ink-3">{t("guest")}</span>}
            <button
              type="button"
              aria-label={t("remove", { name })}
              onClick={() => onChange(value.filter((_, j) => j !== i))}
              className="grid size-5 shrink-0 place-items-center rounded-full text-ink-3 hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-(--accent-mark) pointer-coarse:size-7"
            >
              <IconClose size={12} />
            </button>
          </span>
        );
      })}
      <Popover
        open={open}
        onOpenChange={setOpen}
        // Never taller than the room the popover has: the whole panel scrolls, so "outside the firm" stays reachable.
        className="max-h-(--radix-popover-content-available-height) w-80 max-w-[calc(100vw-24px)] overflow-y-auto overscroll-contain p-1"
        // The search field, not "Add everyone": typing a name and pressing Enter must never invite the whole firm.
        onOpenAutoFocus={(e) => {
          const search = (e.currentTarget as HTMLElement).querySelector("input");
          if (search) (e.preventDefault(), search.focus());
        }}
        trigger={
          <Button size="sm" variant="ghost" icon={<IconUserPlus size={14} />}>
            {value.length ? t("add") : t("addAttendees")}
          </Button>
        }
      >
        <div className="p-1">
          {people.some((p) => !picked.has(p.id)) ? (
            <Button size="sm" variant="ghost" className="mb-1 w-full justify-start" onClick={() => (onChange([...value, ...people.filter((p) => !picked.has(p.id)).map((p) => ({ userId: p.id }))]), setOpen(false))}>
              {t("everyone")}
            </Button>
          ) : null}
          <PeopleSelect people={people} exclude={picked} confirmLabel={(n) => (n ? t("addCount", { count: n, who: t("person", { count: n }) }) : t("add"))} onConfirm={(ids) => (onChange([...value, ...ids.map((userId) => ({ userId }))]), setOpen(false))} />
        </div>
        <form
          // Portaled, but React events still bubble to a form around the picker: keep this submit here.
          onSubmit={(e) => (e.preventDefault(), e.stopPropagation(), addOutside())}
          className="mt-1 flex flex-col gap-1.5 border-t border-line p-1.5 pt-2"
          aria-label={t("outside")}
        >
          <span className="text-xs font-medium text-ink-3">{t("outside")}</span>
          <Input aria-label={t("name")} placeholder={t("name")} maxLength={80} value={outside.name} onChange={(e) => setOutside({ ...outside, name: e.target.value })} />
          <Input
            aria-label={t("emailOptional")}
            type="email"
            placeholder={t("emailOptional")}
            maxLength={200}
            value={outside.email}
            aria-invalid={emailOk ? undefined : true}
            onChange={(e) => setOutside({ ...outside, email: e.target.value })}
          />
          <Button type="submit" size="sm" disabled={!outside.name.trim() || !emailOk} className="self-end">
            {t("add")}
          </Button>
        </form>
      </Popover>
    </div>
  );
}
