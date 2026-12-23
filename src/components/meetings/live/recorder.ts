"use client";
/*
 * 7.3 MT-6/MT-7 live capture in the browser (spec Recording logic 1-6):
 * - Path A, live: an AudioWorklet turns each channel into 16 kHz mono PCM16 and sends ~100 ms binary frames
 *   ([channel byte] + samples) over the gateway socket (server/realtime.ts).
 * - Path B, safety copy: a MediaRecorder per channel writes 10-second pieces, each PUT to the chunks route with its
 *   sha256 and retried until the server answers with the same hash.
 * Recording time ("at") is wall time since the recording started minus pauses, the same sum the server keeps.
 * Never logs audio or transcript text.
 */
import { recordedMs } from "@/lib/meetings/transcript";
import { reportGap, streamToken } from "@/server/meeting-actions";
import { fitsLocalCap, keepAfterAck, mayDeleteLocal } from "@/lib/meetings/capture-rules";
import { realtimeBase, type CaptureHandle } from "./capture";
import { sendPiece } from "./chunk-upload";
import { deletePiece, dropIfAllSent, listPieces, putPiece, recordingLock, usedBytes } from "./safety-store";

export type Channel = "mic" | "tab";
export type SocketState = "connecting" | "live" | "reconnecting" | "refused" | "signedOut";
export type GatewaySegment = { id: string; channel: string; speakerLabel: string; startMs: number; endMs: number; text: string; edited: boolean; isSuppressed: boolean; source: string };
export type GatewayMessage =
  | { type: "hello"; role: "capture" | "watch" }
  | { type: "partial"; channel: Channel; text: string; startMs: number }
  | { type: "final"; channel: Channel; segments: GatewaySegment[] }
  | { type: "speaker"; label: string; attendeeId: string }
  | { type: "status"; channel?: Channel; state: "live" | "reconnecting" | "error" | "paused" | "stopped"; message?: string };

type SocketHandlers = { onMessage(m: GatewayMessage): void; onState(s: SocketState, message?: string): void; onOpen?(send: (d: string | ArrayBufferLike | Blob | ArrayBufferView) => void): void };

/**
 * The gateway socket with a fresh 60-second token per (re)connect and backoff 1, 2, 4, 8 then 10 s. A close the
 * gateway means (4403 not owner, 4404 no access, 4409 another window or not recording) is final. A sign-in that has
 * ended reads as "signedOut" (the recorder's owner stops the recording); a watcher keeps trying.
 */
export function connectGateway(meetingId: string, role: "capture" | "watch", h: SocketHandlers) {
  let ws: WebSocket | null = null;
  let closed = false;
  let tries = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const open = async () => {
    if (closed) return;
    h.onState(tries ? "reconnecting" : "connecting");
    const r = await streamToken(meetingId, role).catch(() => null);
    if (closed) return;
    if (!r?.ok) {
      if (r && !r.ok && r.code === "NOT_FOUND") return h.onState("refused", r.error);
      if (r && !r.ok && r.code === "SIGNED_OUT") {
        h.onState("signedOut");
        clearTimeout(timer);
        if (!closed) timer = setTimeout(open, 10_000);
        return;
      }
      return retry();
    }
    const base = r.data.url?.replace(/\/$/, "") || realtimeBase();
    const sock = new WebSocket(`${base}/rt/meetings/${meetingId}?token=${encodeURIComponent(r.data.token)}`);
    sock.binaryType = "arraybuffer";
    ws = sock;
    sock.onopen = () => {
      tries = 0;
      h.onState("live");
      h.onOpen?.((d) => sock.readyState === WebSocket.OPEN && sock.send(d));
    };
    sock.onmessage = (e) => {
      if (typeof e.data !== "string") return;
      try {
        h.onMessage(JSON.parse(e.data));
      } catch {
        /* not ours */
      }
    };
    sock.onclose = (e) => {
      if (ws === sock) ws = null;
      if (closed) return;
      if ([4403, 4404, 4409].includes(e.code)) return h.onState("refused", e.reason || "The live transcript isn't available.");
      retry();
    };
  };
  const retry = () => {
    h.onState("reconnecting");
    clearTimeout(timer);
    timer = setTimeout(open, [1000, 2000, 4000, 8000][tries++] ?? 10_000);
  };
  void open();
  return {
    send: (d: string | ArrayBufferLike | Blob | ArrayBufferView) => {
      if (ws?.readyState === WebSocket.OPEN) {
        ws.send(d);
        return true;
      }
      return false;
    },
    isOpen: () => ws?.readyState === WebSocket.OPEN,
    close: () => {
      closed = true;
      clearTimeout(timer);
      ws?.close(1000);
    },
  };
}

