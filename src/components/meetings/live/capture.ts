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
export const MIC_TIMEOUT = "The microphone didn't respond. Allow it in the browser prompt (or the lock icon in the address bar) and try again, or take notes without recording.";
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

export const CALL_CANCELLED = "Call audio was not added.";
export const CALL_NO_AUDIO = "No sound in that share. Pick the call's Chrome tab and tick Also share tab audio.";

/**
 * The call's own audio, added on request (the picker is never forced). Chrome only carries audio for a Chrome TAB share
 * (not Window or Entire screen); there is no API to preselect the tab, so the picker is narrowed to tabs
 * (monitorTypeSurfaces) and keeps the tab list ready to switch (surfaceSwitching). Chrome doesn't remember the choice.
 * Throws Error(short message); the video track is stopped at once and never read.
 */
export async function acquireCallAudio(): Promise<MediaStream> {
  let s: MediaStream;
  try {
    s = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true, preferCurrentTab: false, selfBrowserSurface: "exclude", surfaceSwitching: "include", monitorTypeSurfaces: "exclude", systemAudio: "exclude" } as DisplayMediaStreamOptions);
  } catch {
    throw new Error(CALL_CANCELLED);
  }
  s.getVideoTracks().forEach((t) => t.stop());
  if (!s.getAudioTracks().length) {
    s.getTracks().forEach((t) => t.stop());
    throw new Error(CALL_NO_AUDIO);
  }
  return new MediaStream(s.getAudioTracks());
}

export const INSECURE = "The microphone only works over a secure address. Open PBS with https, or with localhost on the computer it runs on.";

/** Asks for the microphone (echo cancellation, noise suppression, auto gain on). Throws Error(message for the person). */
export async function acquireCapture(mode: CaptureMode, deviceId?: string): Promise<CaptureHandle> {
  // Over plain http (an address that isn't localhost) browsers hide the microphone: another browser wouldn't help.
  if (!navigator.mediaDevices?.getUserMedia) throw new Error(globalThis.isSecureContext === false ? INSECURE : "This browser can't record audio. Try Chrome, Edge or Safari.");
  let mic: MediaStream;
  try {
    // A permission prompt nobody answers never settles; give up after 20 s so the dialog doesn't sit on "Starting…".
    const ask = navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, ...(deviceId ? { deviceId: { exact: deviceId } } : {}) } });
    let late = false;
    const timeout = new Promise<never>((_, no) => setTimeout(() => ((late = true), no(Object.assign(new Error(MIC_TIMEOUT), { name: "MicTimeout" }))), 20_000));
    ask.then((s) => late && s.getTracks().forEach((t) => t.stop()), () => {});
    mic = await Promise.race([ask, timeout]);
  } catch (e) {
    const name = (e as DOMException)?.name;
    if (name === "MicTimeout") throw new Error(MIC_TIMEOUT);
    throw new Error(name === "NotFoundError" || name === "OverconstrainedError" ? NO_MIC : BLOCKED_MIC);
  }
  // Online calls record the microphone first; the call audio is added later with acquireCallAudio (never forced).
  const handle: CaptureHandle = {
    mode,
    mic,
    tab: null,
    stop() {
      mic.getTracks().forEach((t) => t.stop());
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
