/*
 * 7.3: a live Stop with no real speech makes no AI call ("Too short to summarise"); a real transcript still does.
 * A local fake answers the model call; MEETINGS_JOBS_WORKSPACE keeps jobs of real meetings out. Run alone:
 * pnpm exec tsx --env-file=.env --test src/server/meetings/shortstop.db.test.ts
 */
import { purgeAuditLog } from "../test-support/purge-audit";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { eq, sql } from "drizzle-orm";

const skip = !process.env.DATABASE_URL;
const tmp = mkdtempSync(path.join(process.cwd(), "data-test-"));
process.env.MEETINGS_DATA_DIR = tmp;
process.env.COLLAB_SECRET ??= "y".repeat(40);
process.env.PBS_STT_FAKE = "1";
let calls = 0;
const fake = createServer((req, res) => {
  calls += 1;
  req.resume();
  res.writeHead(500).end("{}");
});
after(async () => {
  fake.close();
  rmSync(tmp, { recursive: true, force: true });
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
});

test("stop with no speech makes no AI call; real speech still does", { skip, timeout: 60_000 }, async () => {
  const { db, schema } = await import("../db");
  const svc = await import("./service");
  const sum = await import("./summary");
  const { workspaces, users, meetings, recordingChunks, transcripts, transcriptSegments, meetingSummaries } = schema;
  fake.listen(0);
  await new Promise((r) => fake.once("listening", r));
  process.env.ANTHROPIC_API_KEY = "test-key";
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${(fake.address() as { port: number }).port}/v1/messages`;
  const [ws] = await db.insert(workspaces).values({ name: `ZZ zz-short-${Date.now()}` }).returning();
  process.env.MEETINGS_JOBS_WORKSPACE = ws.id;
  try {
    const [owner] = await db.insert(users).values({ workspaceId: ws.id, email: `o-${ws.id.slice(0, 6)}@example.com`, name: "Owner", role: "member" }).returning();
    const run = async (title: string, speech: string | null) => {
      const r = await svc.startMeeting(owner, { language: "en", attendees: [], consent: true, mode: "in_person", title });
      await db.insert(recordingChunks).values({ recordingId: r.recordingId!, channel: "mic", seq: 0, startMs: 0, durationMs: 1000, mime: "audio/webm", sizeBytes: 1, sha256: "x", storageKey: "zz/none" });
      if (speech) {
        const [t] = await db.select().from(transcripts).where(eq(transcripts.meetingId, r.meetingId));
        await db.insert(transcriptSegments).values({ transcriptId: t.id, recordingId: r.recordingId!, channel: "mic", speakerLabel: "mic_1", startMs: 0, endMs: 60_000, text: speech });
      }
      await svc.stopMeeting(owner, r.meetingId);
      await db.update(transcripts).set({ status: "ready" }).where(eq(transcripts.meetingId, r.meetingId));
      const [s] = await db.select().from(meetingSummaries).where(eq(meetingSummaries.meetingId, r.meetingId));
      if (s) await sum.runSummary(s.id, 0).catch(() => undefined);
      return r.meetingId;
    };
    const quiet = await run("ZZ short quiet", null);
    assert.equal(calls, 0);
    const [qm] = await db.select().from(meetings).where(eq(meetings.id, quiet));
    assert.equal(qm.summaryStatus, "none");
    const loud = await run("ZZ short real", "We agreed to ship the release on Friday and Bob will write the notes for the team.");
    assert.ok(calls >= 1, "a real transcript reaches the model");
    assert.ok(loud);
  } finally {
    const w = ws.id;
    await db.execute(sql`delete from meeting_jobs where payload->>'recordingId' in (select r.id::text from recordings r join meetings m on m.id = r.meeting_id where m.workspace_id = ${w}) or payload->>'meetingId' in (select id::text from meetings where workspace_id = ${w}) or payload->>'summaryId' in (select s.id::text from meeting_summaries s join meetings m on m.id = s.meeting_id where m.workspace_id = ${w})`);
    await db.execute(sql`delete from notifications where workspace_id = ${w}`);
    await purgeAuditLog(db, [w]);
    await db.execute(sql`delete from meeting_action_items where meeting_id in (select id from meetings where workspace_id = ${w})`);
    await db.execute(sql`delete from pages where workspace_id = ${w} and parent_id is not null`);
    await db.execute(sql`delete from pages where workspace_id = ${w}`);
    await db.execute(sql`delete from users where workspace_id = ${w}`);
    await db.delete(workspaces).where(eq(workspaces.id, w));
  }
});