const WORKLET = `
class Pcm16 extends AudioWorkletProcessor {
  constructor() { super(); this.ratio = sampleRate / 16000; this.pos = 0; this.acc = 0; this.cnt = 0; this.buf = new Int16Array(1600); this.n = 0; this.sum = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      this.acc += ch[i]; this.cnt++; this.pos += 1;
      if (this.pos < this.ratio) continue;
      this.pos -= this.ratio;
      const s = Math.max(-1, Math.min(1, this.acc / this.cnt));
      this.acc = 0; this.cnt = 0;
      this.buf[this.n++] = s < 0 ? s * 0x8000 : s * 0x7fff;
      this.sum += s * s;
      if (this.n === 1600) {
        this.port.postMessage({ pcm: this.buf.buffer, rms: Math.sqrt(this.sum / 1600) }, [this.buf.buffer]);
        this.buf = new Int16Array(1600); this.n = 0; this.sum = 0;
      }
    }
    return true;
  }
}
registerProcessor("pbs-pcm16", Pcm16);`;

const RECORDER_TYPES = ["audio/webm;codecs=opus", "audio/mp4", "audio/webm", "audio/ogg;codecs=opus"];
const pieceType = () => RECORDER_TYPES.find((t) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(t)) ?? "";

/** `session`: the number of the first piece of this recorder start. */
type Piece = { channel: Channel; seq: number; session: number; startMs: number; durationMs: number; blob: Blob; stored: boolean };
type Pipe = { stream: MediaStream; source: MediaStreamAudioSourceNode; node: AudioWorkletNode; rec: MediaRecorder | null; pieceStart: number; lostAt: number | null };

export type RecorderEvents = {
  onLevel(channel: Channel, level: number): void;
  onMessage(m: GatewayMessage): void;
  onSocket(s: SocketState, message?: string): void;
  /** Safety-copy pieces not yet stored on the server. */
  onBacklog(n: number): void;
  /** The 500 MB local store is full: new pieces go to the server only. */
  onNoSpace?(): void;
  onTrackEnded(channel: Channel): void;
  /** Whether the screen wake lock is held (false: unsupported or refused), after each request. */
  onWake?(held: boolean): void;
};

export class LiveRecorder {
  private ctx: AudioContext | null = null;
  private sink: GainNode | null = null;
  private pipes: Partial<Record<Channel, Pipe>> = {};
  private seq: Record<Channel, number> = { mic: 0, tab: 0 };
  private queue: Piece[] = [];
  private uploading = false;
  private localBytes = 0;
  private sock: ReturnType<typeof connectGateway> | null = null;
  private ping: ReturnType<typeof setInterval> | undefined;
  private socketLostAt: number | null = null;
  private paused = false;
  private stopped = false;
  /** Held while recording, so another tab keeps this recording's first pieces (safety-store). */
  private unlock?: () => void;
  private locked?: Promise<unknown>;
  private wake: { release(): Promise<void> } | null = null;

  constructor(
    private meetingId: string,
    private recordingId: string,
    private handle: CaptureHandle,
    private clock: { startedAt: Date; pauses: { wall_start: string; wall_end?: string }[] },
    private ev: RecorderEvents,
    /** False: no frames to the gateway; the safety copy is transcribed after Stop. */
    private live = true,
  ) {}

  /** Recording time now: wall time since start minus pauses (matches the server's recordedMs). */
  now = () => recordedMs(this.clock.startedAt, new Date(), this.clock.pauses);

