"use client";

import { useTranslations } from "next-intl";
import { formatDate } from "@/lib/format";
import { gb, useCalendarLocale } from "./formats";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PeopleSelect, type PickPerson, type PickTeamspace } from "@/components/meetings/start/PeopleSelect";
import { Avatar } from "@/components/ui/Avatar";
import { Button, IconButton } from "@/components/ui/Button";
import { IconChevronLeft, IconChevronRight, IconClose, IconPlus } from "@/components/ui/icons";
import { Popover } from "@/components/ui/Popover";
import { Segmented } from "@/components/ui/Segmented";
import { Skeleton } from "@/components/ui/Skeleton";
import { MAX_TEAM_PEOPLE } from "@/lib/calendar/config";
import { getTeamDay } from "@/server/calendar-team-actions";
import { PeopleColumns, type PersonColumn } from "./PeopleColumns";

/*
 * Team calendar (PBS-7.4.14): Day view only, the viewer is column 1, up to 10 people in all. Who is shown and which day live in
 * the address (?people=…&date=…) so a link reopens the same view; nothing is saved for anyone. Phone: one person at a time.
 */
const shift = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

export function TeamCalendar({ timeZone, today, initialDate, initialIds, me, people, teamspaces }: { timeZone: string; today: string; initialDate: string; initialIds: string[]; me: { id: string; name: string }; people: PickPerson[]; teamspaces: PickTeamspace[] }) {
  const t = useTranslations("calendar.team");
  const loc = useCalendarLocale();
  const [date, setDate] = useState(initialDate);
  const [ids, setIds] = useState(initialIds);
  const [data, setData] = useState<{ rangeFrom: string; columns: PersonColumn[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(me.id);
  const [nonce, setNonce] = useState(0);
  const fresh = useRef(false);
  const seq = useRef(0);
  const byId = useMemo(() => new Map(people.map((p) => [p.id, p])), [people]);
  const shown = [me, ...ids.map((id) => byId.get(id)).filter((p): p is PickPerson => Boolean(p))];

  useEffect(() => {
    const n = ++seq.current;
    const q = new URLSearchParams();
    if (ids.length) q.set("people", ids.join(","));
    if (date !== today) q.set("date", date);
    window.history.replaceState(null, "", q.size ? `?${q}` : window.location.pathname);
    void getTeamDay({ date, personIds: ids, fresh: fresh.current }).then((r) => {
      if (n !== seq.current) return;
      fresh.current = false;
      if (r.ok) (setError(null), setData({ rangeFrom: r.data.range.from, columns: r.data.columns }));
      else setError(r.error);
    });
  }, [date, ids, nonce, today]);

  // Live updates in place of a Refresh button: every 30 s while visible, and fresh from Google when the tab is looked at again.
  useEffect(() => {
    const tick = (again: boolean) => document.visibilityState === "visible" && ((fresh.current = again), setNonce((n) => n + 1));
    const timer = setInterval(() => tick(false), 30_000);
    const look = () => tick(true);
    window.addEventListener("focus", look);
    document.addEventListener("visibilitychange", look);
    return () => (clearInterval(timer), window.removeEventListener("focus", look), document.removeEventListener("visibilitychange", look));
  }, []);

  const add = useCallback(
    (picked: string[]) => {
      const room = MAX_TEAM_PEOPLE - 1 - ids.length;
      const fresh = picked.filter((id) => id !== me.id && !ids.includes(id));
      setIds((cur) => [...cur, ...fresh.slice(0, Math.max(room, 0))]);
      setMessage(fresh.length > room ? t("limit", { max: MAX_TEAM_PEOPLE }) : null);
      if (fresh.length <= room) setOpen(false);
    },
    [ids, me.id, t],
  );
  const remove = (id: string) => (setIds((cur) => cur.filter((x) => x !== id)), setMessage(null), setActive((a) => (a === id ? me.id : a)));
  const title = formatDate(new Date(`${date}T00:00:00Z`), loc, gb(), { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  const activeId = shown.some((p) => p.id === active) ? active : me.id;

  return (
    <div data-page-width="full" className="flex h-[calc(100dvh-7.5rem)] min-h-[520px] flex-col gap-3">
      <header className="flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={() => setDate(today)}>{t("today")}</Button>
        <IconButton label={t("previousDay")} icon={<IconChevronLeft size={16} />} onClick={() => setDate((d) => shift(d, -1))} />
        <IconButton label={t("nextDay")} icon={<IconChevronRight size={16} />} onClick={() => setDate((d) => shift(d, 1))} />
        <h1 className="text-lg font-semibold">{title}</h1>
        <span className="flex-1" />
        <Segmented
          label={t("calendar")}
          value="team"
          onChange={(v) => v === "mine" && (window.location.href = "/calendar")}
          options={[{ value: "mine", label: t("mine") }, { value: "team", label: t("team") }]}
        />
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-3 min-[1100px]:flex-row min-[1100px]:gap-4">
        <aside className="flex shrink-0 flex-col gap-2 min-[1100px]:w-[248px]">
          <h2 className="text-sm font-medium text-ink-3">{t("people", { count: shown.length, max: MAX_TEAM_PEOPLE })}</h2>
          <ul className="flex flex-wrap gap-1 min-[1100px]:flex-col">
            {shown.map((p) => (
              <li key={p.id} className="flex items-center gap-2 rounded-full bg-surface-sunken py-0.5 pr-1 pl-1 text-sm min-[1100px]:rounded-sm min-[1100px]:bg-transparent min-[1100px]:py-1">
                <Avatar name={p.name} seed={p.id} />
                <span className="min-w-0 flex-1 truncate">{p.name}</span>
                {p.id === me.id ? null : <IconButton label={t("remove", { name: p.name })} icon={<IconClose size={12} />} onClick={() => remove(p.id)} />}
              </li>
            ))}
          </ul>
          <Popover open={open} onOpenChange={setOpen} className="w-96" trigger={<Button size="sm" className="justify-start"><IconPlus size={14} /> {t("addPeople")}</Button>}>
            <PeopleSelect people={people.filter((p) => p.id !== me.id)} teamspaces={teamspaces} exclude={new Set(ids)} confirmLabel={(n) => (n > 1 ? t("addCount", { count: n }) : t("add"))} onConfirm={add} />
          </Popover>
          {message ? <p role="status" className="text-sm text-danger">{message}</p> : null}
          <div className="team-switch" role="radiogroup" aria-label={t("person")}>
            {shown.map((p) => (
              <button key={p.id} type="button" role="radio" aria-checked={p.id === activeId} onClick={() => setActive(p.id)} className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-2 text-sm ${p.id === activeId ? "border-(--accent-mark) bg-active" : "border-line"}`}>
                <Avatar name={p.name} seed={p.id} size="xs" />
                <span className="max-w-28 truncate">{p.name}</span>
              </button>
            ))}
          </div>
        </aside>
        <div className="min-h-0 min-w-0 flex-1">
          {error ? (
            <p role="alert" className="team-empty">{error}</p>
          ) : data ? (
            <PeopleColumns columns={data.columns} rangeFrom={data.rangeFrom} timeZone={timeZone} activeId={activeId} nowMs={Date.now()} />
          ) : (
            <Skeleton className="h-full w-full rounded-md" />
          )}
        </div>
      </div>
    </div>
  );
}
