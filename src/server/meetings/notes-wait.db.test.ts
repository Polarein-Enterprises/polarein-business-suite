/*
 * Notes wait for the transcript as long as transcription is moving or queued behind another meeting, not for a fixed time.
 * A fake clock is passed to the job. Skipped without DATABASE_URL; run: pnpm exec tsx --env-file=.env --test <file>.
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { eq, sql } from "drizzle-orm";

const req = createRequire(`${process.cwd()}/src/server/x.ts`);
req.cache[req.resolve("server-only")] = { id: "server-only", filename: "server-only", loaded: true, exports: {} } as never;
const skip = !process.env.DATABASE_URL;
after(async () => {
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
});

const H = 3600_000;

test("notes wait follows the transcription, and says so when it stops moving", { skip, timeout: 60_000 }, async () => {
  const { db, schema } = await import("../db");
  const sum = await import("./summary");
  const { workspaces, users, pages, meetings, recordings, transcripts, meetingSummaries, meetingJobs } = schema;
  const tag = `zz-wait-${Date.now()}`;
  const [ws] = await db.insert(workspaces).values({ name: `ZZ ${tag}` }).returning();
  const [me] = await db.insert(users).values({ workspaceId: ws.id, email: `${tag}@example.com`, name: "ZZ", role: "owner" }).returning();
  const jobs: string[] = [];
  try {
    const make = async () => {
      const [p] = await db.insert(pages).values({ workspaceId: ws.id, ownerId: me.id, kind: "meeting", title: "ZZ wait", position: "a0", createdBy: me.id }).returning();
      await db.insert(meetings).values({ id: p.id, workspaceId: ws.id, ownerUserId: me.id, status: "processing", mode: "in_person", platform: "none", language: "en", heldAt: new Date() });
      const [r] = await db.insert(recordings).values({ meetingId: p.id, kind: "live_mic", channels: ["mic"] }).returning();
      await db.insert(transcripts).values({ meetingId: p.id, provider: "whisper", language: "en", status: "finalizing" });
      const [s] = await db.insert(meetingSummaries).values({ meetingId: p.id, status: "queued", trigger: "stop", versionNo: 1, language: "en", model: "zz", promptVersion: "zz", inputHash: "zz", noteKind: "general" }).returning();
      return { meetingId: p.id, recordingId: r.id, summaryId: s.id };
    };
    const job = async (recordingId: string, status: "queued" | "running", lockedAt: Date | null = null) => {
      const [j] = await db.insert(meetingJobs).values({ kind: "repair_gaps", payload: { recordingId }, status, lockedAt, runAt: new Date(Date.now() + 365 * 24 * H) }).returning();
      jobs.push(j.id);
      return j.id;
    };
    const waits = async (summaryId: string, hoursFromNow: number) => {
      try {
        await sum.runSummary(summaryId, 0, () => Date.now() + hoursFromNow * H);
        return false;
      } catch (e) {
        assert.ok(e instanceof sum.RetryLater, String(e));
        return true;
      }
    };
    const summary = async (id: string) => (await db.select().from(meetingSummaries).where(eq(meetingSummaries.id, id)))[0];
    const stalled = async (meetingId: string) => ((await db.select().from(transcripts).where(eq(transcripts.meetingId, meetingId)))[0].metrics as { stalled?: boolean }).stalled;

    const busy = await make();
    const other = await job(busy.recordingId, "running", new Date());
    const behind = await make();
    await job(behind.recordingId, "queued");
    assert.ok(await waits(behind.summaryId, 4), "queued behind a meeting that is being transcribed");
    // The running one still reports progress six hours on: both keep waiting.
    await db.execute(sql`update transcripts set updated_at = now() + interval '6 hours' where meeting_id = ${busy.meetingId}`);
    assert.ok(await waits(busy.summaryId, 8), "running, last progress 2 hours ago");
    assert.ok(await waits(behind.summaryId, 8), "the queue ahead is moving");
    // Nothing for more than the limit: the notes stop waiting and the meeting says why.
    assert.ok(!(await waits(busy.summaryId, 12)));
    assert.equal(await stalled(busy.meetingId), true);
    assert.match((await summary(busy.summaryId)).error ?? "", /transcript/i);

    // Behind nothing that runs (waiting for a retry): still coming, so wait.
    await db.delete(meetingJobs).where(eq(meetingJobs.id, other));
    assert.ok(await waits(behind.summaryId, 30), "only waiting its turn");
    // No transcription job at all: the old limit from the request.
    const lost = await make();
    assert.ok(await waits(lost.summaryId, 4));
    assert.ok(!(await waits(lost.summaryId, 6)));
    assert.equal(await stalled(lost.meetingId), true);
  } finally {
    for (const id of jobs) await db.delete(meetingJobs).where(eq(meetingJobs.id, id));
    await db.execute(sql`delete from notifications where workspace_id = ${ws.id}`);
    await db.execute(sql`delete from pages where workspace_id = ${ws.id}`);
    await db.delete(users).where(eq(users.id, me.id));
    await db.delete(workspaces).where(eq(workspaces.id, ws.id));
  }
});
