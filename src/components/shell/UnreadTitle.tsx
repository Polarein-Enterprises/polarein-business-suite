"use client";

/*
 * 7.7 SN-5: the unread count in the browser tab's title, "(3) Inbox". Live from /api/notifications/stream (counts only); when the
 * stream is unavailable it asks getUnreadCount every 60 s instead. Renders nothing. Mounted once by the Shell (phase 11b).
 */
import { useEffect } from "react";
import { getUnreadCount } from "@/server/inbox-actions";

const PREFIX = /^\(\d+\+?\) /;

export function UnreadTitle({ initial = 0 }: { initial?: number }) {
  useEffect(() => {
    let count = initial;
    let applying = false;
    const apply = () => {
      const bare = document.title.replace(PREFIX, "");
      const next = count > 0 ? `(${count > 99 ? "99+" : count}) ${bare}` : bare;
      if (next === document.title) return;
      applying = true; // our own write must not re-trigger the observer
      document.title = next;
      applying = false;
    };
    const set = (n: number) => {
      count = n;
      apply();
    };
    apply();
    // Next.js rewrites the title on every navigation: put the count back.
    const el = document.querySelector("title");
    const mo = el ? new MutationObserver(() => !applying && apply()) : null;
    mo?.observe(el!, { childList: true, characterData: true, subtree: true });

    let poll: ReturnType<typeof setInterval> | undefined;
    const startPolling = () => {
      if (poll) return;
      const tick = () => !document.hidden && void getUnreadCount().then(set, () => {});
      tick();
      poll = setInterval(tick, 60_000);
    };
    let es: EventSource | null = null;
    if (typeof EventSource === "undefined") startPolling();
    else {
      es = new EventSource("/api/notifications/stream");
      es.onmessage = (e) => {
        try {
          const n = (JSON.parse(e.data) as { unread?: unknown }).unread;
          if (typeof n === "number") set(n);
        } catch {}
      };
      es.onerror = () => {
        if (es?.readyState === EventSource.CLOSED) startPolling(); // refused (signed out, 401): the browser will not retry
      };
    }
    return () => {
      es?.close();
      mo?.disconnect();
      if (poll) clearInterval(poll);
      document.title = document.title.replace(PREFIX, "");
    };
  }, [initial]);
  return null;
}
