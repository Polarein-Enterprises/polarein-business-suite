"use client";
import { useTranslations } from "next-intl";
import { useCalendarLocale } from "./formats";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { ItemRef } from "@/lib/calendar/contracts";
import type { AgendaItem } from "@/lib/calendar/agenda";
import type { MyDayData } from "@/server/calendar/my-day";
import { AgendaList, dayLabel, type AgendaGroup } from "./AgendaList";
import { EventDrawer } from "./EventDrawer";
import { RowDrawer } from "./RowDrawer";

type Props = { data: Omit<MyDayData, "nowMs"> & { nowMs: number } };

/** My day (PBS-7.4.13, design §3.9): Overdue, Today, No date changed this week, in one 720 px column. It lists; it creates nothing. */
export function MyDay({ data }: Props) {
  const router = useRouter();
  const t = useTranslations("calendar.myDay");
  const loc = useCalendarLocale();
  const [open, setOpen] = useState<ItemRef | null>(null);
  const [nowMs, setNowMs] = useState(data.nowMs);
  useEffect(() => {
    setNowMs(Date.now());
    const t = setInterval(() => setNowMs(Date.now()), 30_000); // Join appears 15 minutes before a call without a reload
    return () => clearInterval(t);
  }, []);

  const onOpen = (item: AgendaItem) => {
    if (item.ref?.type === "meeting") router.push(`/meetings/${item.ref.meetingId}`);
    else if (item.ref) setOpen(item.ref);
  };
  const empty = !data.overdue.length && !data.today.length && !data.undated.length;
  const groups: AgendaGroup[] = [];
  if (data.overdue.length) groups.push({ id: "overdue", heading: t("overdue"), count: data.overdue.length, items: data.overdue, leading: "date" });
  groups.push({ id: "today", heading: t("today"), count: data.today.length || undefined, items: data.today, leading: "time", empty: t("nothing") });
  if (data.undated.length) groups.push({ id: "undated", heading: t("undated"), count: data.undated.length, items: data.undated, leading: "none" });

  return (
    <div className="mx-auto w-full max-w-[720px]">
      <h1 className="text-title font-semibold">{t("title")}</h1>
      <p className="mb-6 text-md text-ink-3">{dayLabel(data.date, { weekday: "long", day: "numeric", month: "long" }, loc)}</p>
      {data.problems.length ? (
        <p role="status" className="mb-4 text-sm text-ink-3">{data.problems.join(". ")}.</p>
      ) : null}
      <AgendaList groups={groups} timeZone={data.timeZone} nowMs={nowMs} onOpen={onOpen} />
      {empty ? (
        <p className="mt-2 flex flex-wrap gap-x-4 text-sm">
          {data.hasGoogle ? null : <a data-google-dup className="text-accent hover:underline" href="/api/connections/google?return=/my-day">{t("connect")}</a>}
          <Link className="text-accent hover:underline" href="/calendar">{t("addTable")}</Link>
        </p>
      ) : null}
      <EventDrawer item={open?.type === "event" ? open : null} timeZone={data.timeZone} onClose={() => setOpen(null)} onChanged={() => router.refresh()} />
      <RowDrawer item={open?.type === "row" ? open : null} timeZone={data.timeZone} onClose={() => setOpen(null)} onChanged={() => router.refresh()} />
    </div>
  );
}
