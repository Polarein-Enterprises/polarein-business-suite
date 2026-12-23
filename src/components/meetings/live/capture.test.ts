import assert from "node:assert/strict";
import { test } from "node:test";
import { acquireCallAudio, acquireCapture, BLOCKED_MIC, CALL_CANCELLED, CALL_NO_AUDIO } from "./capture";

const track = (kind: "audio" | "video") => ({ kind, stopped: false, stop() { this.stopped = true; } });
const stream = (tracks: ReturnType<typeof track>[]) => ({ getTracks: () => tracks, getAudioTracks: () => tracks.filter((t) => t.kind === "audio"), getVideoTracks: () => tracks.filter((t) => t.kind === "video") });
const stub = (m: Record<string, unknown>) => {
  Object.defineProperty(globalThis, "navigator", { value: { mediaDevices: m }, configurable: true });
  (globalThis as { MediaStream?: unknown }).MediaStream = class { constructor(public t: unknown[]) {} getTracks() { return this.t; } getAudioTracks() { return this.t; } };
};

test("picker cancelled: a short message, nothing thrown at the meeting", async () => {
  stub({ getDisplayMedia: () => Promise.reject(Object.assign(new Error("x"), { name: "NotAllowedError" })) });
  await assert.rejects(acquireCallAudio(), { message: CALL_CANCELLED });
});

test("a share without sound (Entire screen or Window) is refused and its tracks stopped", async () => {
  const v = track("video");
  stub({ getDisplayMedia: () => Promise.resolve(stream([v])) });
  await assert.rejects(acquireCallAudio(), { message: CALL_NO_AUDIO });
  assert.equal(v.stopped, true);
});

test("a tab share keeps only its audio; the video track is stopped at once", async () => {
  const v = track("video");
  const a = track("audio");
  stub({ getDisplayMedia: () => Promise.resolve(stream([v, a])) });
  const s = await acquireCallAudio();
  assert.equal(v.stopped, true);
  assert.deepEqual(s.getAudioTracks(), [a]);
});

test("online capture asks for the microphone only (no picker); a denied microphone is a clear error", async () => {
  let picker = 0;
  const mic = track("audio");
  stub({ getUserMedia: () => Promise.resolve(stream([mic])), getDisplayMedia: () => (picker++, Promise.reject(new Error("no"))) });
  const h = await acquireCapture("online");
  assert.equal(picker, 0);
  assert.equal(h.tab, null);
  h.stop();
  assert.equal(mic.stopped, true);
  stub({ getUserMedia: () => Promise.reject(Object.assign(new Error("x"), { name: "NotAllowedError" })) });
  await assert.rejects(acquireCapture("online"), { message: BLOCKED_MIC });
});

test("over plain http the microphone message says to use https, not another browser", async () => {
  const was = Object.getOwnPropertyDescriptor(globalThis, "navigator")!;
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: {} });
  try {
    Object.assign(globalThis, { isSecureContext: false });
    await assert.rejects(acquireCapture("online"), /https/);
    Object.assign(globalThis, { isSecureContext: true });
    await assert.rejects(acquireCapture("online"), /This browser can't record/);
  } finally {
    Object.defineProperty(globalThis, "navigator", was);
    delete (globalThis as { isSecureContext?: boolean }).isSecureContext;
  }
});
