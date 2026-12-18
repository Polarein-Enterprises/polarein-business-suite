"use client";
/* 7.3 the floating recording pill: state dot, timer, level, Pause/Resume and Stop. Fixed at the bottom centre. */
import { clock } from "@/lib/meetings/transcript";
import { cx } from "@/components/ui/cx";
import { IconPause, IconPlay } from "@/components/ui/icons";

export function Level({ value, label }: { value: number; label: string }) {
  // Five bars that rise with the level: enough to see the mic is hearing, nothing more.
  return (
    <span role="meter" aria-label={`${label} level`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(value * 100)} className="flex h-4 items-center gap-[2px]" title={label}>
      {[0.1, 0.25, 0.4, 0.6, 0.8].map((t, i) => (
        <span key={i} className={cx("w-[3px] rounded-full transition-[height,background-color] duration-100", value > t ? "bg-ink-2" : "bg-ink-4/40")} style={{ height: `${6 + i * 2.5}px` }} />
      ))}
    </span>
  );
}

export type Mics = { devices: { id: string; label: string }[]; current: string; onPick: (id: string) => void };

export function RecordingPill({ paused, ms, levels, canControl, canPause, mics, onPause, onStop }: { paused: boolean; ms: number | null; levels: { label: string; value: number }[]; canControl: boolean; canPause: boolean; mics?: Mics; onPause: () => void; onStop: () => void }) {
  return (
    <div role="region" aria-label="Recording" className="fixed bottom-6 left-1/2 z-30 flex -translate-x-1/2 items-center gap-3 rounded-full border border-line-faint bg-overlay py-1.5 pr-1.5 pl-4 shadow-lg max-[767px]:bottom-20">
      <span className={cx("size-2 rounded-full", paused ? "bg-ink-4" : "animate-pulse bg-danger")} aria-hidden />
      <span className="min-w-[3.25rem] text-sm text-ink num" aria-label={paused ? "Paused at" : "Recording time"}>
        {ms === null ? "–:––" : clock(ms)}
      </span>
      {paused ? <span className="text-xs text-ink-3">Paused</span> : levels.map((l) => <Level key={l.label} label={l.label} value={l.value} />)}
      {mics && mics.devices.length > 1 ? (
        <select aria-label="Microphone" title="Switch microphone" value={mics.current} onChange={(e) => mics.onPick(e.target.value)} className="h-8 max-w-36 truncate rounded-full bg-transparent px-2 text-xs text-ink-3 hover:bg-hover hover:text-ink">
          {mics.devices.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
        </select>
      ) : null}
      {canControl ? (
        <span className="flex items-center gap-1">
          {canPause ? <button type="button" onClick={onPause} aria-label={paused ? "Resume" : "Pause"} title={paused ? "Resume (Ctrl+Shift+P)" : "Pause (Ctrl+Shift+P)"} className="grid size-8 place-items-center rounded-full text-ink-2 transition-colors hover:bg-hover hover:text-ink">
            {paused ? <IconPlay size={14} /> : <IconPause size={14} />}
          </button> : null}
          <button type="button" onClick={onStop} className="h-8 rounded-full bg-danger-fill px-3.5 text-sm font-medium text-white transition-colors hover:bg-danger-fill-hover">
            Stop
          </button>
        </span>
      ) : null}
    </div>
  );
}
