"use client";

/*
 * 7.3 One meeting row, shared by the home, the teamspace Meetings section and the page's meeting list: time, title,
 * where it lives (context chip), the video link and a Join button when it is on or about to start, attendees, and one
 * status chip. The title area is the link to the meeting; Join is its own link, so the two never nest.
 */
import Link from "next/link";
import { useTranslations } from "next-intl";
import type { CSSProperties } from "react";
import { AvatarStack } from "@/components/ui/AvatarStack";
import { Button } from "@/components/ui/Button";
import { cx } from "@/components/ui/cx";
import {
  IconCalendar,
  IconLock,
  IconPage,
  IconUser,
  IconUsers,
  IconVideo,
} from "@/components/ui/icons";
import { ServiceLogo, SERVICE_FOR } from "@/components/ui/ServiceLogo";
import type { PlatformId } from "@/lib/integrations";
import { formatTime } from "@/lib/format";
import type { MeetingListItem } from "@/server/meetings/service";
import { useWords, type Tr } from "../words";
import { canJoin, meetingTitle, shortDate, startsIn, statusChip, timeText, type Tone } from "./sections";

const TONE: Record<Tone, string> = {
  live: "bg-danger-soft text-danger-ink",
  info: "bg-info-soft text-info-ink",
  success: "bg-success-soft text-success-ink",
  warning: "bg-warning-soft text-warning-ink",
  danger: "bg-danger-soft text-danger-ink",
  neutral: "bg-hover text-ink-2",
};

export function StatusChip({ m, now, className }: { m: MeetingListItem; now: Date; className?: string }) {
  const c = statusChip(m, now, useWords());
  return (
    <span
      title={m.status === "failed" ? (m.failureReason ?? undefined) : undefined}
      className={cx(
        "inline-flex h-5 shrink-0 items-center justify-center gap-1.5 rounded-full px-2 text-xs font-medium",
        TONE[c.tone],
        className,
      )}
    >
      {c.tone === "live" ? (
        <span
          aria-hidden
          className="size-1.5 animate-pulse rounded-full bg-danger"
        />
      ) : null}
      {c.label}
    </span>
  );
}

/** Where the meeting lives: teamspace, page or row, client, calendar event, or personal. */
export function ContextChip({
  type,
  name,
  className,
}: {
  type: string;
  name?: string | null;
  className?: string;
}) {
  const t = useTranslations("meetings.row");
  const [Icon, fallback] = (
    {
      teamspace: [IconUsers, "teamspace"],
      page: [IconPage, "page"],
      client: [IconUser, "client"],
      calendar_event: [IconCalendar, "calendar_event"],
    } as const
  )[type as "teamspace"] ?? [IconLock, "personal"];
  return (
    <span
      className={cx(
        "inline-flex h-5 max-w-44 min-w-0 shrink items-center gap-1 rounded-xs bg-surface-sunken px-1.5 text-xs font-medium text-ink-2",
        className,
      )}
    >
      <Icon size={12} className="shrink-0 text-ink-3" />
      <span className="truncate">
        {type === "personal" ? t("context.personal") : (name ?? t(`context.${fallback}`))}
      </span>
    </span>
  );
}

const BAR = ["blue", "purple", "green", "teal", "orange", "pink", "amber"] as const;
/** A calendar-like colour per place (teamspace, page, client); personal meetings use the accent. Decoration only: the place is also written out. */
function barColour(m: MeetingListItem) {
  if (m.contextType === "personal" || !m.contextId) return "var(--accent)";
  const h = [...m.contextId].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 0);
  return `var(--tag-${BAR[h % BAR.length]})`;
}

const clockMs = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/** "3 yes · 1 maybe": the replies, only the non-zero ones. */
export function rsvpText(r: MeetingListItem["rsvp"], t: Tr) {
  return [r.yes ? t("yes", { count: r.yes }) : null, r.maybe ? t("maybe", { count: r.maybe }) : null, r.no ? t("no", { count: r.no }) : null, r.awaiting ? t("awaiting", { count: r.awaiting }) : null].filter(Boolean).join(" · ");
}

