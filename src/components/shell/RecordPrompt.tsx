"use client";

/*
 * MT-18: "Record <meeting>?" for a planned meeting that is about to start. Polls /api/meetings/prompts every 30 s while
 * the tab is visible; Start recording only opens the meeting page (Begin recording asks for the consent tick), Not now
 * hides that meeting's prompt in this browser. Off unless Settings ▸ Notifications ▸ Ask me to record planned meetings.
 */
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";

type Item = { id: string; title: string; startsAt: string };
const KEY = "pbs.recordPrompt.dismissed";
const dismissed = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "[]") as string[];
  } catch {
    return [];
  }
};

export function RecordPrompt({ enabled }: { enabled: boolean }) {
  const router = useRouter();
  const [items, setItems] = useState<Item[]>([]);
  useEffect(() => {
    if (!enabled) return;
    let stop = false;
    const poll = async () => {
      if (document.hidden) return;
      const r = await fetch("/api/meetings/prompts", { cache: "no-store" }).catch(() => null);
      const data = (await r?.json().catch(() => null)) as { items: Item[] } | null;
      if (!stop && data) setItems(data.items.filter((i) => !dismissed().includes(i.id)));
    };
    void poll();
    const t = setInterval(poll, 30_000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [enabled]);
  if (!items.length) return null;
  const hide = (id: string) => {
    localStorage.setItem(KEY, JSON.stringify([...dismissed(), id].slice(-50)));
    setItems((cur) => cur.filter((i) => i.id !== id));
  };
  return (
    <div className="fixed right-6 bottom-6 z-50 flex w-[360px] max-w-[calc(100vw-32px)] flex-col gap-2" role="region" aria-label="Record a meeting">
      {items.map((i) => (
        <div key={i.id} role="status" aria-live="polite" className="toast-in flex flex-col gap-2 rounded-md bg-overlay p-3 text-sm shadow-lg">
          <p className="text-ink">
            Record <span className="font-semibold">{i.title}</span>?
          </p>
          <div className="flex justify-end gap-1.5">
            <Button variant="ghost" size="sm" onClick={() => hide(i.id)}>Not now</Button>
            <Button variant="primary" size="sm" onClick={() => (hide(i.id), router.push(`/meetings/${i.id}?begin=1`))}>Start recording</Button>
          </div>
        </div>
      ))}
    </div>
  );
}
