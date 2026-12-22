"use client";

/*
 * Live pop-ups for "Show to…", things sent to me and reminders: polls /api/notifications/live every 20 s while the tab is
 * visible (and at once when it comes back). Off in Settings ▸ Notifications ▸ Pop-up alerts.
 */
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { setNotificationsRead } from "@/server/editor-actions";
import { isGoogleNotice } from "@/lib/inbox";
import { Button } from "@/components/ui/Button";

const TOAST_MS = 20_000;

type Item = { id: string; kind: string; pageId: string; pageTitle: string; actorName: string | null; detail: { message?: string; blockId?: string; label?: string; subject?: string } | null };

export function LiveToasts({ enabled }: { enabled: boolean }) {
  const router = useRouter();
  const [items, setItems] = useState<Item[]>([]);
  const after = useRef<string | null>(null);
  const seen = useRef(new Set<string>());

  useEffect(() => {
    if (!enabled) return;
    let stop = false;
    const poll = async () => {
      if (document.hidden) return;
      const q = after.current ? `?after=${encodeURIComponent(after.current)}` : "";
      const r = await fetch(`/api/notifications/live${q}`, { cache: "no-store" }).catch(() => null);
      const data = (await r?.json().catch(() => null)) as { now: string; items: Item[] } | null;
      if (stop || !data) return;
      after.current = data.now;
      const fresh = data.items.filter((i) => !seen.current.has(i.id));
      fresh.forEach((i) => seen.current.add(i.id));
      if (fresh.length) setItems((cur) => [...fresh.reverse(), ...cur].slice(0, 3));
    };
    void poll();
    const t = setInterval(poll, 20_000);
    const onShow = () => !document.hidden && void poll();
    document.addEventListener("visibilitychange", onShow);
    return () => {
      stop = true;
      clearInterval(t);
      document.removeEventListener("visibilitychange", onShow);
    };
  }, [enabled]);

  // Each pop-up stays 20 s unless it's acted on.
  useEffect(() => {
    if (!items.length) return;
    const t = setTimeout(() => setItems((cur) => cur.slice(0, -1)), TOAST_MS);
    return () => clearTimeout(t);
  }, [items]);

  if (!items.length) return null;
  const dismiss = (id: string) => setItems((cur) => cur.filter((i) => i.id !== id));
  return (
    <div className="fixed right-6 bottom-6 z-50 flex w-[360px] max-w-[calc(100vw-32px)] flex-col gap-2" role="region" aria-label="Alerts">
      {items.map((i, n) => {
        const who = i.actorName ?? "Someone";
        const title = i.pageTitle || "Untitled";
        return (
          <div key={i.id} role="status" aria-live="polite" data-state="open" className="toast-in relative flex flex-col gap-2 overflow-hidden rounded-md bg-overlay p-3 text-sm shadow-lg">
            {/* Time left before the oldest pop-up goes; the timer restarts whenever the list changes, and so does the bar. */}
            {n === items.length - 1 ? <span key={items.map((x) => x.id).join()} aria-hidden className="toast-timer text-accent-text" style={{ "--toast-ms": `${TOAST_MS}ms` } as CSSProperties} /> : null}
            <p className="text-ink">
              {isGoogleNotice(i.kind) ? (
                <span className="font-semibold">{i.detail?.subject ?? "Google"}</span>
              ) : i.kind === "reminder" ? (
                <>
                  <span className="font-semibold">Reminder</span> on ‘{title}’
                </>
              ) : i.kind === "show" ? (
                <>
                  <span className="font-semibold">{who}</span> wants to show you ‘{title}’
                </>
              ) : (
                <>
                  <span className="font-semibold">{who}</span> sent you {i.detail?.label ?? `‘${title}’`}
                </>
              )}
            </p>
            {i.detail?.message ? <p className="line-clamp-3 text-ink-2">{i.detail.message}</p> : null}
            <div className="flex justify-end gap-1.5">
              <Button variant="ghost" size="sm" onClick={() => dismiss(i.id)}>
                Dismiss
              </Button>
              <Button
                variant="primary"
                size="sm"
                onClick={() => {
                  dismiss(i.id);
                  void setNotificationsRead([i.id], true);
                  router.push(i.pageId ? `/p/${i.pageId}${i.detail?.blockId ? `#${i.detail.blockId}` : ""}` : "/inbox");
                }}
              >
                Open
              </Button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
