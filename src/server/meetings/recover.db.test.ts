/*
 * 7.3 MT-16 recoverInterruptedMeeting: the browser re-sends its saved pieces (idempotent per channel and number), then the
 * meeting a closed tab left live is closed once. Throwaway workspace, no Claude, no real audio processing.
 * Run: MEETINGS_JOBS_WORKSPACE=none pnpm exec tsx --env-file=.env --test src/server/meetings/recover.db.test.ts
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { eq } from "drizzle-orm";

const skip = !process.env.DATABASE_URL;
const tmp = mkdtempSync(path.join(process.cwd(), "data-test-"));
process.env.MEETINGS_DATA_DIR = tmp;
process.env.PBS_STT_FAKE = "1";
process.env.COLLAB_SECRET ??= "y".repeat(40);
process.env.MEETINGS_JOBS_WORKSPACE ??= "00000000-0000-0000-0000-000000000000"; // no real meeting's jobs are drained

after(async () => {
  rmSync(tmp, { recursive: true, force: true });
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
});

test("recoverInterruptedMeeting is idempotent", { skip, timeout: 60_000 }, async () => {
  const { db, schema } = await import("../db");
  const svc = await import("./service");
  const { workspaces, pages, users, meetings, recordings, recordingChunks } = schema;
  const [ws] = await db.insert(workspaces).values({ name: `ZZ zz-recover-${Date.now()}` }).returning();
  try {
    const [owner] = await db.insert(users).values({ workspaceId: ws.id, email: `owner-${ws.id.slice(0, 6)}@example.com`, name: "Owner", role: "member" }).returning();
    const m = await svc.startMeeting(owner, { language: "en", attendees: [], consent: true, mode: "in_person", title: "ZZ recover" });
    const [rec] = await db.select().from(recordings).where(eq(recordings.meetingId, m.meetingId));
    const piece = (seq: number) => {
      const bytes = new Uint8Array([seq + 1, 2, 3]);
      return { channel: "mic", seq, startMs: seq * 10_000, durationMs: 10_000, mime: "audio/webm", sha256: createHash("sha256").update(bytes).digest("hex"), bytes };
    };
    // The saved pieces 0 and 1 are sent; piece 1 is sent twice (a retry after a lost answer).
    assert.equal((await svc.uploadRecordingChunk(owner, rec.id, piece(0))).duplicate, false);
    assert.equal((await svc.uploadRecordingChunk(owner, rec.id, piece(1))).duplicate, false);
    assert.equal((await svc.uploadRecordingChunk(owner, rec.id, piece(1))).duplicate, true);
    assert.equal((await db.select().from(recordingChunks).where(eq(recordingChunks.recordingId, rec.id))).length, 2);

    const first = await svc.recoverInterruptedMeeting(owner, m.meetingId);
    assert.deepEqual(first, { stoppedNow: true, stored: 2 });
    const [after1] = await db.select().from(meetings).where(eq(meetings.id, m.meetingId));
    assert.equal(after1.status, "processing");

    // A second Recover, and the pieces sent again, change nothing.
    assert.deepEqual(await svc.recoverInterruptedMeeting(owner, m.meetingId), { stoppedNow: false, stored: 2 });
    assert.equal((await svc.uploadRecordingChunk(owner, rec.id, piece(0))).duplicate, true);
    assert.equal((await db.select().from(recordingChunks).where(eq(recordingChunks.recordingId, rec.id))).length, 2);
    const [after2] = await db.select().from(meetings).where(eq(meetings.id, m.meetingId));
    assert.equal(after2.status, "processing");
    assert.equal(after2.endedAt?.getTime(), after1.endedAt?.getTime());
  } finally {
    await db.delete(pages).where(eq(pages.workspaceId, ws.id)).catch(() => undefined);
    await db.delete(workspaces).where(eq(workspaces.id, ws.id)).catch(() => undefined);
  }
});
