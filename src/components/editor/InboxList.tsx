"use client";

import Link from "next/link";
import { useOptimistic, useTransition } from "react";
import { Button } from "@/components/ui/Button";
import { setNotificationsRead } from "@/server/editor-actions";

type Item = { id: string; kind: string; createdAt: string; readAt: string | null; pageId: string; pageTitle: string; pageIcon: string | null; actorName: string | null; detail?: { subject?: string; message?: string; blockId?: string; label?: string } | null };

const VERB: Record<string, string> = { mention: "mentioned you on", comment_mention: "mentioned you in a comment on", sent_to_you: "sent you", show: "wants to show you" };

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export function InboxList({ items }: { items: Item[] }) {
  const [, start] = useTransition();
  const [list, setRead] = useOptimistic(items, (cur, { ids, read }: { ids: string[] | null; read: boolean }) =>
    cur.map((i) => (ids === null || ids.includes(i.id) ? { ...i, readAt: read ? new Date().toISOString() : null } : i)),
  );
  const mark = (ids: string[] | null, read: boolean) =>
    start(async () => {
      setRead({ ids, read });
      await setNotificationsRead(ids, read);
    });
  const unread = list.filter((i) => !i.readAt).length;

  if (!list.length) return <p className="text-base text-ink-3">No notifications. Mentions, pages sent to you and show requests land here.</p>;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex h-7 items-center gap-3 text-sm text-ink-3">
        <span className="num">{unread ? `${unread} unread` : "All read"}</span>
        {unread ? (
          <Button variant="ghost" size="sm" className="ml-auto" onClick={() => mark(null, true)}>
            Mark all read
          </Button>
        ) : null}
      </div>
      <ul className="-mx-2 flex flex-col">
        {list.map((i, n) => (
          <li key={i.id} style={{ "--i": n } as React.CSSProperties} className="enter group flex flex-wrap items-center gap-x-3 gap-y-1 rounded-sm px-2 py-3 transition-colors hover:bg-hover">
            <span aria-hidden className={`size-1.5 shrink-0 rounded-full ${i.readAt ? "" : "bg-accent"}`} />
            <Link href={`/p/${i.pageId}${i.detail?.blockId ? `#${i.detail.blockId}` : ""}`} onClick={() => !i.readAt && mark([i.id], true)} className={`flex min-w-0 flex-1 flex-col text-base max-[639px]:basis-[calc(100%-18px)] ${i.readAt ? "text-ink-2" : "font-medium text-ink"}`}>
              <span>
                {i.kind === "reminder" ? "Reminder on " /* 4C */ : `${i.actorName ?? "Someone"} ${VERB[i.kind] ?? "mentioned you on"} `}
                {i.kind === "sent_to_you" && i.detail?.label && !i.detail.label.startsWith("‘") ? `${i.detail.label.replace(/ ‘.*$/, "")} ` : ""}
                <span className="underline decoration-line-strong underline-offset-4 group-hover:decoration-ink-3">
                  {i.pageIcon ? `${i.pageIcon} ` : ""}
                  {i.pageTitle || "Untitled"}
                </span>
              </span>
              {i.detail?.message ? <span className="line-clamp-2 text-sm font-normal text-ink-2">{i.detail.message}</span> : null}
            </Link>
            <span className="num shrink-0 text-sm text-ink-3 max-[639px]:ml-4.5" suppressHydrationWarning>{/* local time; the server render may differ */}{when(i.createdAt)}</span>
            <Button variant="ghost" size="sm" className="max-[639px]:ml-auto" onClick={() => mark([i.id], !i.readAt)}>
              {i.readAt ? "Mark unread" : "Mark read"}
            </Button>
            <span className="sr-only">{i.readAt ? "Read" : "Unread"}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
