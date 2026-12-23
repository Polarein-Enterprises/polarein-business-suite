"use client";

/*
 * MT-18: "Record <meeting>?" for a planned meeting that is about to start. Polls /api/meetings/prompts every 30 s while
 * the tab is visible; Start recording only opens the meeting page (Begin recording asks for the consent tick), Not now
 * hides that meeting's prompt in this browser. Off unless Settings ▸ Notifications ▸ Ask me to record planned meetings.
 */
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { acquireCapture, setPendingCapture, type CaptureMode } from "@/components/meetings/live/capture";
import { beginScheduledMeeting } from "@/server/meeting-actions";
import { useErrorText } from "@/components/ui/useErrorText";

type Item = { id: string; title: string; startsAt: string };
/** A meeting set to "Transcribe automatically": its start is the owner's consent, so the open tab starts the microphone with no click (when no notetaker bot took it). */
type Auto = Item & { mode: CaptureMode; start: boolean };
const KEY = "pbs.recordPrompt.dismissed";
const dismissed = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "[]") as string[];
  } catch {
    return [];
  }
};

export function RecordPrompt({ enabled }: { enabled: boolean }) {
  const errText = useErrorText();
  const router = useRouter();
  const t = useTranslations("shell.recordPrompt");
  const [items, setItems] = useState<Item[]>([]);
  const [auto, setAuto] = useState<Auto[]>([]);
  const [mic, setMic] = useState<string>("granted");
  const [failed, setFailed] = useState<Record<string, string>>({});
  const tried = useRef(new Set<string>());
  const hasAuto = auto.length > 0;
  const readMic = () => void navigator.permissions?.query({ name: "microphone" as PermissionName }).then((p) => setMic(p.state)).catch(() => undefined);
  useEffect(() => {
    if (!enabled) return;
    let stop = false;
    const poll = async () => {
      if (document.hidden && !hasAuto) return; // an automatic start keeps polling in a background tab
      const r = await fetch("/api/meetings/prompts", { cache: "no-store" }).catch(() => null);
      const data = (await r?.json().catch(() => null)) as { items: Item[]; auto?: Auto[] } | null;
      if (stop || !data) return;
      setItems(data.items.filter((i) => !dismissed().includes(i.id)));
      setAuto(data.auto ?? []);
    };
    void poll();
    readMic();
    const timer = setInterval(poll, hasAuto ? 10_000 : 30_000);
    return () => {
      stop = true;
      clearInterval(timer);
    };
  }, [enabled, hasAuto]);
  // The start time has come and no bot took the meeting: record the microphone now. Mic permission must already be granted;
  // a refusal leaves the meeting planned and shows a button that opens it.
  useEffect(() => {
    for (const a of auto) {
      if (!a.start || tried.current.has(a.id)) continue;
      tried.current.add(a.id);
      void (async () => {
        try {
          const handle = await acquireCapture(a.mode);
          const r = await beginScheduledMeeting(a.id, { mode: a.mode, consent: true, clientInfo: { userAgent: navigator.userAgent, source: "auto-transcribe" } });
          if (!r.ok) {
            handle.stop();
            // Someone else (the notetaker bot) took it first: nothing to do.
            if (!/can't be started any more/i.test(r.error)) setFailed((f) => ({ ...f, [a.id]: r.error }));
            return;
          }
          setPendingCapture(a.id, handle);
          router.push(`/meetings/${a.id}`);
        } catch (err) {
          setFailed((f) => ({ ...f, [a.id]: errText(err) }));
        }
      })();
    }
  }, [auto, router]);
  const notice = auto.filter((a) => !a.start && mic !== "granted");
  if (!items.length && !notice.length && !Object.keys(failed).length) return null;
  const hide = (id: string) => {
    localStorage.setItem(KEY, JSON.stringify([...dismissed(), id].slice(-50)));
    setItems((cur) => cur.filter((i) => i.id !== id));
  };
  return (
    <div className="fixed right-6 bottom-6 z-50 flex w-[360px] max-w-[calc(100vw-32px)] flex-col gap-2" role="region" aria-label={t("region")}>
      {notice.length ? (
        <div role="alert" className="toast-in flex flex-col gap-2 rounded-md bg-overlay p-3 text-sm shadow-lg">
          <p className="text-ink">{t("allowText", { one: notice.length === 1 ? "yes" : "no", title: notice.length === 1 ? notice[0].title : "" })}</p>
          <div className="flex justify-end">
            <Button variant="primary" size="sm" onClick={() => void acquireCapture("in_person").then((h) => h.stop()).catch(() => undefined).finally(readMic)}>{t("allowMic")}</Button>
          </div>
        </div>
      ) : null}
      {auto.filter((a) => failed[a.id]).map((a) => (
        <div key={a.id} role="alert" className="toast-in flex flex-col gap-2 rounded-md bg-overlay p-3 text-sm shadow-lg">
          <p className="text-ink">
            {t.rich("failed", { title: a.title, reason: failed[a.id], b: (c) => <span className="font-semibold">{c}</span> })}
          </p>
          <div className="flex justify-end">
            <Button variant="primary" size="sm" onClick={() => (setFailed((f) => Object.fromEntries(Object.entries(f).filter(([id]) => id !== a.id))), router.push(`/meetings/${a.id}?begin=1`))}>{t("start")}</Button>
          </div>
        </div>
      ))}
      {items.map((i) => (
        <div key={i.id} role="status" aria-live="polite" className="toast-in flex flex-col gap-2 rounded-md bg-overlay p-3 text-sm shadow-lg">
          <p className="text-ink">
            {t.rich("record", { title: i.title, b: (c) => <span className="font-semibold">{c}</span> })}
          </p>
          <div className="flex justify-end gap-1.5">
            <Button variant="ghost" size="sm" onClick={() => hide(i.id)}>{t("notNow")}</Button>
            <Button variant="primary" size="sm" onClick={() => (hide(i.id), router.push(`/meetings/${i.id}?begin=1`))}>{t("start")}</Button>
          </div>
        </div>
      ))}
    </div>
  );
}
