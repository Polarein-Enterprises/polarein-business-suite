/*
 * PBS-7.3 realtime gateway (spec Script architecture, Live logic 1-10): a WebSocket server inside the collab process
 * on REALTIME_PORT (default 1235), path /rt/meetings/<id>?token=<stream token>.
 * - Auth: the short-lived stream token the Next app signs after its access check (src/lib/meetings/rt-token.ts);
 *   the gateway re-checks access and, for capture, that the person owns the meeting, it is recording or paused and
 *   nobody else is capturing it. A capture token works once.
 * - Capture: binary frames are [channel byte (0 mic, 1 tab)] + 16 kHz mono PCM16LE (~100 ms). JSON messages:
 *   {type:"hello", at:{mic:ms, tab:ms}} gives each channel's recording time at the first frame after (re)connecting;
 *   {type:"ping"} is the heartbeat; {type:"pause"} / {type:"resume"} / {type:"stop"} flush or reopen the speech
 *   sessions (the browser also calls the server action that changes the meeting's status).
 * - Each capture channel has its own provider session; partial text goes to every watcher and is never saved; finals
 *   are saved through appendTranscriptSegments, then sent with their ids. Provider errors marked retryable reconnect
 *   after 0.5, 1, 2, 4 s then every 5 s; frames are held up to 60 s meanwhile and replayed.
 * The provider key never reaches the browser. Never logs audio or transcript text.
 */
import { createServer, type IncomingMessage } from "node:http";
import { eq, sql } from "drizzle-orm";
import { WebSocketServer, type WebSocket } from "ws";
import { Sentry } from "./sentry";
import { verifyStreamToken } from "../src/lib/meetings/rt-token";
import { liveTranscriptOn, silenceGap } from "../src/lib/meetings/capture-rules";
import { db, schema } from "../src/server/db";
import { meetingAccess } from "../src/server/meetings/core";
import { getSpeechProvider, type ProviderId } from "../src/server/meetings/providers";
import { attendeeProfiles, nameSpeaker } from "../src/server/meetings/jobs";
import { appendTranscriptSegments, heartbeatMeeting, reportCaptureGap } from "../src/server/meetings/service";
import type { LiveSession, SttSegment } from "./stt";
import { SESSION_ENDED, SESSION_ENDED_CODE } from "../src/lib/session-end";
import { endedSessions } from "./session-recheck";
import { closedByDeletion } from "../src/server/org-lifecycle";

type Channel = "mic" | "tab";
const CHANNELS: Channel[] = ["mic", "tab"];
const BYTES_PER_MS = 32; // 16 kHz × 2 bytes
const HOLD_MS = 60_000;
const BACKOFF = [500, 1000, 2000, 4000];

type ChannelState = {
  session: LiveSession | null;
  opening: Promise<void> | null;
  /** Recording time (ms) of the next frame. */
  atMs: number;
  /** Recording time at which the current provider session started (its segments are relative to it). */
  sessionBase: number;
  held: Uint8Array[];
  heldMs: number;
  tries: number;
  /** [recording ms, wall ms] marks, for the live-text delay. */
  marks: [number, number][];
  closing: boolean;
  /** Wall time of the last frame (null: none since the start, a resume or a reconnect) and whether a 5 s silence gap is already recorded. */
  lastWall: number | null;
  silent: boolean;
};
type Room = { workspaceId: string; meetingId: string; recordingId: string; mode: string; language: "en" | "hi" | "hinglish"; provider: ProviderId; watchers: Set<WebSocket>; capture: WebSocket | null; channels: Partial<Record<Channel, ChannelState>> };
const rooms = new Map<string, Room>();
const usedTokens = new Map<string, number>();
/** 7.6 AC-15: who is behind each open socket, for the 60 s recheck. */
const who = new Map<WebSocket, { userId: string; meetingId: string; session?: string }>();

const send = (ws: WebSocket, msg: unknown) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(msg));
const broadcast = (room: Room, msg: unknown) => room.watchers.forEach((w) => send(w, msg));

async function loadRoom(meetingId: string): Promise<Room | null> {
  const existing = rooms.get(meetingId);
  if (existing) return existing;
  const [m] = await db.select().from(schema.meetings).where(eq(schema.meetings.id, meetingId));
  const [t] = await db.select().from(schema.transcripts).where(eq(schema.transcripts.meetingId, meetingId));
  const recs = await db.select().from(schema.recordings).where(eq(schema.recordings.meetingId, meetingId));
  const rec = recs.find((r) => r.kind !== "upload");
  if (!m || !t || !rec) return null;
  const room: Room = { workspaceId: m.workspaceId, meetingId, recordingId: rec.id, mode: m.mode, language: m.language, provider: t.provider as ProviderId, watchers: new Set(), capture: null, channels: {} };
  rooms.set(meetingId, room);
  return room;
}

