"use client";
/*
 * 7.3 live screen controls. RecordingBadge is the one "Recording mm:ss" badge, top right (grey "Paused" while paused).
 * ControlBar is the Meet-style bar at the bottom centre: microphone (level meter, switch), Pause/Resume, Add call audio,
 * Timestamp, then a red Stop set apart. Icon-only on phones (tooltips and aria-labels carry the words); Stop keeps its word.
 */
import { useRef } from "react";
import { useTranslations } from "next-intl";
import { clock } from "@/lib/meetings/transcript";
import { cx } from "@/components/ui/cx";
import { IconPause, IconPlay, IconStop, IconMic, IconClock, IconSpeaker } from "@/components/ui/icons";
import { Tooltip } from "@/components/ui/Tooltip";

export function Level({ value, label }: { value: number; label: string }) {
  const t = useTranslations("meetings.pill");
  // Five bars that rise with the level: enough to see the mic is hearing, nothing more.
  return (
    <span role="meter" aria-label={t("level", { label })} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(value * 100)} className="flex h-4 items-center gap-[2px]" title={label}>
      {[0.1, 0.25, 0.4, 0.6, 0.8].map((at, i) => (
        <span key={i} className={cx("w-[3px] rounded-full transition-[height,background-color] duration-100", value > at ? "bg-success" : "bg-ink-4/40")} style={{ height: `${6 + i * 2.5}px` }} />
      ))}
    </span>
  );
}

export type Mics = { devices: { id: string; label: string }[]; current: string; onPick: (id: string) => void };

/** Top-right state. The word is announced when it changes (start, pause, resume); the running time is plain text, never announced each second. */
export function RecordingBadge({ paused, ms }: { paused: boolean; ms: number | null }) {
  const t = useTranslations("meetings.pill");
  return (
    <span className={cx("inline-flex h-8 items-center gap-2 rounded-full px-3 text-sm font-medium", paused ? "bg-active text-ink-2" : "bg-danger-soft text-danger-ink")}>
      <span aria-hidden className={cx("size-2 rounded-full", paused ? "bg-ink-4" : "animate-pulse bg-danger")} />
      <span role="status" aria-live="polite">{paused ? t("paused") : t("recording")}</span>
      <span className="num">{ms === null ? "–:––" : clock(ms)}</span>
    </span>
  );
}

const round = "inline-flex size-11 shrink-0 items-center justify-center whitespace-nowrap rounded-full bg-active text-ink-2 transition-colors hover:bg-line-strong hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-(--accent-mark) disabled:opacity-50 max-sm:size-10";

export function ControlBar({ paused, levels, canPause, mics, micLabel, onPause, onStop, callAudio, onTimestamp }: {
  paused: boolean;
  levels: { label: string; value: number }[];
  canPause: boolean;
  mics?: Mics;
  micLabel?: string;
  onPause: () => void;
  onStop: () => void;
  /** "Add call audio": the platform logo and the handler; absent when it doesn't apply. */
  callAudio?: { logo: React.ReactNode; help: string; onClick: () => void };
  onTimestamp?: () => void;
}) {
  const t = useTranslations("meetings.pill");
  const bar = useRef<HTMLDivElement>(null);
  // Left and Right (and Home / End) move between the controls; Tab still walks through them in order.
  const onKey = (e: React.KeyboardEvent) => {
    const items = [...(bar.current?.querySelectorAll<HTMLElement>("button:not(:disabled), select") ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const to = e.key === "ArrowRight" ? at + 1 : e.key === "ArrowLeft" ? at - 1 : e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : null;
    if (to === null || at < 0 || (e.target as HTMLElement).tagName === "SELECT") return;
    e.preventDefault();
    items[(to + items.length) % items.length]?.focus();
  };
  const current = mics?.devices.find((d) => d.id === mics.current)?.label ?? micLabel ?? t("microphone");
  return (
    <div ref={bar} role="toolbar" aria-label={t("controls")} onKeyDown={onKey} className="fixed bottom-6 left-1/2 z-30 flex max-w-[calc(100vw-16px)] -translate-x-1/2 items-center gap-2 rounded-full border border-line-faint bg-overlay p-2 shadow-lg max-[767px]:bottom-[4.5rem] max-sm:gap-1.5 max-sm:p-1.5">
      <span className={cx("relative flex h-11 items-center gap-2 rounded-full bg-active pr-4 pl-3 text-sm text-ink-2 max-sm:h-10 max-sm:px-2.5", mics && mics.devices.length > 1 && "hover:bg-line-strong focus-within:outline-2 focus-within:outline-offset-1 focus-within:outline-(--accent-mark)")}>
        <IconMic size={16} className="shrink-0" />
        {paused ? null : levels.map((l) => <Level key={l.label} label={l.label} value={l.value} />)}
        <span className="max-w-32 truncate max-sm:hidden">{current}</span>
        {mics && mics.devices.length > 1 ? (
          <select aria-label={t("switchMic")} title={t("switchMic")} value={mics.current} onChange={(e) => mics.onPick(e.target.value)} className="absolute inset-0 size-full cursor-pointer opacity-0">
            {mics.devices.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
          </select>
        ) : null}
      </span>
      {canPause ? (
        <Tooltip content={paused ? t("resume") : t("pause")} shortcut="⌃⇧P">
          <button type="button" onClick={onPause} aria-label={paused ? t("resume") : t("pause")} className={round}>
            {paused ? <IconPlay size={16} /> : <IconPause size={16} />}
          </button>
        </Tooltip>
      ) : null}
      {callAudio ? (
        <Tooltip content={callAudio.help}>
          <button type="button" onClick={callAudio.onClick} aria-label={t("callAudio")} className={cx(round, "w-auto gap-2 px-3.5 text-sm font-medium text-ink max-sm:px-3")}>
            {callAudio.logo}
            <IconSpeaker size={14} className="shrink-0" />
            <span className="max-sm:hidden">{t("callAudio")}</span>
          </button>
        </Tooltip>
      ) : null}
      {onTimestamp ? (
        <Tooltip content={t("addTime")} shortcut="⌃⇧T">
          <button type="button" onClick={onTimestamp} aria-label={t("timestamp")} className={cx(round, "w-auto gap-2 px-3.5 text-sm font-medium text-ink max-sm:px-0 max-sm:w-10")}>
            <IconClock size={16} className="shrink-0" />
            <span className="max-sm:hidden">{t("timestamp")}</span>
          </button>
        </Tooltip>
      ) : null}
      <button type="button" onClick={onStop} className="ml-1 inline-flex h-11 shrink-0 items-center gap-2 rounded-full bg-danger-fill px-5 text-sm font-medium text-white transition-colors hover:bg-danger-fill-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--accent-mark) max-sm:ml-0.5 max-sm:h-10 max-sm:px-3.5">
        <IconStop size={14} />
        {t("stop")}
      </button>
    </div>
  );
}
