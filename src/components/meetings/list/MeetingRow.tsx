"use client";

/*
 * 7.3 One meeting row, shared by the home, the teamspace Meetings section and the page's meeting list: time, title,
 * where it lives (context chip), the video link and a Join button when it is on or about to start, attendees, and one
 * status chip. The title area is the link to the meeting; Join is its own link, so the two never nest.
 */
import Link from "next/link";
import type { CSSProperties } from "react";
import { Avatar } from "@/components/settings/org/TeamChip";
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
import { PLATFORM_LABEL, type PlatformId } from "@/lib/integrations";
import { dateParts, displayTitle } from "@/lib/meetings/templates";
import type { MeetingListItem } from "@/server/meetings/service";
import { canJoin, statusChip, timeText, type Tone } from "./sections";

const TONE: Record<Tone, string> = {
  live: "bg-danger-soft text-danger-ink",
  info: "bg-info-soft text-info-ink",
  success: "bg-success-soft text-success-ink",
  warning: "bg-warning-soft text-warning-ink",
  danger: "bg-danger-soft text-danger-ink",
  neutral: "bg-hover text-ink-2",
};

export function StatusChip({ m, now, className }: { m: MeetingListItem; now: Date; className?: string }) {
  const c = statusChip(m, now);
  return (
    <span
      title={m.status === "failed" ? (m.failureReason ?? undefined) : undefined}
      className={cx(
        "inline-flex h-5 shrink-0 items-center justify-center gap-1.5 rounded-full px-2 text-xs font-medium sm:min-w-24",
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
  const [Icon, fallback] = (
    {
      teamspace: [IconUsers, "Teamspace"],
      page: [IconPage, "Page"],
      client: [IconUser, "Client"],
      calendar_event: [IconCalendar, "Calendar"],
    } as const
  )[type as "teamspace"] ?? [IconLock, "Personal"];
  return (
    <span
      className={cx(
        "inline-flex h-5 max-w-44 min-w-0 shrink items-center gap-1 rounded-xs bg-surface-sunken px-1.5 text-xs font-medium text-ink-2",
        className,
      )}
    >
      <Icon size={12} className="shrink-0 text-ink-3" />
      <span className="truncate">
        {type === "personal" ? "Personal" : (name ?? fallback)}
      </span>
    </span>
  );
}

export function MeetingRow({
  m,
  i = 0,
  timeZone,
  now,
  withDate = false,
  showContext = true,
}: {
  m: MeetingListItem;
  i?: number;
  timeZone: string;
  now: Date;
  withDate?: boolean;
  showContext?: boolean;
}) {
  const at = new Date(m.heldAt);
  const title = displayTitle(m.title, at, timeZone);
  const more = m.attendeeCount - m.attendees.length;
  const join = canJoin(m, now);
  const cancelled = m.status === "cancelled";
  const { date, time } = dateParts(at, timeZone);
  const platform =
    m.platform !== "none" ? PLATFORM_LABEL[m.platform as PlatformId] : null;
  return (
    <li style={{ "--i": Math.min(i, 12) } as CSSProperties} className="enter">
      <div className="group flex items-center gap-3 rounded-sm px-2 transition-colors hover:bg-hover has-focus-visible:bg-hover">
        <Link
          href={`/meetings/${m.id}`}
          data-row
          className="flex min-w-0 flex-1 items-center gap-3 rounded-sm py-2.5 outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--accent-mark) pointer-coarse:py-3"
        >
          <span className="num hidden w-20 shrink-0 flex-col text-sm text-ink-2 sm:flex">
            <span className={cx("font-medium", cancelled && "line-through")}>
              {withDate ? date : time}
            </span>
            <span className="truncate text-xs text-ink-3">
              {withDate ? time : (timeText(m, timeZone).split(" · ")[1] ?? "")}
            </span>
          </span>
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span
              className={cx(
                "truncate text-base font-medium text-ink",
                cancelled && "text-ink-3 line-through",
              )}
            >
              {title}
            </span>
            <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm text-ink-3">
              <span className="num shrink-0 sm:hidden">
                {withDate ? `${date}, ` : ""}
                {timeText(m, timeZone)}
              </span>
              <StatusChip m={m} now={now} className="sm:hidden" />
              {showContext ? (
                <ContextChip type={m.contextType} name={m.contextName} />
              ) : null}
              {platform ? (
                <span className="hidden shrink-0 items-center gap-1 text-xs sm:inline-flex">
                  <IconVideo size={12} />
                  {platform}
                </span>
              ) : null}
              {m.actionItemsTotal ? (
                <span className="num hidden shrink-0 text-xs md:inline">
                  {m.actionItemsSent} of {m.actionItemsTotal} sent
                </span>
              ) : null}
            </span>
          </span>
        </Link>
        {m.attendees.length ? (
          <span
            className="hidden shrink-0 items-center md:flex"
            role="img"
            aria-label={`${m.attendeeCount} attendee${m.attendeeCount === 1 ? "" : "s"}`}
          >
            {m.attendees.map((a, n) => (
              <span
                key={`${a.userId ?? a.name}${n}`}
                title={a.name}
                className="-ml-1.5 rounded-full ring-2 ring-canvas first:ml-0"
              >
                <Avatar name={a.name} />
              </span>
            ))}
            {more > 0 ? (
              <span className="num ml-1.5 text-xs text-ink-3">+{more}</span>
            ) : null}
          </span>
        ) : null}
        <StatusChip m={m} now={now} className="max-sm:hidden" />
        <span className="flex shrink-0 justify-end sm:w-18">
          {join ? (
            <Button
              asChild
              size="sm"
              variant={m.status === "scheduled" ? "secondary" : "primary"}
              className="shrink-0"
            >
              <a
                href={m.joinUrl!}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`Join ${title}`}
              >
                <IconVideo size={14} />
                Join
              </a>
            </Button>
          ) : null}
        </span>
      </div>
    </li>
  );
}
