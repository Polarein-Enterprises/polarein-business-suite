"use client";

/* 7.8 GP-8: the four tour cards. Each highlights its mark on the screen underneath, or sits in the middle when there is none. */
import { useTranslations } from "next-intl";
import { Dialog as RD } from "radix-ui";
import { useEffect, useState, type CSSProperties } from "react";
import { Button } from "@/components/ui/Button";
import { findMark, TOUR } from "./marks";

type Box = { top: number; left: number; width: number; height: number; vw: number; vh: number };

/** Beside a tall target (the sidebar), else under or over it. Phones keep the card at the bottom. */
function place(b: Box | null): CSSProperties {
  if (!b || b.vw < 640) return {};
  const w = 320;
  const h = 200;
  const clampX = Math.max(12, Math.min(b.left, b.vw - w - 12));
  if (b.height > b.vh / 2 && b.left + b.width + w + 24 < b.vw) return { left: b.left + b.width + 12, top: Math.max(12, b.top + 48) };
  if (b.top + b.height + h < b.vh) return { left: clampX, top: b.top + b.height + 12 };
  if (b.top > h) return { left: clampX, bottom: b.vh - b.top + 12 };
  return {};
}

export function Tour({ pending, error, onFinish, onSkip }: { pending: boolean; error?: string; onFinish: () => void; onSkip: () => void }) {
  const t = useTranslations("welcome");
  const [i, setI] = useState(0);
  const [box, setBox] = useState<Box | null>(null);
  const card = TOUR[i]!;

  useEffect(() => {
    const measure = () => {
      const r = findMark(...card.marks)?.getBoundingClientRect();
      setBox(r ? { top: r.top, left: r.left, width: r.width, height: r.height, vw: innerWidth, vh: innerHeight } : null);
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [card]);

  const at = place(box);
  const placed = Object.keys(at).length > 0;
  const last = i === TOUR.length - 1;
  return (
    <RD.Root open>
      <RD.Portal>
        <RD.Overlay className="fixed inset-0 z-40">
          {box ? (
            <span aria-hidden data-tour-spot className="fixed rounded-sm outline-2 outline-(--accent-mark) shadow-[0_0_0_9999px_var(--scrim)]" style={{ top: box.top, left: box.left, width: box.width, height: box.height }} />
          ) : (
            <span aria-hidden className="fixed inset-0 bg-scrim" />
          )}
        </RD.Overlay>
        <RD.Content
          onEscapeKeyDown={(e) => e.preventDefault()}
          onInteractOutside={(e) => e.preventDefault()}
          className={`pop-in fixed z-50 flex w-[320px] max-w-[calc(100vw-24px)] flex-col gap-3 rounded-lg bg-overlay p-5 shadow-lg max-sm:inset-x-3 max-sm:bottom-[max(12px,env(safe-area-inset-bottom))] max-sm:w-auto max-sm:max-w-none ${placed ? "" : "sm:inset-0 sm:m-auto sm:h-fit"}`}
          style={at}
        >
          <RD.Title className="text-lg font-semibold text-ink">{t(`tour.${card.id}.title`)}</RD.Title>
          <RD.Description className="text-base text-ink-2" aria-live="polite">
            {t(`tour.${card.id}.body`)}
          </RD.Description>
          {error ? (
            <p role="alert" className="text-sm text-danger-ink">
              {error}
            </p>
          ) : null}
          <div className="flex items-center justify-between gap-2">
            <span className="num text-xs text-ink-3">{t("tour.count", { current: i + 1, total: TOUR.length })}</span>
            <span className="flex gap-2">
              <Button variant="ghost" className="pointer-coarse:h-11" disabled={pending} onClick={onSkip}>
                {t("flow.skip")}
              </Button>
              <Button variant="primary" className="pointer-coarse:h-11" disabled={pending} onClick={() => (last ? onFinish() : setI(i + 1))}>
                {last ? t("flow.finish") : t("flow.next")}
              </Button>
            </span>
          </div>
        </RD.Content>
      </RD.Portal>
    </RD.Root>
  );
}
