"use client";

/*
 * 7.7 SN-5: the bell's menu, the latest 10 items of my Inbox, with the way to the whole Inbox. The bell itself is drawn by
 * SidebarCollapse and handed in as `trigger`.
 */
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { cx } from "@/components/ui/cx";
import { Popover } from "@/components/ui/Popover";
import { useUserLocale } from "@/i18n/user-locale";
import { formatRelative } from "@/lib/format";
import { inboxHref, inboxSentence } from "@/lib/inbox";
import { listInbox, markNotificationsRead, type InboxItem } from "@/server/inbox-actions";

const ROW = "flex min-h-11 items-center rounded-sm px-2 py-1.5 transition-colors hover:bg-hover focus-visible:bg-hover";

export function BellMenu({ trigger }: { trigger: ReactNode }) {
  const t = useTranslations("editor.inbox");
  const te = useTranslations("events");
  const loc = useUserLocale();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<InboxItem[] | null>(null);
  // The items arrive after the menu has opened: put the keyboard on the newest one.
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (open && items?.length) list.current?.querySelector("a")?.focus();
  }, [open, items]);
  const change = (next: boolean) => {
    setOpen(next);
    if (!next) setItems(null);
    else void listInbox({ limit: 10 }).then((p) => setItems(p.items), () => setItems([]));
  };
  return (
    <Popover trigger={trigger} open={open} onOpenChange={change} side="bottom" align="start" className="p-1" label={t("title")}>
      {items && !items.length ? <p className="px-2 py-3 text-ink-3">{t("empty.all.title")}</p> : null}
      <ul ref={list} aria-busy={!items} className="flex min-h-11 flex-col">
        {items?.map((i) => {
          const s = inboxSentence(i, te);
          return (
            <li key={i.id}>
              <Link
                href={inboxHref(i)}
                onClick={() => {
                  setOpen(false);
                  if (!i.readAt) void markNotificationsRead([i.id]);
                }}
                className={cx(ROW, "gap-2.5")}
              >
                <span aria-hidden className={cx("size-1.5 shrink-0 rounded-full", i.readAt ? "bg-transparent" : "bg-accent")} />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="line-clamp-2 text-ink-2">
                    {s.actor ? <span className="font-medium text-ink">{s.actor} </span> : null}
                    {s.verb}
                    {s.page ? <span className="font-medium text-ink"> {i.pageTitle || t("untitled")}</span> : null}
                  </span>
                  <span className="num text-xs text-ink-3">
                    {formatRelative(i.at, loc, Date.now())}
                    {i.trashed ? ` · ${t("inTrash")}` : ""}
                  </span>
                </span>
                {i.readAt ? null : <span className="sr-only">{t("unread")}</span>}
              </Link>
            </li>
          );
        })}
      </ul>
      <Link href="/inbox" onClick={() => setOpen(false)} className={cx(ROW, "justify-center border-t border-line font-medium text-ink")}>
        {t("openInbox")}
      </Link>
    </Popover>
  );
}