function delayFor(st: ChannelState, endMs: number) {
  const mark = st.marks.find(([at]) => at >= endMs) ?? st.marks.at(-1);
  return mark ? Math.max(0, Date.now() - mark[1]) : undefined;
}

async function openSession(room: Room, ch: Channel, st: ChannelState) {
  if (st.session || st.opening || st.closing) return st.opening ?? undefined;
  st.opening = (async () => {
    try {
      // The language may have changed from the top bar since the last session.
      const [m] = await db.select({ language: schema.meetings.language }).from(schema.meetings).where(eq(schema.meetings.id, room.meetingId));
      if (m) room.language = m.language;
      // The channel that carries several voices gets live speaker labels (the meeting tab online, the room mic in person);
      // invited people with a voice profile are named as soon as their voice is recognised.
      const speakers = room.mode === "online" ? ch === "tab" : ch === "mic";
      const profiles = speakers ? await attendeeProfiles(room.meetingId).catch(() => []) : [];
      const session = await (await getSpeechProvider(room.workspaceId, room.provider)).openLiveSession({ language: room.language, channel: ch, speakers, profiles });
      session.onSpeakerMatch?.((label, attendeeId) => void nameSpeaker(room.meetingId, attendeeId, label).then((set) => set && broadcast(room, { type: "speaker", label, attendeeId })).catch(() => undefined));
      st.session = session;
      st.sessionBase = st.atMs - st.heldMs;
      st.tries = 0;
      const base = st.sessionBase;
      session.onPartial((text, startMs) => broadcast(room, { type: "partial", channel: ch, text, startMs: base + startMs }));
      session.onFinal((segs: SttSegment[]) => void saveFinals(room, ch, st, segs, base));
      session.onError((e) => {
        broadcast(room, { type: "status", channel: ch, state: e.retryable ? "reconnecting" : "error", message: e.retryable ? "Reconnecting to the speech service…" : "The speech service stopped. The audio is still being saved." });
        if (st.session === session) st.session = null;
        session.close();
        if (e.retryable && !st.closing) retry(room, ch, st);
      });
      session.onClose(({ clean }) => {
        if (st.session === session) st.session = null;
        if (!clean && !st.closing) retry(room, ch, st);
      });
      broadcast(room, { type: "status", channel: ch, state: "live" });
      for (const f of st.held.splice(0)) session.sendAudio(f);
      st.heldMs = 0;
    } catch (e) {
      const retryable = (e as { retryable?: boolean }).retryable !== false;
      broadcast(room, { type: "status", channel: ch, state: retryable ? "reconnecting" : "error", message: retryable ? "Reconnecting to the speech service…" : "The speech service isn't available. The audio is still being saved." });
      if (retryable) retry(room, ch, st);
    } finally {
      st.opening = null;
    }
  })();
  return st.opening;
}

function retry(room: Room, ch: Channel, st: ChannelState) {
  const wait = BACKOFF[st.tries] ?? 5000;
  st.tries++;
  void db
    .execute(sql`update transcripts set metrics = jsonb_set(metrics, '{reconnects}', to_jsonb(coalesce((metrics->>'reconnects')::int, 0) + 1)) where meeting_id = ${room.meetingId}`)
    .catch(() => undefined);
  setTimeout(() => {
    if (room.capture && !st.closing) void openSession(room, ch, st);
  }, wait);
}

async function saveFinals(room: Room, ch: Channel, st: ChannelState, segs: SttSegment[], base: number) {
  try {
    const delays = segs.map((s) => delayFor(st, base + s.endMs)).filter((d): d is number => d !== undefined);
    const saved = await appendTranscriptSegments(room.meetingId, room.recordingId, ch, segs, "live", { mode: room.mode, offsetMs: base, delays });
    if (saved.length)
      broadcast(room, {
        type: "final",
        channel: ch,
        segments: saved.map((s) => ({ id: s.id, channel: s.channel, speakerLabel: s.speakerLabel, startMs: s.startMs, endMs: s.endMs, text: s.text, edited: false, isSuppressed: s.isSuppressed, source: s.source })),
      });
    const p95 = delays.length ? Math.max(...delays) : 0;
    if (p95 > 3000) console.warn(`[realtime] meeting ${room.meetingId} ${ch}: live text delay ${p95} ms`);
  } catch (e) {
    console.error("[realtime] saving segments failed", (e as Error).message);
  }
}

