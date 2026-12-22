"use client";

/*
 * 7.8 GP-8: what the welcome flow shows over the app itself: the tour (when the person is at that step), one tip per screen
 * beside its mark, and the note after Skip. Tips never block the page under them.
 */
import { usePathname, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState, useTransition } from "react";
import { IconButton } from "@/components/ui/Button";
import { IconClose } from "@/components/ui/icons";
import { dismissTip, finishWelcome } from "@/server/general/welcome-actions";
import { findMark, pickTip } from "./marks";
import { Tour } from "./Tour";

export const SKIPPED_NOTE = "pbs-welcome-skipped";

type Props = { tour: boolean; tips: boolean; dismissed: string[]; home: string };
type Shown = { id: string; top: number; left: number; path: string };

export function Coach({ tour, tips, dismissed, home }: Props) {
  const t = useTranslations("welcome");
  const router = useRouter();
  const path = usePathname();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  const [open, setOpen] = useState(tour);
  const [gone, setGone] = useState(dismissed);
  const [tip, setTip] = useState<Shown | null>(null);
  const [note, setNote] = useState(false);
  /** The screen whose tip was closed: no second one appears there. */
  const closedOn = useRef<string>(undefined);

  useEffect(() => {
    if (!sessionStorage.getItem(SKIPPED_NOTE)) return;
    sessionStorage.removeItem(SKIPPED_NOTE);
    setNote(true);
  }, [path]);

  // Its own effect: Skip on the tour sets the note without sessionStorage, and it must still go away.
  useEffect(() => {
    if (!note) return;
    const timer = setTimeout(() => setNote(false), 8000);
    return () => clearTimeout(timer);
  }, [note]);

  useEffect(() => {
    if (!tips || open || closedOn.current === path) return setTip(null);
    // ponytail: polls, so late renders, drawers and scrolling need no observers; switch to observers if it ever shows up in a profile.
    const look = () => {
      const found = pickTip(gone, (m) => findMark(m));
      if (!found) return setTip(null);
      const r = found.el.getBoundingClientRect();
      const top = Math.round(r.bottom + 90 < innerHeight ? r.bottom + 8 : Math.max(8, r.top - 80));
      const left = Math.round(Math.max(12, Math.min(r.left, innerWidth - 292)));
      setTip((old) => (old?.id === found.id && old.top === top && old.left === left ? old : { id: found.id, top, left, path }));
    };
    const first = setTimeout(look, 600);
    const every = setInterval(look, 500);
    return () => (clearTimeout(first), clearInterval(every));
  }, [tips, open, gone, path]);

  const end = (outcome: "completed" | "skipped") =>
    start(async () => {
      setError(undefined);
      const r = await finishWelcome(outcome);
      if (!r.ok) return setError(r.error);
      setOpen(false);
      if (outcome === "skipped") setNote(true);
      else router.push(home);
    });

  return (
    <>
      {open ? <Tour pending={pending} error={error} onFinish={() => end("completed")} onSkip={() => end("skipped")} /> : null}
      {tip && tip.path === path ? (
        <div role="status" className="pop-in fixed z-30 flex w-70 max-w-[calc(100vw-24px)] items-center gap-2 rounded-md bg-tooltip py-2 pr-1 pl-3 text-sm text-tooltip-ink shadow-md" style={{ top: tip.top, left: tip.left }}>
          <span className="min-w-0 flex-1">{t(`tips.${tip.id}`)}</span>
          <IconButton
            label={t("tips.close")}
            noTooltip
            size="sm"
            className="text-inherit pointer-coarse:size-11"
            icon={<IconClose size={14} />}
            onClick={() => {
              closedOn.current = path;
              setGone((g) => [...g, tip.id]);
              setTip(null);
              void dismissTip(tip.id);
            }}
          />
        </div>
      ) : null}
      {note ? (
        <p role="status" className="pop-in fixed inset-x-0 bottom-20 z-30 mx-auto w-fit max-w-[calc(100vw-24px)] rounded-md bg-tooltip px-3 py-2 text-sm text-tooltip-ink shadow-md">
          {t("flow.replayNote")}
        </p>
      ) : null}
    </>
  );
}
