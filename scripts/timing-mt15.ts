/*
 * 7.3 MT-15 timing check, as far as it can be measured without a real speech engine or a Claude key.
 *   pnpm exec tsx --env-file=.env scripts/timing-mt15.ts
 * Needs Postgres and ffmpeg. Everything runs in a scratch workspace "ZZ mt15-…" that is deleted at the end.
 *
 * What it measures (and what it does not):
 *  1. LIVE WORDS ("words appear within 3 s"): audio is streamed in real time (100 ms frames) into the dev-fake speech
 *     session, and each finished line goes through the same save the realtime gateway uses (appendTranscriptSegments).
 *     Reported: how long that save takes after the engine hands the line over. This is the PBS part of the delay. The
 *     fake engine's own delay is scripted (first words after 1.5 s of audio), so it says nothing about Whisper.
 *  2. NOTES ("notes within 2 minutes"): Stop, then the job queue (finalize, summarize) with a local stand-in for the
 *     Claude API that answers at once. Reported: Stop to "notes ready" for 30 and 60 minute transcripts. This is the PBS
 *     part (queue, prompt building, parsing, saving, writing the notes page). The real model's time is NOT in it.
 * Never calls Anthropic or any other external service (the Claude URL is a local server on 127.0.0.1).
 */
import { purgeAuditLog } from "../src/server/test-support/purge-audit";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { eq, inArray, sql } from "drizzle-orm";

if (process.env.NODE_ENV === "production") throw new Error("Dev-fake speech is not allowed in production.");
const tmp = mkdtempSync(path.join(process.cwd(), "data-timing-"));
process.env.MEETINGS_DATA_DIR = tmp;
process.env.PBS_STT_FAKE = "1";
process.env.MEETINGS_LIVE_TRANSCRIPT = "1";
process.env.PBS_STT_POLL_MS = "200";
process.env.ANTHROPIC_API_KEY = "not-a-real-key";
process.env.COLLAB_SECRET ??= "y".repeat(40);
for (const k of ["SHERPA_SEGMENTATION_MODEL", "SHERPA_EMBEDDING_MODEL", "SHERPA_VAD_MODEL"]) delete process.env[k];

const { db, schema } = await import("../src/server/db");
const svc = await import("../src/server/meetings/service");
const { drain } = await import("../server/meetings-worker");
const { createFake } = await import("../server/stt/fake");
const { workspaces, users, recordings, meetingSummaries } = schema;

