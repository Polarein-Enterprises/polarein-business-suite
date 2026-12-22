"use client";
import { useTranslations } from "next-intl";
import { formatDate, formatTime, type UserLocale } from "@/lib/format";
import { gb, useCalendarLocale } from "./formats";
import { IconTable, IconVideo } from "@/components/ui/icons";
import { ServiceLogo } from "@/components/ui/ServiceLogo";
import { cx } from "@/components/ui/cx";
import { itemDays, joinVisible, type AgendaItem } from "@/lib/calendar/agenda";

/*
 * One list for the phone agenda, the desktop Agenda view and My day (design §3.3, §3.9, §3.11). Each row: time column,
 * colour bar, title, source line with its glyph; "Join" (primary) within 15 minutes of a Meet event or meeting. No checkbox:
 * the list shows, it does not complete (decision 16). Google text is rendered as text only.
 */
export type AgendaGroup = {
  id: string;
  heading: string;
  count?: number;
  items: AgendaItem[];
  /** What the left column shows: the time, the date the row was due (Overdue), or nothing (undated). */
  leading: "time" | "date" | "none";
  /** Shown when there are no items (Today only). */
  empty?: string;
};

const hm = (iso: string, loc: UserLocale, timeZone: string) => formatTime(new Date(iso), loc, gb(timeZone), { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
export const dayLabel = (ymd: string, opts: Intl.DateTimeFormatOptions = { weekday: "short", day: "numeric", month: "short" }, loc: UserLocale = { language: "en" }) => formatDate(new Date(`${ymd}T00:00:00Z`), loc, gb(), opts);

function Leading({ item, mode, timeZone }: { item: AgendaItem; mode: AgendaGroup["leading"]; timeZone: string }) {
  const t = useTranslations("calendar.agenda");
  const loc = useCalendarLocale();
  if (mode === "none") return null;
  if (mode === "date") return <span className="font-medium text-danger-ink">{dayLabel(itemDays(item, timeZone).last, undefined, loc)}</span>;
  if (item.allDay) return <span>{t("allDay")}</span>;
  return (
    <span className="flex flex-col tabular-nums">
      <span>{hm(item.start, loc, timeZone)}</span>
      {item.end ? <span>{hm(item.end, loc, timeZone)}</span> : null}
    </span>
  );
}

function SourceGlyph({ item }: { item: AgendaItem }) {
  if (item.kind === "table") return <IconTable size={14} aria-hidden />;
  if (item.kind === "meeting") return <IconVideo size={14} aria-hidden />;
  return <ServiceLogo id={item.meet ? "google_meet" : "google_calendar"} size={16} decorative />;
}

export function AgendaRow({ item, leading, timeZone, nowMs, onOpen }: { item: AgendaItem; leading: AgendaGroup["leading"]; timeZone: string; nowMs: number; onOpen: (item: AgendaItem) => void }) {
  const join = joinVisible(item, nowMs);
  const t = useTranslations("calendar.agenda");
  const tCommon = useTranslations("calendar.common");
  return (
    <li className="flex items-center gap-2 border-t border-line first:border-t-0">
      <button type="button" onClick={() => onOpen(item)} className={cx("flex min-h-14 min-w-0 flex-1 items-stretch gap-3 py-2 text-left hover:bg-hover max-[767px]:min-h-16", item.declined && "opacity-60")}>
        <span className="w-[72px] shrink-0 self-center pl-1 text-sm text-ink-3 max-[767px]:pl-4">
          <Leading item={item} mode={leading} timeZone={timeZone} />
        </span>
        <span aria-hidden className="w-[3px] shrink-0 rounded-full" style={{ background: `var(--tag-${item.colour})` }} />
        <span className="flex min-w-0 flex-1 flex-col justify-center">
          <span className={cx("truncate text-base text-ink", item.declined && "line-through")}>{item.title || tCommon("noTitle")}</span>
          {item.sourceLine ? (
            <span className="flex items-center gap-1.5 text-sm text-ink-3">
              <SourceGlyph item={item} />
              <span className="truncate">{item.sourceLine}</span>
            </span>
          ) : null}
        </span>
      </button>
      {join && item.joinUrl ? (
        <a
          href={item.joinUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="btn press mr-1 inline-flex h-8 shrink-0 items-center gap-2 rounded-sm bg-accent px-3 text-sm font-medium text-accent-ink hover:bg-accent-hover max-[767px]:mr-4 max-[767px]:h-11"
        >
          <ServiceLogo id={item.kind === "meeting" && !item.meet ? "link" : "google_meet"} size={16} decorative />
          {t("join")}
        </a>
      ) : null}
    </li>
  );
}

export function AgendaList({ groups, timeZone, nowMs, onOpen }: { groups: AgendaGroup[]; timeZone: string; nowMs: number; onOpen: (item: AgendaItem) => void }) {
  return (
    <div className="flex flex-col gap-6">
      {groups.map((g) => (
        <section key={g.id} id={g.id} aria-labelledby={`${g.id}-h`} className="scroll-mt-24">
          <h2 id={`${g.id}-h`} className="mb-1 text-md font-semibold text-ink max-[767px]:px-4">
            {g.heading}
            {g.count != null ? <span className="ml-2 text-sm font-normal text-ink-3">{g.count}</span> : null}
          </h2>
          {g.items.length ? (
            <ul className="border-y border-line">
              {g.items.map((item) => (
                <AgendaRow key={`${g.id}:${item.id}`} item={item} leading={g.leading} timeZone={timeZone} nowMs={nowMs} onOpen={onOpen} />
              ))}
            </ul>
          ) : g.empty ? (
            <p className="py-3 text-sm text-ink-3 max-[767px]:px-4">{g.empty}</p>
          ) : null}
        </section>
      ))}
    </div>
  );
}
