/** 7.3 MT-3 / MT-6 rules kept apart from the UI and the gateway so both use (and tests check) the same numbers. */

/** Stop asks "are you sure?" only for a meeting under 30 seconds. */
export const STOP_CONFIRM_UNDER_MS = 30_000;
export const needsStopConfirm = (recordedMs: number) => recordedMs < STOP_CONFIRM_UNDER_MS;

/** MEETINGS_LIVE_TRANSCRIPT=1: words appear while recording. Unset (the default): record now, transcribe once after Stop. Server only. */
export const liveTranscriptOn = (env: Record<string, string | undefined> = process.env) => env.MEETINGS_LIVE_TRANSCRIPT === "1";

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

/* Safety copy in the browser (MT-16): the IndexedDB store holds each unsent piece until the server confirms it. */

/** The local store holds at most 500 MB; beyond that pieces go to the server only and the bar says so. */
export const LOCAL_CAP_BYTES = 500 * 1024 * 1024;
export const OUT_OF_SPACE = "This device is out of space for the safety copy. The live transcript continues.";
export const fitsLocalCap = (usedBytes: number, size: number) => usedBytes + size <= LOCAL_CAP_BYTES;

type Piece = { channel: string; seq: number; startMs: number; durationMs: number };
/** Recovery sends pieces oldest first: by number, then channel. */
export const inSendOrder = <T extends Piece>(list: T[]): T[] => [...list].sort((a, b) => a.seq - b.seq || a.channel.localeCompare(b.channel));

/**
 * What to do with a piece after its upload: "ack" (server answered 200 with the same hash: delete the local copy),
 * "drop" (refused for good: recording closed, not ours, too large; retrying cannot help) or "retry" (keep it).
 */
export function sendVerdict(status: number, hashMatches: boolean): "ack" | "drop" | "retry" {
  if (status >= 200 && status < 300 && hashMatches) return "ack";
  return [403, 404, 409, 413].includes(status) ? "drop" : "retry";
}

/** The local copy goes only once the server has the piece: a refused piece may be the only copy of that audio. */
export const mayDeleteLocal = (v: ReturnType<typeof sendVerdict>) => v === "ack";

/** Stretches between a channel's pieces that no piece covers (a missing piece), to be reported as gaps. */
export function pieceHoles(list: Piece[], minMs = 1000): { channel: string; startMs: number; endMs: number }[] {
  const out: { channel: string; startMs: number; endMs: number }[] = [];
  for (const ch of new Set(list.map((p) => p.channel))) {
    const mine = list.filter((p) => p.channel === ch).sort((a, b) => a.seq - b.seq);
    for (let i = 1; i < mine.length; i++) {
      const from = mine[i - 1].startMs + mine[i - 1].durationMs;
      if (mine[i].startMs - from >= minMs) out.push({ channel: ch, startMs: from, endMs: mine[i].startMs });
    }
  }
  return out;
}

type Held = Piece & { recordingId: string; blob: Blob; session?: number; sent?: boolean };

/**
 * The first piece of each recorder start holds the file's header: without it no later piece can be opened. It stays on
 * the device, marked sent, until nothing of the recording is left to send.
 */
export const keepAfterAck = (p: { seq: number; session?: number }) => p.seq === p.session;

/**
 * Pieces the server refused (the recording was already closed) as files that open: one per recorder start, its first
 * piece in front, so the audio can be saved from this device and uploaded as a new recording.
 */
export function pieceFiles<T extends Held>(list: T[]): { name: string; blob: Blob }[] {
  const group = (p: T) => `${p.recordingId}|${p.channel}|${p.session ?? "-"}`;
  const unsent = inSendOrder(list.filter((p) => !p.sent));
  return [...new Set(unsent.map(group))].map((g) => {
    const mine = unsent.filter((p) => group(p) === g);
    const head = list.find((p) => group(p) === g && keepAfterAck(p));
    const all = head && !mine.includes(head) ? [head, ...mine] : mine;
    const type = all[0].blob.type || "audio/webm";
    const ext = type.includes("mp4") ? "m4a" : type.includes("ogg") ? "ogg" : "webm";
    return { name: `recording-${all[0].recordingId.slice(0, 8)}-${all[0].channel}-${all[0].seq}.${ext}`, blob: new Blob(all.map((p) => p.blob), { type }) };
  });
}
