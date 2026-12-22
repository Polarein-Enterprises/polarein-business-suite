"use client";

import { useTranslations } from "next-intl";
import { formatTime } from "@/lib/format";
import { gb, useCalendarLocale } from "./formats";
import { useEffect, useRef } from "react";
import { Avatar } from "@/components/ui/Avatar";
import { IconLock } from "@/components/ui/icons";
import { CalendarItem, itemClass, type CalendarItemData } from "./CalendarItem";
import "./calendar.css";
import "./team.css";

/*
 * The Team calendar's custom day grid (owner's decision (b): FullCalendar's per-person columns are a premium plugin).
 * One column per person, an all-day band for due rows, timed items placed by minute. Items are drawn by the shared
 * CalendarItem with the classes from calendar.css; Busy blocks are hatched with a lock and do nothing when clicked.
 */
export type PersonColumn = { personId: string; name: string; items: CalendarItemData[]; note?: string };

const MIN_PER_DAY = 1440;
const hourLabel = (h: number) => (h === 0 ? "" : `${h % 12 || 12} ${h < 12 ? "AM" : "PM"}`);

type Placed = { item: CalendarItemData; top: number; height: number; lane: number; lanes: number };

/** Minutes from the start of the day, clamped to the day. Items that end before they start get 30 minutes. */
function place(items: CalendarItemData[], from: number): Placed[] {
  const timed = items
    .filter((i) => !i.allDay)
    .map((item) => {
      const s = Math.max(0, (Date.parse(item.start) - from) / 60000);
      const e = Math.min(MIN_PER_DAY, item.end ? (Date.parse(item.end) - from) / 60000 : s + 30);
      return { item, s, e: Math.max(e, s + 20) };
    })
    .filter((x) => x.s < MIN_PER_DAY && x.e > 0 && !Number.isNaN(x.s))
    .sort((a, b) => a.s - b.s || b.e - a.e);
  // Greedy lanes; a cluster of overlapping items shares its lane count so widths match.
  const out: Placed[] = [];
  let cluster: Placed[] = [];
  let ends: number[] = [];
  let clusterEnd = -1;
  const close = () => cluster.forEach((p) => (p.lanes = ends.length));
  for (const t of timed) {
    if (t.s >= clusterEnd) (close(), (cluster = []), (ends = []));
    let lane = ends.findIndex((end) => end <= t.s);
    if (lane < 0) lane = ends.length;
    ends[lane] = t.e;
    clusterEnd = Math.max(clusterEnd, t.e);
    const p: Placed = { item: t.item, top: t.s, height: t.e - t.s, lane, lanes: 1 };
    cluster.push(p);
    out.push(p);
  }
  close();
  return out;
}

export function PeopleColumns({ columns, rangeFrom, timeZone, activeId, nowMs }: { columns: PersonColumn[]; rangeFrom: string; timeZone: string; activeId: string; nowMs: number }) {
  const from = Date.parse(rangeFrom);
  const t = useTranslations("calendar.team");
  const tCommon = useTranslations("calendar.common");
  const loc = useCalendarLocale();
  const hm = (ms: number) => formatTime(ms, loc, gb(timeZone), { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Open at 8 AM like the Calendar page (scrollTime 08:00).
    if (scroller.current) scroller.current.scrollTop = 7.5 * 64;
  }, [rangeFrom]);
  const nowMin = (nowMs - from) / 60000;
  const showNow = nowMin >= 0 && nowMin < MIN_PER_DAY;
  return (
    <div ref={scroller} className="pbs-cal team-grid" style={{ ["--cols" as string]: columns.length }}>
      <div className="team-inner">
        <div className="team-head team-gutter" style={{ gridColumn: 1 }} />
        {columns.map((c) => (
          <div key={c.personId} className="team-head" style={{ gridColumn: "auto" }}>
            <div className={`team-person${c.personId === activeId ? " is-active" : ""}`}>
              <Avatar name={c.name} seed={c.personId} size="md" />
              <span>{c.name}</span>
            </div>
            {c.note ? <div className={`team-note${c.personId === activeId ? " is-active" : ""}`}>{c.note}</div> : null}
          </div>
        ))}
        <div className="team-allday-label team-gutter">{t("allDay")}</div>
        {columns.map((c) => (
          <div key={c.personId} className={`team-allday${c.personId === activeId ? " is-active" : ""}`}>
            {c.items.filter((i) => i.allDay).map((i) => (
              <div key={i.id} className={`${itemClass(i)} pbs-cal-block pbs-cal-row`}>
                <div className="pbs-cal-inner">
                  <CalendarItem item={i} timeText="" timeClass="pbs-cal-time" titleClass="pbs-cal-title" />
                </div>
              </div>
            ))}
          </div>
        ))}
        <div className="team-gutter">
          {Array.from({ length: 24 }, (_, h) => (
            <div key={h} className="team-hour">
              <span>{hourLabel(h)}</span>
            </div>
          ))}
        </div>
        {columns.map((c) => (
          <div key={c.personId} className={`team-col${c.personId === activeId ? " is-active" : ""}`} data-person={c.personId}>
            {place(c.items, from).map(({ item, top, height, lane, lanes }) => {
              const busy = item.kind === "busy";
              const time = `${hm(Date.parse(item.start))}${item.end ? `–${hm(Date.parse(item.end))}` : ""}`;
              return (
                <div
                  key={item.id}
                  className={`${itemClass(item)} pbs-cal-block pbs-cal-col team-ev${height < 40 ? " is-short" : ""}`}
                  style={{ top: `${(top / 60) * 64}px`, height: `${(height / 60) * 64 - 2}px`, insetInlineStart: `${(lane / lanes) * 100}%`, width: `calc(${100 / lanes}% - 4px)` }}
                  data-kind={item.kind}
                  title={`${item.title || tCommon("noTitle")} ${time}`}
                >
                  <div className="pbs-cal-inner">
                    {busy ? (
                      <div className="pbs-cal-head">
                        <IconLock size={12} className="team-lock" />
                        <div className="pbs-cal-title">{t("busy")}</div>
                      </div>
                    ) : (
                      <CalendarItem item={item} timeText="" timeClass="pbs-cal-time" titleClass="pbs-cal-title" />
                    )}
                    <div className="pbs-cal-time">{time}</div>
                  </div>
                </div>
              );
            })}
            {showNow ? <div className="team-now" style={{ top: `${(nowMin / 60) * 64}px` }} /> : null}
          </div>
        ))}
      </div>
    </div>
  );
}
