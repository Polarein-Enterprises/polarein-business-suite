"use client";

/* 7.3 Meetings home, right column: the person's open action items from meetings, and what waits for them (notes to review, summaries that failed). */
import Link from "next/link";
import { useTranslations } from "next-intl";
import { cx } from "@/components/ui/cx";
import { IconArrowUpRight } from "@/components/ui/icons";
import type { HomeRails } from "@/server/meetings/home";
import { useWords, type Tr, type Words } from "../words";
import { dayKey } from "./group";
import { meetingTitle, shortDate } from "./sections";

const link =
  "flex min-w-0 flex-col gap-0.5 rounded-sm px-2 py-2 transition-colors hover:bg-hover focus-visible:outline-2 focus-visible:outline-(--accent-mark)";

function due(date: string | null, timeZone: string, now: Date, t: Tr, words: Words) {
  if (!date) return null;
  const today = dayKey(now, timeZone);
  const overdue = date < today;
  const day = shortDate(date, "UTC", words.loc);
  return {
    label: overdue ? t("overdue", { date: day.toLowerCase() }) : date === today ? t("dueToday") : t("due", { date: day }),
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
  const t = useTranslations("meetings.rail");
  const words = useWords();
  const { items, itemsTotal, attention } = rails;
  if (!items.length && !attention.length) return null; // nothing to follow up: the list takes the full width
  return (
    <aside aria-label={t("label")} className="-mx-2 flex flex-col gap-6">
      {items.length ? (
        <section aria-labelledby="rail-items" className="flex flex-col gap-1">
          <h2 id="rail-items" className="px-2 text-md font-semibold text-ink">
            {t("items")}
            {itemsTotal ? (
              <span className="num ml-1.5 text-sm font-normal text-ink-3">
                {itemsTotal}
              </span>
            ) : null}
          </h2>
          <ul className="flex flex-col">
            {items.map((it) => {
              const d = due(it.dueDate, timeZone, now, t, words);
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
                        {meetingTitle(it.meetingTitle, now, timeZone, words)}
                      </span>
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
          {itemsTotal > items.length ? (
            <p className="num px-2 pt-1 text-xs text-ink-3">
              {t("more", { count: itemsTotal - items.length })}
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
            {t("waiting")}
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
                      {meetingTitle(a.title, new Date(a.heldAt), timeZone, words)}
                    </span>
                    <span
                      className={cx(
                        "text-xs",
                        a.kind === "failed" ? "text-danger-ink" : "text-ink-3",
                      )}
                    >
                      {a.kind === "failed"
                        ? t("failed")
                        : t("review", { count: a.count, s: "s" })}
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
