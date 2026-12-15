"use client";
/*
 * 7.3 MT-6/MT-7: getting the microphone (and in online mode the meeting tab's audio) before a meeting exists, so a
 * refused permission leaves nothing behind (spec Starting logic 3). The Start dialog acquires; the live view takes
 * the handle for that meeting. After a reload there's no handle and the live view asks to resume on this device.
 */

export type CaptureMode = "in_person" | "online";
export type CaptureHandle = { mode: CaptureMode; mic: MediaStream; tab: MediaStream | null; stop(): void };

export const BLOCKED_MIC = "The browser blocked the microphone. Click the lock icon in the address bar, allow the microphone, then try again.";
export const NO_MIC = "No microphone found.";
export const TAB_NO_AUDIO = "The tab was shared without sound. Pick the meeting tab and tick 'Also share tab audio'.";
export const ONLINE_NEEDS_CHROME = "Recording online calls needs desktop Chrome. You can record the call another way and upload it.";

/** Desktop Chrome or Edge (tab audio through getDisplayMedia). */
export function canRecordOnline(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent;
  const mobile = /Android|iPhone|iPad|Mobile/i.test(ua);
  return !mobile && /Chrome\//.test(ua) && Boolean(navigator.mediaDevices?.getDisplayMedia);
}

export async function hasMicrophone(): Promise<boolean> {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.some((d) => d.kind === "audioinput");
  } catch {
    return true; // can't tell; let getUserMedia decide
  }
}

/** Asks for the microphone (echo cancellation, noise suppression, auto gain on) and, online, the meeting tab. Throws Error(message for the person). */
export async function acquireCapture(mode: CaptureMode, deviceId?: string): Promise<CaptureHandle> {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error("This browser can't record audio. Try Chrome, Edge or Safari.");
  let mic: MediaStream;
  try {
    mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, ...(deviceId ? { deviceId: { exact: deviceId } } : {}) } });
  } catch (e) {
    const name = (e as DOMException)?.name;
    throw new Error(name === "NotFoundError" || name === "OverconstrainedError" ? NO_MIC : BLOCKED_MIC);
  }
  let tab: MediaStream | null = null;
  if (mode === "online") {
    if (!canRecordOnline()) {
      mic.getTracks().forEach((t) => t.stop());
      throw new Error(ONLINE_NEEDS_CHROME);
    }
    try {
      // Chrome needs video in the request; the video track is stopped at once and never read.
      tab = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true, preferCurrentTab: false, selfBrowserSurface: "exclude", systemAudio: "exclude" } as DisplayMediaStreamOptions);
    } catch {
      mic.getTracks().forEach((t) => t.stop());
      throw new Error("Sharing the meeting tab was cancelled. Pick the meeting tab and tick 'Also share tab audio'.");
    }
    tab.getVideoTracks().forEach((t) => t.stop());
    if (!tab.getAudioTracks().length) {
      mic.getTracks().forEach((t) => t.stop());
      throw new Error(TAB_NO_AUDIO);
    }
  }
  const handle: CaptureHandle = {
    mode,
    mic,
    tab,
    stop() {
      mic.getTracks().forEach((t) => t.stop());
      tab?.getTracks().forEach((t) => t.stop());
    },
  };
  return handle;
}

const pending = new Map<string, CaptureHandle>();
/** The Start dialog hands the streams to the live view of the meeting it just created. */
export const setPendingCapture = (meetingId: string, h: CaptureHandle) => pending.set(meetingId, h);
export function takePendingCapture(meetingId: string): CaptureHandle | null {
  const h = pending.get(meetingId) ?? null;
  pending.delete(meetingId);
  return h;
}

/** The live gateway's address: NEXT_PUBLIC_REALTIME_URL, else this host on port 1235. */
export function realtimeBase(): string {
  const env = process.env.NEXT_PUBLIC_REALTIME_URL;
  if (env) return env.replace(/\/$/, "");
  const secure = location.protocol === "https:";
  return `${secure ? "wss" : "ws"}://${location.hostname}:1235`;
}