function channelState(room: Room, ch: Channel): ChannelState {
  return (room.channels[ch] ??= { session: null, opening: null, atMs: 0, sessionBase: 0, held: [], heldMs: 0, tries: 0, marks: [], closing: false, lastWall: null, silent: false });
}

function onFrame(room: Room, data: Buffer) {
  if (!liveTranscriptOn()) return; // transcribed after Stop from the safety copy (jobs.ts finalizeRecording)
  const ch = CHANNELS[data[0]];
  if (!ch) return;
  const pcm = new Uint8Array(data.buffer, data.byteOffset + 1, data.byteLength - 1);
  const st = channelState(room, ch);
  if (st.closing) return;
  const now = Date.now();
  if (st.silent && st.lastWall !== null) {
    const g = silenceGap(st.lastWall, st.atMs, now);
    if (g) void reportCaptureGap(null, room.recordingId, { channel: ch, ...g, reason: "network" }).catch(() => undefined);
  }
  st.silent = false;
  st.lastWall = now;
  st.atMs += pcm.byteLength / BYTES_PER_MS;
  st.marks.push([st.atMs, Date.now()]);
  if (st.marks.length > 600) st.marks.splice(0, st.marks.length - 600);
  if (st.session) st.session.sendAudio(pcm);
  else {
    st.held.push(new Uint8Array(pcm));
    st.heldMs += pcm.byteLength / BYTES_PER_MS;
    while (st.heldMs > HOLD_MS) st.heldMs -= (st.held.shift()?.byteLength ?? 0) / BYTES_PER_MS; // beyond 60 s: a gap the safety copy repairs
    void openSession(room, ch, st);
  }
}

/** Flushes and closes every provider session of the room (pause, stop, capture gone). */
async function flush(room: Room) {
  await Promise.all(
    Object.values(room.channels).map(async (st) => {
      if (!st) return;
      st.closing = true;
      await st.opening?.catch(() => undefined);
      const s = st.session;
      st.session = null;
      st.held = [];
      st.heldMs = 0;
      if (s) await Promise.race([s.finish().catch(() => s.close()), new Promise((r) => setTimeout(r, 20_000))]);
    }),
  );
}

function reopen(room: Room) {
  for (const st of Object.values(room.channels)) if (st) (st.closing = false, (st.lastWall = null), (st.silent = false));
}

/** 7.6 AC-15: every 60 s a socket whose person was removed, deactivated or lost the meeting is closed (the stream token is checked only at connect). A database error keeps it. */
export async function recheckSockets() {
  const seen = new Map<string, boolean>();
  // R33-2: a socket of an ended session closes with a code the recorder retries, so a renewed sign-in reconnects.
  const ended = await endedSessions(db.$client, [...new Set([...who.values()].flatMap((w) => (w.session ? [w.session] : [])))]).catch(() => new Set<string>());
  for (const [ws, w] of [...who]) {
    if (w.session && ended.has(w.session)) {
      ws.close(SESSION_ENDED_CODE, SESSION_ENDED);
      continue;
    }
    const key = `${w.userId}:${w.meetingId}`;
    if (!seen.has(key)) {
      seen.set(key, true);
      try {
        const [user] = await db.select().from(schema.users).where(eq(schema.users.id, w.userId));
        const access = user && user.active && !user.removedAt && !(await closedByDeletion(user.workspaceId, user.role)) ? await meetingAccess(user, w.meetingId) : null;
        seen.set(key, !!access && access.scope.transcript);
      } catch {
        seen.set(key, true);
      }
    }
    if (!seen.get(key)) ws.close(4403, "Your access was removed.");
  }
}

/** Spec Recording logic 4: no frames for 5 s on a channel that was sending is a gap (the safety copy fills it after Stop). */
function checkSilence() {
  const now = Date.now();
  for (const room of rooms.values()) {
    if (!room.capture || room.capture.readyState !== room.capture.OPEN) continue;
    for (const [ch, st] of Object.entries(room.channels) as [Channel, ChannelState][]) {
      if (!st || st.closing || st.silent || st.lastWall === null) continue;
      const g = silenceGap(st.lastWall, st.atMs, now);
      if (!g) continue;
      st.silent = true;
      void reportCaptureGap(null, room.recordingId, { channel: ch, ...g, reason: "network" }).catch(() => undefined);
    }
  }
}