/** One meeting card: colour bar, time and length, title, logo, place, one status chip, guests with replies, Join. */
export function MeetingRow({
  m,
  i = 0,
  timeZone,
  now,
  withDate = false,
  showContext = false,
}: {
  m: MeetingListItem;
  i?: number;
  timeZone: string;
  now: Date;
  withDate?: boolean;
  /** Name the place (teamspace, page, client); off inside a place's own list. */
  showContext?: boolean;
}) {
  const t = useTranslations("meetings.row");
  const words = useWords();
  const at = new Date(m.heldAt);
  const title = meetingTitle(m.title, at, timeZone, words);
  const join = canJoin(m, now);
  const cancelled = m.status === "cancelled";
  const live = m.status === "recording" || m.status === "paused";
  const planned = m.status === "scheduled" || cancelled;
  const date = shortDate(at, timeZone, words.loc);
  const time = formatTime(at, words.loc, { locale: "en-GB", timeZone }, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const platform = m.platform !== "none" ? SERVICE_FOR[m.platform as PlatformId] : null;
  const [range, length] = timeText(m, timeZone, words).split(" · ");
  const soon = startsIn(m, now, words);
  const replies = planned ? rsvpText(m.rsvp, t) : m.rsvp.yes ? t("yes", { count: m.rsvp.yes }) : "";
  const tasks = !planned && !live && m.actionItemsTotal > 0 ? t("tasksSent", { sent: m.actionItemsSent, total: m.actionItemsTotal }) : null;
  const joinButton = join ? (
    <Button asChild size="md" variant={m.status === "scheduled" && !soon ? "secondary" : "primary"} className="shrink-0 pointer-coarse:h-11">
      <a href={m.joinUrl!} target="_blank" rel="noopener noreferrer" aria-label={t("joinNamed", { title })}>
        {platform ? <ServiceLogo id={platform} size={16} decorative /> : <IconVideo size={14} />}
        {t("join")}
      </a>
    </Button>
  ) : null;

  if (live)
    return (
      <li style={{ "--i": Math.min(i, 12) } as CSSProperties} className="enter">
        <div className="flex items-center gap-3 rounded-md bg-danger-soft px-4 py-3 has-focus-visible:outline-2 has-focus-visible:outline-(--accent-mark)">
          <Link href={`/meetings/${m.id}`} data-row className="flex min-w-0 flex-1 items-center gap-4 rounded-sm outline-none max-sm:flex-col max-sm:items-start max-sm:gap-0.5">
            <StatusChip m={m} now={now} className="shrink-0 bg-transparent px-0 text-sm" />
            <span className="flex min-w-0 flex-col">
              <span className="truncate text-md font-medium text-ink">{title}</span>
              <span className="num truncate text-sm text-ink-2">
                {t("started", { time })}
                {m.recordedMs > 0 ? t("recorded", { time: clockMs(m.recordedMs) }) : ""}
                {m.attendeeCount ? t("guests", { count: m.attendeeCount }) : ""}
              </span>
            </span>
          </Link>
          <Button asChild variant="primary" className="shrink-0 pointer-coarse:h-11">
            <Link href={`/meetings/${m.id}`} aria-label={t("openNamed", { title })}>{t("open")}</Link>
          </Button>
        </div>
      </li>
    );

  return (
    <li style={{ "--i": Math.min(i, 12) } as CSSProperties} className="enter flex flex-col gap-1">
      <div className="group relative flex items-center gap-3 overflow-hidden rounded-md bg-surface py-2.5 pr-3 pl-4 transition-colors hover:bg-hover has-focus-visible:bg-hover max-sm:py-3">
        <span aria-hidden className="absolute inset-y-2 left-0 w-1 rounded-r-full" style={{ background: barColour(m) }} />
        <Link
          href={`/meetings/${m.id}`}
          data-row
          className="flex min-w-0 flex-1 items-center gap-4 rounded-sm py-0.5 outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--accent-mark)"
        >
          <span className="num flex w-[88px] shrink-0 flex-col max-sm:hidden">
            <span className={cx("text-md font-medium text-ink", cancelled && "line-through")}>{withDate ? date : range.split(" – ")[0]}</span>
            <span className="truncate text-sm text-ink-3">{withDate ? time : (length ?? "")}</span>
          </span>
          <span className="flex min-w-0 flex-1 flex-col gap-1">
            <span className={cx("truncate text-md font-medium text-ink", cancelled && "text-ink-3 line-through")}>{title}</span>
            <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm text-ink-3">
              <span className="num shrink-0 sm:hidden">
                {withDate ? `${date}, ` : ""}
                {timeText(m, timeZone, words)}
              </span>
              {platform ? (
                <span className="inline-flex shrink-0 items-center">
                  <ServiceLogo id={platform} size={16} />
                </span>
              ) : null}
              {showContext ? <ContextChip type={m.contextType} name={m.contextName} className="bg-transparent px-0 text-sm text-ink-2" /> : null}
              {soon ? <span className="inline-flex h-5 shrink-0 items-center rounded-full bg-info-soft px-2 text-xs font-medium text-info-ink">{soon}</span> : null}
              <StatusChip m={m} now={now} />
              {tasks ? <span className="inline-flex h-5 shrink-0 items-center rounded-full bg-success-soft px-2 text-xs font-medium text-success-ink">{tasks}</span> : null}
            </span>
          </span>
        </Link>
        <span className="flex shrink-0 flex-col items-end gap-0.5 max-md:hidden">
          <AvatarStack people={m.attendees} total={m.attendeeCount} ring="ring-surface" />
          {replies ? <span className="num text-sm text-ink-3">{replies}</span> : null}
        </span>
        {joinButton}
      </div>
      {!planned && m.overview ? <p className="line-clamp-1 pl-4 text-base text-ink-2 sm:pl-[120px]">{m.overview}</p> : null}
    </li>
  );
}
