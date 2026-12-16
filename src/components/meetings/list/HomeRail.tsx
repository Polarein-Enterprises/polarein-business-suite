"use client";

/* 7.3 Meetings home, right column: the person's open action items from meetings, and what waits for them (notes to review, summaries that failed). */
import Link from "next/link";
import { cx } from "@/components/ui/cx";
import { IconArrowUpRight } from "@/components/ui/icons";
import { dateParts, displayTitle } from "@/lib/meetings/templates";
import type { HomeRails } from "@/server/meetings/home";
import { dayKey } from "./group";

const link =
  "flex min-w-0 flex-col gap-0.5 rounded-sm px-2 py-2 transition-colors hover:bg-hover focus-visible:outline-2 focus-visible:outline-(--accent-mark)";

function due(date: string | null, timeZone: string, now: Date) {
  if (!date) return null;
  const today = dayKey(now, timeZone);
  const overdue = date < today;
  const label =
    date === today
      ? "Due today"
      : `Due ${dateParts(new Date(`${date}T12:00:00Z`), "UTC").date}`;
  return {
    label: overdue ? `Overdue, ${label.slice(4).toLowerCase()}` : label,
    overdue,
  };
}

export function HomeRail({
  rails,
  timeZone,
  now,
}: {
  rails: HomeRails;
  timeZone: string;
  now: Date;
}) {
  const { items, itemsTotal, attention } = rails;
  if (!items.length && !attention.length) return null; // nothing to follow up: the list takes the full width
  return (
    <aside aria-label="Your meeting follow-ups" className="flex flex-col gap-8">
      {items.length ? (
        <section aria-labelledby="rail-items" className="flex flex-col gap-1">
          <h2 id="rail-items" className="px-2 text-md font-semibold text-ink">
            My action items
            {itemsTotal ? (
              <span className="num ml-1.5 text-sm font-normal text-ink-3">
                {itemsTotal}
              </span>
            ) : null}
          </h2>
          <ul className="flex flex-col">
            {items.map((it) => {
              const d = due(it.dueDate, timeZone, now);
              return (
                <li key={it.id}>
                  <Link href={`/meetings/${it.meetingId}`} className={link}>
                    <span className="line-clamp-2 text-base text-ink">
                      {it.text}
                    </span>
                    <span className="flex min-w-0 items-center gap-1.5 text-xs text-ink-3">
                      {d ? (
                        <span
                          className={cx(
                            "num shrink-0",
                            d.overdue && "font-medium text-danger-ink",
                          )}
                        >
                          {d.label}
                        </span>
                      ) : null}
                      <span className="truncate">
                        {d ? "· " : ""}
                        {displayTitle(it.meetingTitle, now, timeZone)}
                      </span>
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
          {itemsTotal > items.length ? (
            <p className="num px-2 pt-1 text-xs text-ink-3">
              and {itemsTotal - items.length} more, open the meeting to see
              them.
            </p>
          ) : null}
        </section>
      ) : null}

      {attention.length ? (
        <section
          aria-labelledby="rail-attention"
          className="flex flex-col gap-1"
        >
          <h2
            id="rail-attention"
            className="px-2 text-md font-semibold text-ink"
          >
            Waiting for you
          </h2>
          <ul className="flex flex-col">
            {attention.map((a) => (
              <li key={`${a.kind}${a.meetingId}`}>
                <Link
                  href={`/meetings/${a.meetingId}${a.kind === "review" ? "?tab=actions" : ""}`}
                  className={cx(link, "flex-row items-center gap-2")}
                >
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="truncate text-base text-ink">
                      {displayTitle(a.title, new Date(a.heldAt), timeZone)}
                    </span>
                    <span
                      className={cx(
                        "text-xs",
                        a.kind === "failed" ? "text-danger-ink" : "text-ink-3",
                      )}
                    >
                      {a.kind === "failed"
                        ? "Notes couldn't be written"
                        : `${a.count} action item${a.count === 1 ? "" : "s"} to review`}
                    </span>
                  </span>
                  <IconArrowUpRight size={14} className="shrink-0 text-ink-4" />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </aside>
  );
}