  async start(paused: boolean) {
    this.paused = paused;
    this.locked = navigator.locks?.request(recordingLock(this.recordingId), () => new Promise<void>((done) => (this.unlock = done))).catch(() => undefined);
    // Continue the safety copy's numbering after a reload on this device.
    try {
      const r = await fetch(`/api/meetings/recordings/${this.recordingId}/chunks`);
      if (r.ok) for (const s of ((await r.json()) as { seqs: { channel: string; seq: number }[] }).seqs) if (s.channel === "mic" || s.channel === "tab") this.seq[s.channel] = Math.max(this.seq[s.channel], s.seq + 1);
    } catch {
      /* offline: numbering from 0 only collides with nothing on a fresh recording */
    }
    // Pieces left on this device by an earlier window keep their numbers (they are what Recover recording sends).
    for (const p of await listPieces(this.recordingId)) this.seq[p.channel] = Math.max(this.seq[p.channel], p.seq + 1);
    this.localBytes = await usedBytes();
    this.ctx = new AudioContext();
    await this.ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([WORKLET], { type: "text/javascript" })));
    this.sink = this.ctx.createGain();
    this.sink.gain.value = 0; // the worklet must be pulled by the graph, but nothing is heard
    this.sink.connect(this.ctx.destination);
    this.attach("mic", this.handle.mic);
    if (this.handle.tab) this.attach("tab", this.handle.tab);
    this.sock = connectGateway(this.meetingId, "capture", {
      onMessage: this.ev.onMessage,
      onState: (s, m) => {
        if (s !== "live" && this.socketLostAt === null && !this.paused) this.socketLostAt = this.now();
        this.ev.onSocket(s, m);
      },
      onOpen: (send) => {
        const at = this.now();
        send(JSON.stringify({ type: "hello", at: { mic: at, tab: at } }));
        if (this.paused) send(JSON.stringify({ type: "pause" }));
        if (this.socketLostAt !== null && at - this.socketLostAt > 1000) for (const ch of this.channels()) void reportGap(this.recordingId, { channel: ch, startMs: this.socketLostAt, endMs: at, reason: "network" });
        this.socketLostAt = null;
      },
    });
    this.ping = setInterval(() => this.sock?.send(JSON.stringify({ type: "ping" })), 15_000);
    void this.lockScreen();
    document.addEventListener("visibilitychange", this.onVisible);
  }

  /** The microphone in use, for the device picker. */
  micDeviceId = () => this.pipes.mic?.stream.getAudioTracks()[0]?.getSettings().deviceId;

  channels = () => Object.keys(this.pipes) as Channel[];

  private attach(channel: Channel, stream: MediaStream) {
    const ctx = this.ctx!;
    const source = ctx.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(ctx, "pbs-pcm16");
    node.port.onmessage = (e: MessageEvent<{ pcm: ArrayBuffer; rms: number }>) => {
      this.ev.onLevel(channel, this.paused ? 0 : Math.min(1, e.data.rms * 4));
      if (this.paused || this.stopped || !this.live) return;
      const frame = new Uint8Array(e.data.pcm.byteLength + 1);
      frame[0] = channel === "mic" ? 0 : 1;
      frame.set(new Uint8Array(e.data.pcm), 1);
      this.sock?.send(frame); // while the socket is down the frames are dropped; the safety copy repairs the gap
    };
    source.connect(node);
    node.connect(this.sink!);
    const type = pieceType();
    let rec: MediaRecorder | null = null;
    try {
      rec = new MediaRecorder(new MediaStream(stream.getAudioTracks()), type ? { mimeType: type, audioBitsPerSecond: 32_000 } : undefined);
    } catch {
      rec = null; // no safety copy in this browser; the live path still works
    }
    const pipe: Pipe = { stream, source, node, rec, pieceStart: this.now(), lostAt: null };
    if (rec) {
      let session: number | undefined;
      rec.ondataavailable = (e) => {
        if (!e.data.size) return;
        const end = this.now();
        const seq = this.seq[channel]++;
        session ??= seq;
        void this.enqueue({ channel, seq, session, startMs: pipe.pieceStart, durationMs: Math.max(0, end - pipe.pieceStart), blob: e.data, stored: false });
        pipe.pieceStart = end;
      };
      rec.start(10_000);
      if (this.paused) rec.pause();
    }
    for (const t of stream.getAudioTracks())
      t.onended = () => {
        if (this.stopped || this.pipes[channel] !== pipe) return;
        pipe.lostAt = this.now();
        this.ev.onTrackEnded(channel);
      };
    this.pipes[channel] = pipe;
  }

  private detach(channel: Channel) {
    const p = this.pipes[channel];
    if (!p) return;
    if (p.rec && p.rec.state !== "inactive") p.rec.stop(); // the last piece arrives through ondataavailable
    p.source.disconnect();
    p.node.port.onmessage = null;
    p.node.disconnect();
    p.stream.getTracks().forEach((t) => t.stop());
    delete this.pipes[channel];
  }

  /** "Share again" / "Reconnect microphone": a new stream on the same recording; the lost stretch is a gap. */
  async reattach(channel: Channel, stream: MediaStream) {
    const lostAt = this.pipes[channel]?.lostAt ?? null;
    this.detach(channel);
    this.attach(channel, stream);
    const at = this.now();
    if (lostAt !== null && at - lostAt > 500) await reportGap(this.recordingId, { channel, startMs: lostAt, endMs: at, reason: channel === "tab" ? "tab_ended" : "mic_lost" });
  }

  pause() {
    if (this.paused) return;
    this.paused = true;
    this.clock.pauses = [...this.clock.pauses, { wall_start: new Date().toISOString() }];
    for (const p of Object.values(this.pipes)) if (p?.rec?.state === "recording") p.rec.pause();
    this.sock?.send(JSON.stringify({ type: "pause" }));
  }

  resume() {
    if (!this.paused) return;
    this.clock.pauses = this.clock.pauses.map((p) => (p.wall_end ? p : { ...p, wall_end: new Date().toISOString() }));
    this.paused = false;
    for (const p of Object.values(this.pipes)) if (p?.rec?.state === "paused") p.rec.resume();
    this.sock?.send(JSON.stringify({ type: "resume" }));
  }

  /** Flushes the last pieces (waits up to 8 s for them to upload), tells the gateway, and releases the devices.
   *  Pieces still unsent keep uploading; `allSent` resolves when they are in. */
  async stop() {
    if (this.stopped) return;
    this.sock?.send(JSON.stringify({ type: "stop" }));
    for (const ch of this.channels()) this.detach(ch);
    this.stopped = true;
    await new Promise((r) => setTimeout(r, 300)); // ondataavailable fires after stop()
    const until = Date.now() + 8000;
    while ((this.queue.length || this.uploading) && Date.now() < until) await new Promise((r) => setTimeout(r, 200));
    this.dispose();
    const allSent = new Promise<void>((done) => {
      const check = () => (this.queue.length || this.uploading ? setTimeout(check, 1000) : done());
      check();
    }).then(async () => { await this.locked; await dropIfAllSent(this.recordingId); }); // the recording is finished: its first pieces can go too
    return { unsent: this.queue.length, allSent };
  }

  /** Leaves without stopping the meeting (navigating away); the server's stale check ends it if nobody resumes. */
  dispose() {
    this.stopped = true;
    this.unlock?.();
    clearInterval(this.ping);
    for (const ch of this.channels()) this.detach(ch);
    this.sock?.close();
    this.handle.stop();
    void this.ctx?.close().catch(() => undefined);
    void this.wake?.release().catch(() => undefined);
    document.removeEventListener("visibilitychange", this.onVisible);
  }

  private onVisible = () => {
    if (document.visibilityState === "visible" && !this.stopped) void this.lockScreen();
  };

  private async lockScreen() {
    try {
      this.wake = await (navigator as Navigator & { wakeLock?: { request(t: "screen"): Promise<{ release(): Promise<void> }> } }).wakeLock?.request("screen") ?? null;
    } catch {
      this.wake = null; // not allowed or not supported
    }
    this.ev.onWake?.(this.wake !== null);
  }

  /** Written to IndexedDB first (up to the 500 MB cap), then sent; the local copy goes once the server confirms it. */
  private async enqueue(p: Piece) {
    if (fitsLocalCap(this.localBytes, p.blob.size)) {
      p.stored = await putPiece({ recordingId: this.recordingId, ...p });
      if (p.stored) this.localBytes += p.blob.size;
    } else this.ev.onNoSpace?.(); // ponytail: the piece waits in memory only; the server copy still follows
    this.queue.push(p);
    this.ev.onBacklog(this.queue.length);
    void this.drain();
  }

  private async drain() {
    if (this.uploading) return;
    this.uploading = true;
    let wait = 1000;
    while (this.queue.length) {
      const p = this.queue[0];
      const verdict = await sendPiece(this.recordingId, p);
      if (verdict !== "retry") {
        this.queue.shift(); // stored on the server, or refused (recording closed): retrying can't help
        // Refused pieces stay on this device: the only copy of that audio is never thrown away.
        if (p.stored && mayDeleteLocal(verdict)) {
          const { stored: _, ...piece } = p;
          if (keepAfterAck(p)) await putPiece({ recordingId: this.recordingId, ...piece, sent: true });
          else {
            await deletePiece({ recordingId: this.recordingId, channel: p.channel, seq: p.seq });
            this.localBytes -= p.blob.size;
          }
        }
        this.ev.onBacklog(this.queue.length);
        wait = 1000;
        continue;
      }
      await new Promise((r) => setTimeout(r, wait));
      wait = Math.min(wait * 2, 15_000);
    }
    this.uploading = false;
  }
}
