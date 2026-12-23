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
import { formatDate, formatTime } from "@/lib/format";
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
  plain = false,
}: {
  type: string;
  name?: string | null;
  className?: string;
  /** Icon and name only, no pill: its icon then starts at the text's own left edge. */
  plain?: boolean;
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
        "inline-flex h-5 max-w-44 min-w-0 shrink items-center gap-1 font-medium text-ink-2",
        plain ? "text-sm" : "rounded-xs bg-surface-sunken px-1.5 text-xs",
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

const clockMs = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/** "3 yes · 1 maybe": the replies, only the non-zero ones. */
export function rsvpText(r: MeetingListItem["rsvp"], t: Tr) {
  return [r.yes ? t("yes", { count: r.yes }) : null, r.maybe ? t("maybe", { count: r.maybe }) : null, r.no ? t("no", { count: r.no }) : null, r.awaiting ? t("awaiting", { count: r.awaiting }) : null].filter(Boolean).join(" · ");
}

/**
 * One meeting: time and length, title, logo, place, one status chip, guests with replies, Join.
 * `card` is the home's strip card (fixed width set by the strip, equal heights, the whole card opens the meeting);
 * without it, a row for the short lists in a teamspace, on a page and in the meeting_list block.
 */
export function MeetingRow({
  m,
  i = 0,
  timeZone,
  now,
  withDate = false,
  showContext = false,
  card = false,
}: {
  m: MeetingListItem;
  i?: number;
  timeZone: string;
  now: Date;
  withDate?: boolean;
  /** Name the place (teamspace, page, client); off inside a place's own list. */
  showContext?: boolean;
  /** A card in a sideways strip (the Meetings home). */
  card?: boolean;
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
    <Button asChild size="md" variant={m.status === "scheduled" && !soon ? "secondary" : "primary"} className="relative z-10 shrink-0 pointer-coarse:h-11">
      <a href={m.joinUrl!} target="_blank" rel="noopener noreferrer" aria-label={t("joinNamed", { title })}>
        {platform ? <ServiceLogo id={platform} size={16} decorative /> : <IconVideo size={14} />}
        {t("join")}
      </a>
    </Button>
  ) : null;

  const style = { "--i": Math.min(i, 12) } as CSSProperties;
  const chips = (
    <>
      {platform ? (
        <span className="inline-flex shrink-0 items-center">
          <ServiceLogo id={platform} size={16} />
        </span>
      ) : null}
      {showContext ? <ContextChip type={m.contextType} name={m.contextName} plain /> : null}
      {soon ? <span className="inline-flex h-5 shrink-0 items-center rounded-full bg-info-soft px-2 text-xs font-medium text-info-ink">{soon}</span> : null}
    </>
  );
  const tasksChip = tasks ? <span className="inline-flex h-5 shrink-0 items-center rounded-full bg-success-soft px-2 text-xs font-medium text-success-ink">{tasks}</span> : null;

  if (live)
    return (
      <li style={style} className={cx("enter", card && "flex h-full")}>
        <div className={cx("flex w-full gap-3 rounded-md bg-danger-soft p-4 has-focus-visible:outline-2 has-focus-visible:-outline-offset-2 has-focus-visible:outline-(--accent-mark)", card ? "min-h-[124px] items-start" : "items-center py-3")}>
          <Link href={`/meetings/${m.id}`} data-row className={cx("flex min-w-0 flex-1 rounded-sm outline-none", card ? "h-full flex-col gap-2" : "items-center gap-4 max-sm:flex-col max-sm:items-start max-sm:gap-0.5")}>
            <StatusChip m={m} now={now} className={cx("shrink-0 bg-transparent px-0", card ? "justify-start" : "text-sm")} />
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className={cx("text-md text-ink", card ? "line-clamp-2 font-semibold" : "truncate font-medium")}>{title}</span>
              <span className="num truncate text-sm text-ink-2">
                {t("started", { time })}
                {m.recordedMs > 0 ? t("recorded", { time: clockMs(m.recordedMs) }) : ""}
                {m.attendeeCount ? t("guests", { count: m.attendeeCount }) : ""}
              </span>
            </span>
          </Link>
        </div>
      </li>
    );

  if (card) {
    // Nothing to answer or join (most past meetings): the guests sit at the end of the chips' row, so the card has no hollow middle.
    const oneRow = !replies && !joinButton;
    const day = withDate ? `${formatDate(at, words.loc, { locale: "en-GB", timeZone }, { weekday: "short", day: "numeric", month: "short" })} · ` : "";
    return (
      <li style={style} className="enter flex h-full">
        {/* The title is the link and its ::after covers the card, so the whole card opens the meeting; Join sits above it. */}
        <div className="relative flex min-h-[124px] w-full flex-col gap-2 rounded-md bg-surface p-4 transition-colors hover:bg-hover has-[[data-row]:focus-visible]:outline-2 has-[[data-row]:focus-visible]:-outline-offset-2 has-[[data-row]:focus-visible]:outline-(--accent-mark)">
          <span className="flex min-h-5 items-start gap-2">
            <span className={cx("num min-w-0 flex-1 text-xs/5 font-medium text-ink-3", cancelled && "line-through")}>
              {day}
              {timeText(m, timeZone, words)}
            </span>
            <StatusChip m={m} now={now} />
          </span>
          <Link href={`/meetings/${m.id}`} data-row title={title} className={cx("line-clamp-2 text-md font-semibold text-ink outline-none after:absolute after:inset-0 after:rounded-md", cancelled && "text-ink-3 line-through")}>
            {title}
          </Link>
          {!planned && m.overview ? <p className="line-clamp-2 text-sm text-ink-2">{m.overview}</p> : null}
          <span className="mt-auto flex flex-col gap-2 pt-1">
            <span className="flex min-h-5 min-w-0 items-center gap-2 overflow-hidden text-sm text-ink-3">
              {chips}
              {tasksChip}
              {oneRow && m.attendeeCount ? (
                <span className="ml-auto shrink-0">
                  <AvatarStack people={m.attendees} total={m.attendeeCount} ring="ring-surface" />
                </span>
              ) : null}
            </span>
            {!oneRow ? (
              <span className="flex min-h-8 items-center gap-2 pointer-coarse:min-h-11">
                <AvatarStack people={m.attendees} total={m.attendeeCount} ring="ring-surface" />
                <span className="num min-w-0 flex-1 truncate text-xs text-ink-3">{replies}</span>
                {joinButton}
              </span>
            ) : null}
          </span>
        </div>
      </li>
    );
  }

  return (
    <li style={style} className="enter">
      <div className="group flex items-center gap-3 rounded-md px-2 py-2.5 transition-colors hover:bg-hover has-[[data-row]:focus-visible]:bg-hover max-sm:py-3">
        <Link
          href={`/meetings/${m.id}`}
          data-row
          className="flex min-w-0 flex-1 items-center gap-4 rounded-sm py-0.5 outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--accent-mark)"
        >
          <span className="num flex w-[72px] shrink-0 flex-col max-sm:hidden">
            <span className={cx("text-base font-medium text-ink", cancelled && "line-through")}>{withDate ? date : range.split(" – ")[0]}</span>
            <span className="truncate text-sm text-ink-3">{withDate ? time : (length ?? "")}</span>
          </span>
          <span className="flex min-w-0 flex-1 flex-col gap-1">
            <span className={cx("truncate text-md font-medium text-ink", cancelled && "text-ink-3 line-through")}>{title}</span>
            <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm text-ink-3">
              <span className="num shrink-0 sm:hidden">
                {withDate ? `${date}, ` : ""}
                {timeText(m, timeZone, words)}
              </span>
              {chips}
              <StatusChip m={m} now={now} />
              {tasksChip}
            </span>
            {!planned && m.overview ? <p className="line-clamp-1 text-sm text-ink-2">{m.overview}</p> : null}
          </span>
        </Link>
        <span className="flex shrink-0 flex-col items-end gap-0.5 max-md:hidden">
          <AvatarStack people={m.attendees} total={m.attendeeCount} ring="ring-canvas" />
          {replies ? <span className="num text-xs text-ink-3">{replies}</span> : null}
        </span>
        {joinButton}
      </div>
    </li>
  );
}
