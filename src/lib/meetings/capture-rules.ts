/** 7.3 MT-3 / MT-6 rules kept apart from the UI and the gateway so both use (and tests check) the same numbers. */

/** Stop asks "are you sure?" only for a meeting under 30 seconds. */
export const STOP_CONFIRM_UNDER_MS = 30_000;
export const needsStopConfirm = (recordedMs: number) => recordedMs < STOP_CONFIRM_UNDER_MS;

/** The gateway calls a channel silent when no frame arrived for 5 seconds. */
export const SILENCE_MS = 5_000;

/**
 * A channel's last frame was at `lastWall` and its recording time then was `atMs`. Returns the gap to record once frames
 * have been missing for 5 s (checked every second while silent, and again when frames return), or null.
 */
export function silenceGap(lastWall: number, atMs: number, now: number): { startMs: number; endMs: number } | null {
  const quiet = now - lastWall;
  return quiet >= SILENCE_MS ? { startMs: Math.round(atMs), endMs: Math.round(atMs + quiet) } : null;
}