// A stand-in for the Claude Messages API: answers at once with a valid notes tool call.
const claude = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const j = JSON.parse(body);
    const tool = /Call the (\w+) tool/.exec(j.messages[0].content)?.[1] ?? "";
    const refs = [...String(j.system[1].text).matchAll(/\[(t\d+)\]/g)].map((m) => m[1]);
    const input = {
      title: "Daily sync",
      headlines: [{ heading: "The login bug is the main blocker", bullets: [{ text: "Priya owns the fix", segment_ids: refs.slice(0, 1) }] }],
      open_questions: [{ text: "Who tests the banner?", segment_ids: [] }],
      key_facts: [{ text: "The login key expired", segment_ids: refs.slice(0, 1) }],
      decisions: [{ text: "Ship v2 on Monday", segment_ids: refs.slice(1, 2) }],
      action_items: [{ text: "Fix the login bug", owner_name: null, due_text: "tomorrow", due_date: null, segment_ids: refs.slice(0, 1) }],
    };
    if (!j.stream) return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ content: [{ type: "tool_use", name: tool, input }], usage: { input_tokens: 100, output_tokens: 20 } }));
    const json = JSON.stringify(input);
    const ev = (type: string, d: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`;
    res.writeHead(200, { "content-type": "text/event-stream" }).end(
      ev("message_start", { message: { usage: { input_tokens: 100 } } }) + ev("content_block_start", { index: 0, content_block: { type: "tool_use", name: tool, input: {} } }) +
        ev("content_block_delta", { index: 0, delta: { type: "input_json_delta", partial_json: json } }) + ev("content_block_stop", { index: 0 }) + ev("message_delta", { usage: { output_tokens: 20 } }),
    );
  });
});
await new Promise<void>((r) => claude.listen(0, "127.0.0.1", r));
process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${(claude.address() as { port: number }).port}/v1/messages`;

// The collab server in miniature (as in the db tests), so writing the notes page is part of the measurement.
const { Server } = await import("@hocuspocus/server");
const Y = await import("yjs");
const collabPort = 19_000 + Math.floor(Math.random() * 500);
const collab = new Server({
  port: collabPort,
  address: "127.0.0.1",
  quiet: true,
  debounce: 50,
  async onLoadDocument({ documentName, document }) {
    const r = await db.execute<{ state: Buffer }>(sql`select state from page_docs where page_id = ${documentName}`);
    if (r[0]) Y.applyUpdate(document, new Uint8Array(r[0].state));
    return document;
  },
  async onStoreDocument({ documentName, document }) {
    const state = Buffer.from(Y.encodeStateAsUpdate(document));
    await db.execute(sql`insert into page_docs (page_id, state, updated_at) values (${documentName}, ${state}, now()) on conflict (page_id) do update set state = excluded.state`);
  },
});
await collab.listen();
process.env.NEXT_PUBLIC_COLLAB_URL = `ws://127.0.0.1:${collabPort}`;

const stats = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return { n: s.length, median: s[Math.floor(s.length / 2)], p95: s[Math.min(s.length - 1, Math.floor(s.length * 0.95))], max: s[s.length - 1] };
};
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const tag = `mt15-${Date.now()}`;
const [ws] = await db.insert(workspaces).values({ name: `ZZ ${tag}` }).returning();
process.env.MEETINGS_JOBS_WORKSPACE = ws.id;
try {
  const [owner] = await db.insert(users).values({ workspaceId: ws.id, email: `owner-${tag}@example.com`, name: "Owner", role: "owner" }).returning();
  const tone = path.join(tmp, "tone.ogg");
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=6", "-ac", "1", "-c:a", "libopus", tone]);
  const bytes = readFileSync(tone);
  const start = async (title: string) => {
    const { meetingId, recordingId } = await svc.startMeeting(owner, { mode: "in_person", language: "en", attendees: [], consent: true, title });
    const size = Math.ceil(bytes.length / 6);
    for (let i = 0; i < 6; i++) {
      const b = new Uint8Array(bytes.subarray(i * size, (i + 1) * size));
      await svc.uploadRecordingChunk(owner, recordingId!, { channel: "mic", seq: i, startMs: i * 1000, durationMs: 1000, mime: "audio/ogg", sha256: sha(b), bytes: b });
    }
    return { meetingId, recordingId: recordingId! };
  };

  // 1. Live words: real-time frames into the fake engine; each final goes through the gateway's save.
  {
    const { meetingId, recordingId } = await start("MT-15 live");
    const session = await createFake().openLiveSession({ language: "en", channel: "mic", speakers: false, profiles: [] } as never);
    const t0 = Date.now();
    let firstPartial: number | null = null;
    const saves: number[] = [];
    const pending: Promise<unknown>[] = [];
    session.onPartial(() => (firstPartial ??= Date.now() - t0));
    session.onFinal((segs) => {
      const handed = Date.now();
      pending.push(svc.appendTranscriptSegments(meetingId, recordingId, "mic", segs, "live", { mode: "in_person" }).then(() => saves.push(Date.now() - handed)));
    });
    const frames = 360; // 36 s of audio, 12 scripted lines
    for (let i = 0; i < frames; i++) {
      session.sendAudio(new Uint8Array(3200));
      await new Promise((r) => setTimeout(r, Math.max(0, t0 + (i + 1) * 100 - Date.now())));
    }
    await session.finish();
    await Promise.all(pending);
    const st = stats(saves);
    console.log(`LIVE  audio streamed ${((Date.now() - t0) / 1000).toFixed(1)} s in real time; first partial (scripted by the fake) at ${((firstPartial ?? 0) / 1000).toFixed(2)} s`);
    console.log(`LIVE  engine hand-over -> saved in the database: ${st.n} lines, median ${st.median} ms, p95 ${st.p95} ms, max ${st.max} ms`);
    await svc.stopMeeting(owner, meetingId);
    await drain();
  }

  // 2. Notes: Stop to "notes ready" for a 30 and a 60 minute transcript, Claude replaced by an instant local stand-in.
  for (const minutes of [30, 60]) {
    const { meetingId, recordingId } = await start(`MT-15 notes ${minutes} min`);
    const lines = minutes * 12; // one line every 5 s
    const text = (i: number) => `Speaker ${i % 3} line ${i}: we should check the payment gateway, the login bug and the banner for the client before Friday.`;
    for (let from = 0; from < lines; from += 120) {
      const segs = Array.from({ length: Math.min(120, lines - from) }, (_, k) => ({ startMs: (from + k) * 5000, endMs: (from + k) * 5000 + 4500, text: text(from + k), speaker: `speaker_${(from + k) % 3}` }));
      await svc.appendTranscriptSegments(meetingId, recordingId, "mic", segs, "live", { mode: "in_person" });
    }
    await db.update(recordings).set({ startedAt: new Date(Date.now() - minutes * 60_000) }).where(eq(recordings.id, recordingId));
    const t = Date.now();
    await svc.stopMeeting(owner, meetingId);
    const stopped = Date.now() - t;
    let ran = 0;
    for (let i = 0; i < 60; i++) {
      ran += await drain();
      const [s] = await db.select({ status: meetingSummaries.status }).from(meetingSummaries).where(eq(meetingSummaries.meetingId, meetingId));
      if (s?.status === "ready") break;
      await new Promise((r) => setTimeout(r, 200));
    }
    const [s] = await db.select({ status: meetingSummaries.status }).from(meetingSummaries).where(eq(meetingSummaries.meetingId, meetingId));
    console.log(`NOTES ${minutes} min (${lines} lines): Stop call ${stopped} ms; Stop -> notes ${s?.status} in ${((Date.now() - t) / 1000).toFixed(2)} s (${ran} jobs run)`);
  }
} finally {
  await collab.destroy();
  claude.close();
  const w = ws.id;
  await db.execute(sql`delete from meeting_jobs where payload->>'meetingId' in (select id::text from meetings where workspace_id = ${w})`);
  await db.execute(sql`delete from notifications where workspace_id = ${w}`);
  await purgeAuditLog(db, [w]);
  await db.execute(sql`delete from page_docs where page_id in (select id from pages where workspace_id = ${w})`);
  await db.execute(sql`delete from pages where workspace_id = ${w} and parent_id is not null`);
  await db.execute(sql`delete from pages where workspace_id = ${w}`);
  await db.execute(sql`delete from meeting_templates where workspace_id = ${w}`);
  const ids = (await db.select({ id: users.id }).from(users).where(eq(users.workspaceId, w))).map((u) => u.id);
  if (ids.length) await db.delete(users).where(inArray(users.id, ids));
  await db.delete(workspaces).where(eq(workspaces.id, w));
  rmSync(tmp, { recursive: true, force: true });
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
  process.exit(0);
}
