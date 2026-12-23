"use client";

/*
 * Live pop-ups for "Show to…", things sent to me and reminders: polls /api/notifications/live every 20 s while the tab is
 * visible (and at once when it comes back). Off in Settings ▸ Notifications ▸ Pop-up alerts.
 */
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { setNotificationsRead } from "@/server/editor-actions";
import { isGoogleNotice } from "@/lib/inbox";
import { sentence } from "@/lib/notify/sentences";
import { Button } from "@/components/ui/Button";

const TOAST_MS = 20_000;

type Item = { id: string; kind: string; pageId: string; pageTitle: string; actorName: string | null; detail: { message?: string; blockId?: string; label?: string; subject?: string } | null; params?: { title?: string | null } | null };

export function LiveToasts({ enabled }: { enabled: boolean }) {
  const router = useRouter();
  const t = useTranslations("shell.liveToasts");
  const words = useTranslations("events");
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
    const timer = setInterval(poll, 20_000);
    const onShow = () => !document.hidden && void poll();
    document.addEventListener("visibilitychange", onShow);
    return () => {
      stop = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onShow);
    };
  }, [enabled]);

  // Each pop-up stays 20 s unless it's acted on.
  useEffect(() => {
    if (!items.length) return;
    const timer = setTimeout(() => setItems((cur) => cur.slice(0, -1)), TOAST_MS);
    return () => clearTimeout(timer);
  }, [items]);

  if (!items.length) return null;
  const dismiss = (id: string) => setItems((cur) => cur.filter((i) => i.id !== id));
  return (
    <div className="fixed right-6 bottom-6 z-50 flex w-[360px] max-w-[calc(100vw-32px)] flex-col gap-2" role="region" aria-label={t("alerts")}>
      {items.map((i, n) => {
        const who = i.actorName ?? t("someone");
        const title = i.pageTitle || t("untitled");
        return (
          <div key={i.id} role="status" aria-live="polite" data-state="open" className="toast-in relative flex flex-col gap-2 overflow-hidden rounded-md bg-overlay p-3 text-sm shadow-lg">
            {/* Time left before the oldest pop-up goes; the timer restarts whenever the list changes, and so does the bar. */}
            {n === items.length - 1 ? <span key={items.map((x) => x.id).join()} aria-hidden className="toast-timer text-accent-text" style={{ "--toast-ms": `${TOAST_MS}ms` } as CSSProperties} /> : null}
            <p className="text-ink">
              {isGoogleNotice(i.kind) ? (
                <span className="font-semibold">{i.detail?.subject ?? "Google"}</span>
              ) : i.kind === "form" ? (
                <span className="font-semibold">{sentence("form.submitted", { title: i.params?.title ?? title, count: 1 }, undefined, words)}</span>
              ) : i.kind === "reminder" ? (
                t.rich("reminder", { title, b: (c) => <span className="font-semibold">{c}</span> })
              ) : i.kind === "show" ? (
                t.rich("show", { who, title, b: (c) => <span className="font-semibold">{c}</span> })
              ) : (
                t.rich("sent", { who, what: i.detail?.label ?? t("quoted", { title }), b: (c) => <span className="font-semibold">{c}</span> })
              )}
            </p>
            {i.detail?.message ? <p className="line-clamp-3 text-ink-2">{i.detail.message}</p> : null}
            <div className="flex justify-end gap-1.5">
              <Button variant="ghost" size="sm" onClick={() => dismiss(i.id)}>
                {t("dismiss")}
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
                {t("open")}
              </Button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
