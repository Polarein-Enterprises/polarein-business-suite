"use client";

import Link from "next/link";
import { useOptimistic, useTransition } from "react";
import { Button } from "@/components/ui/Button";
import { setNotificationsRead } from "@/server/editor-actions";

type Item = { id: string; kind: string; createdAt: string; readAt: string | null; pageId: string; pageTitle: string; pageIcon: string | null; actorName: string | null };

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

  if (!list.length) return <p className="text-base text-ink-3">Nothing here yet. When someone @mentions you on a page or in a comment, it shows up here.</p>;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-3 text-sm text-ink-3">
        <span className="num">{unread ? `${unread} unread` : "All read"}</span>
        {unread ? (
          <Button variant="ghost" size="sm" className="ml-auto" onClick={() => mark(null, true)}>
            Mark all read
          </Button>
        ) : null}
      </div>
      <ul className="flex flex-col border-t border-line">
        {list.map((i) => (
          <li key={i.id} className="group flex items-center gap-3 border-b border-line py-3">
            <span aria-hidden className={`size-1.5 shrink-0 rounded-full ${i.readAt ? "" : "bg-ink"}`} />
            <Link href={`/p/${i.pageId}`} onClick={() => !i.readAt && mark([i.id], true)} className={`min-w-0 flex-1 text-base ${i.readAt ? "text-ink-2" : "font-medium text-ink"}`}>
              {i.actorName ?? "Someone"} mentioned you {i.kind === "comment_mention" ? "in a comment " : ""}on{" "}
              <span className="underline decoration-line-strong underline-offset-4">
                {i.pageIcon ? `${i.pageIcon} ` : ""}
                {i.pageTitle || "Untitled"}
              </span>
            </Link>
            <span className="num shrink-0 text-sm text-ink-3" suppressHydrationWarning>{/* local time; the server render may differ */}{when(i.createdAt)}</span>
            <Button variant="ghost" size="sm" onClick={() => mark([i.id], !i.readAt)}>
              {i.readAt ? "Mark unread" : "Mark read"}
            </Button>
            <span className="sr-only">{i.readAt ? "Read" : "Unread"}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
