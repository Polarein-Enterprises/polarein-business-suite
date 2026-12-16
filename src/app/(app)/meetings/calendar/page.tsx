import Link from "next/link";
import { Button } from "@/components/ui/Button";
import { IconPlus } from "@/components/ui/icons";
import { MeetingRow } from "@/components/meetings/list/MeetingRow";
import { dayKey } from "@/components/meetings/list/group";
import { weekOf } from "@/lib/meetings/week";
import { workspaceMeta } from "@/server/meetings/core";
import { listMeetings } from "@/server/meetings/service";
import { getCurrentUser } from "@/server/session";

export const metadata = { title: "Meetings calendar" };

/*
 * 7.3 phase F: a week of meetings, the person's own view until 7.4's Calendar exists (there is no calendar_events table
 * yet): planned, live and held meetings they can open, by day in the workspace time zone. Up to 50 a week.
 */
export default async function MeetingsCalendar({ searchParams }: { searchParams: Promise<{ week?: string }> }) {
  const sp = await searchParams;
  const user = await getCurrentUser();
  const { timeZone } = await workspaceMeta(user.workspaceId);
  const now = new Date();
  const today = dayKey(now, timeZone);
  const week = weekOf(/^\d{4}-\d{2}-\d{2}$/.test(sp.week ?? "") ? sp.week! : today);
  const { items } = await listMeetings(user, { from: week.days[0], to: week.days[6], limit: 50 });
  const byDay = new Map<string, typeof items>();
  for (const m of items.toSorted((a, b) => a.heldAt.localeCompare(b.heldAt))) {
    const k = dayKey(new Date(m.heldAt), timeZone);
    byDay.set(k, [...(byDay.get(k) ?? []), m]);
  }
  const fmt = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "short", timeZone: "UTC" });
  const link = "inline-flex h-8 items-center rounded-sm px-2.5 text-sm font-medium text-ink-2 hover:bg-hover hover:text-ink";
  return (
    <div className="flex max-w-[1120px] flex-col gap-4">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Link href="/meetings" className="-ml-1.5 rounded-xs px-1.5 py-0.5 text-sm text-ink-3 hover:bg-hover hover:text-ink">Meetings</Link>
        <h1 className="text-title font-semibold">Calendar</h1>
        <span className="flex-1" />
        {user.role === "guest" ? null : (
          <Button asChild variant="primary" icon={<IconPlus size={14} />}>
            <Link href="/meetings?new=1">New meeting</Link>
          </Button>
        )}
      </header>
      <nav aria-label="Week" className="flex flex-wrap items-center gap-1">
        <Link href={`/meetings/calendar?week=${week.prev}`} className={link} aria-label="Previous week">Previous</Link>
        <Link href="/meetings/calendar" className={link}>This week</Link>
        <Link href={`/meetings/calendar?week=${week.next}`} className={link} aria-label="Next week">Next</Link>
        <p className="ml-2 text-sm text-ink-3">{fmt.format(new Date(`${week.days[0]}T00:00:00Z`))} to {fmt.format(new Date(`${week.days[6]}T00:00:00Z`))} · {timeZone.replace("_", " ")}</p>
      </nav>
      <div className="flex flex-col">
        {week.days.map((d) => {
          const list = byDay.get(d) ?? [];
          const label = fmt.format(new Date(`${d}T00:00:00Z`));
          return (
            <section key={d} aria-label={label} className="flex flex-col border-t border-line py-2">
              <h2 className={`px-2 text-sm font-medium ${d === today ? "text-accent-text" : "text-ink-3"}`}>
                {label}
                {d === today ? " · Today" : ""}
                {list.length ? null : <span className="ml-2 font-normal text-ink-4">No meetings</span>}
              </h2>
              {list.length ? <ul className="flex flex-col">{list.map((m, i) => <MeetingRow key={m.id} m={m} i={i} timeZone={timeZone} now={now} />)}</ul> : null}
            </section>
          );
        })}
      </div>
    </div>
  );
}