async function onConnection(ws: WebSocket, req: IncomingMessage) {
  const url = new URL(req.url ?? "/", "http://rt");
  const meetingId = /^\/rt\/meetings\/([0-9a-f-]{36})$/.exec(url.pathname)?.[1];
  const token = url.searchParams.get("token");
  const claims = meetingId ? verifyStreamToken(token, meetingId) : null;
  if (!meetingId || !claims || !token) return ws.close(4401, "Not allowed");
  const [user] = await db.select().from(schema.users).where(eq(schema.users.id, claims.userId));
  const access = user && user.active && !user.removedAt ? await meetingAccess(user, meetingId) : null;
  if (!access || !access.scope.transcript) return ws.close(4404, "Not found");
  const room = await loadRoom(meetingId);
  if (!room) return ws.close(4404, "This meeting has no live transcript");
  let capture = false;
  if (claims.role === "capture") {
    if (usedTokens.has(token)) return ws.close(4401, "Token already used");
    usedTokens.set(token, claims.exp);
    if (!access.isOwner) return ws.close(4403, "Only the person recording sends audio");
    if (access.meeting.status !== "recording" && access.meeting.status !== "paused") return ws.close(4409, "This meeting isn't recording");
    if (room.capture && room.capture.readyState === room.capture.OPEN) return ws.close(4409, "This meeting is already being recorded in another window");
    room.capture = ws;
    capture = true;
    reopen(room);
  }
  room.watchers.add(ws);
  who.set(ws, { userId: claims.userId, meetingId, session: claims.session });
  send(ws, { type: "hello", role: capture ? "capture" : "watch" });
  ws.on("message", (data, isBinary) => {
    if (!capture) return;
    if (isBinary) return onFrame(room, data as Buffer);
    let msg: { type?: string; at?: Partial<Record<Channel, number>> };
    try {
      msg = JSON.parse(String(data));
    } catch {
      return;
    }
    if (msg.type === "hello" && msg.at)
      for (const ch of CHANNELS) {
        const at = msg.at[ch];
        if (typeof at !== "number" || !Number.isFinite(at)) continue;
        const st = channelState(room, ch);
        // After a reconnect the old session's times no longer line up: start a new one at the browser's time.
        if (st.session && Math.abs(st.atMs - at) > 1000) {
          const old = st.session;
          st.session = null;
          void old.finish().catch(() => old.close());
        }
        st.atMs = at;
        st.lastWall = null; // the browser reports its own gap for a dropped link
        st.silent = false;
      }
    else if (msg.type === "ping") void heartbeatMeeting(room.meetingId);
    else if (msg.type === "pause" || msg.type === "stop") void flush(room).then(() => broadcast(room, { type: "status", state: msg.type === "pause" ? "paused" : "stopped" }));
    else if (msg.type === "resume") reopen(room);
  });
  ws.on("close", () => {
    who.delete(ws);
    room.watchers.delete(ws);
    if (capture && room.capture === ws) {
      room.capture = null;
      void flush(room);
    }
    if (!room.watchers.size && !room.capture) rooms.delete(meetingId);
  });
  ws.on("error", () => undefined);
}

export function startRealtime(port = Number(process.env.REALTIME_PORT ?? 1235), host = process.env.COLLAB_HOST ?? "127.0.0.1") {
  // /rt/health: the container's health check (the collab process answers, so its event loop is alive).
  const server = createServer((req, res) => res.writeHead(req.url === "/rt/health" ? 200 : 404).end());
  const wss = new WebSocketServer({ server, maxPayload: 1 << 20 });
  wss.on("connection", (ws, req) => void onConnection(ws, req).catch((e) => (Sentry.captureException(e, { tags: { service: "realtime" } }), ws.close(1011, "Server error"))));
  setInterval(checkSilence, 1000).unref();
  setInterval(() => void recheckSockets().catch(() => undefined), 60_000).unref();
  setInterval(() => {
    const now = Date.now();
    for (const [t, exp] of usedTokens) if (exp < now) usedTokens.delete(t);
  }, 60_000).unref();
  server.listen(port, host, () => console.log(`realtime listening on ws://${host}:${port}/rt/meetings/:id`));
  return server;
}
