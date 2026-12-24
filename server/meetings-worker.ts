/*
 * PBS-7.3 meetings worker: runs meeting_jobs inside the collab process (started from server/collab.ts), like
 * server/recurrence.ts. Claims due jobs with FOR UPDATE SKIP LOCKED (safe with two processes), runs up to 7 at once
 * (of which one transcription: the engine holds one model and takes one recording at a time), a lane taking the next
 * job as soon as it is free, so a long transcription holds up nothing else,
 * and schedules the periodic ones: the stale check every minute, audio reminders hourly (they only act on dates
 * that are due and repeat per the reminder interval), the Trash purge daily, the Polarein Notetaker scheduler every 15 s (MT-23).
 * While a meeting is recorded, what is there already is transcribed in the background (transcribe_ahead, always after finished meetings).
 * A handler throws RetryLater to run again later; any other error counts a try (1, 5, 15 minutes; failed after 3).
 * A "running" job whose process has not said so for three minutes is queued again; a worker that is alone does it at its
 * start for all of them. More workers can run beside this one (server/worker.ts, docs/meetings/SCALING.md).
 */
import { sql } from "drizzle-orm";
import { db } from "../src/server/db";
import { enqueue } from "../src/server/meetings/core";
import { RetryLater } from "../src/server/meetings/summary";
import { rlsOn, withWorkspace } from "../src/server/db/tenant";
import { clearWorkDir } from "./stt/whisper";

type Job = { id: string; kind: string; payload: Record<string, unknown>; attempts: number };
const count = (v: string | undefined, or: number) => (v?.trim() && Number(v) >= 0 ? Math.floor(Number(v)) : or);
/** Recordings this process transcribes at once. One, unless the engine runs elsewhere (WHISPER_SERVER_URL); 0 leaves them all to other workers. */
const TRANSCRIBE_AT_ONCE = count(process.env.MEETINGS_TRANSCRIBE_AT_ONCE, 1);
/** The rest (joining sound, notes) mostly waits for ffmpeg and Claude: meetings that end on the same hour shouldn't queue for it. */
const CONCURRENCY = count(process.env.MEETINGS_JOBS_AT_ONCE, 6) + TRANSCRIBE_AT_ONCE;
const BACKOFF = [60_000, 300_000, 900_000];
/** Every worker says every half minute which jobs it is on (updated_at). A running job nobody spoke for this long lost its process. */
const BEAT_MS = 30_000;
const LOST_AFTER_S = 180;

async function handle(job: Job) {
  const p = job.payload as Record<string, string & number>;
  const jobs = await import("../src/server/meetings/jobs");
  const summary = await import("../src/server/meetings/summary");
  const admin = await import("../src/server/meetings/admin");
  switch (job.kind) {
    case "finalize":
      return jobs.finalizeRecording(p.recordingId);
    case "repair_gaps":
      return jobs.repairGaps(p.recordingId, job.attempts);
    case "transcribe_ahead":
      return jobs.transcribeAheadOf(p.recordingId);
    case "transcribe_upload":
      return jobs.transcribeUploadedRecording(p.recordingId, job.attempts);
    case "summarize":
      return summary.runSummary(p.summaryId, job.attempts);
    case "enhance":
      return summary.runEnhance(p.meetingId, p.userId, Number(p.requestedAt) || 0, job.attempts);
    case "stale_check":
      return jobs.staleMeetingCheck();
    case "audio_reminders":
      return admin.queueAudioReminders();
    case "remove_audio":
      return admin.removeAudioFiles(p.recordingId);
    case "purge":
      return admin.purgeMeetings();
    case "voice_profile":
      return jobs.embedVoiceProfile(p.profileId);
    default:
      throw new Error(`Unknown job kind ${job.kind}`);
  }
}

/** The organisation the job's meeting, summary, recording or voice profile belongs to; null for the housekeeping jobs. */
async function workspaceOf({ payload: p }: Job): Promise<string | null> {
  const [row] = await db.execute<{ id: string | null }>(sql`select coalesce(
    (select workspace_id from meetings where id = ${p.meetingId ?? null}::uuid),
    (select m.workspace_id from meeting_summaries s join meetings m on m.id = s.meeting_id where s.id = ${p.summaryId ?? null}::uuid),
    (select m.workspace_id from recordings r join meetings m on m.id = r.meeting_id where r.id = ${p.recordingId ?? null}::uuid),
    (select workspace_id from voice_profiles where id = ${p.profileId ?? null}::uuid)) as id`);
  return row?.id ?? null;
}

/** Jobs of one workspace only (MEETINGS_JOBS_WORKSPACE). DB tests set it so they never run a real user's job against their fakes. */
function scopeFilter() {
  const ws = process.env.MEETINGS_JOBS_WORKSPACE;
  if (!ws) return sql``;
  return sql` and exists (select 1 from meetings m where m.workspace_id = ${ws}::uuid and m.id::text in (
    j.payload->>'meetingId',
    (select s.meeting_id::text from meeting_summaries s where s.id::text = j.payload->>'summaryId'),
    (select r.meeting_id::text from recordings r where r.id::text = j.payload->>'recordingId')))`;
}

const TRANSCRIPTIONS = new Set(["repair_gaps", "transcribe_upload", "transcribe_ahead"]);
/** The jobs this process is running (id -> kind), across every pass. */
const running = new Map<string, string>();
let claiming: Promise<unknown> = Promise.resolve();

/** The next due job this process has room for. One claim at a time, so two lanes can't both take a transcription. */
function claim(): Promise<Job | null> {
  const next = claiming.then(async () => {
    if (running.size >= CONCURRENCY) return null;
    const transcribing = [...running.values()].filter((k) => TRANSCRIPTIONS.has(k)).length >= TRANSCRIBE_AT_ONCE;
    const rows = await db.execute<Job>(sql`
      update meeting_jobs set status = 'running', locked_at = now(), updated_at = now()
      where id = (select j.id from meeting_jobs j where j.status = 'queued' and j.run_at <= now()${transcribing ? sql` and j.kind not in ('repair_gaps', 'transcribe_upload', 'transcribe_ahead')` : sql``}
        and not (j.kind = 'repair_gaps' and exists (select 1 from meeting_jobs a where a.kind = 'transcribe_ahead' and a.status = 'running' and a.payload->>'recordingId' = j.payload->>'recordingId'))${scopeFilter()}
        order by j.kind = 'transcribe_ahead', j.run_at limit 1 for update skip locked)
      returning id, kind, payload, attempts`);
    const job = [...rows][0] ?? null;
    if (job) running.set(job.id, job.kind);
    return job;
  });
  claiming = next.catch(() => undefined);
  return next;
}

const AUDIO_JOBS = new Set(["finalize", "repair_gaps", "transcribe_upload"]);

async function finish(job: Job, error?: unknown) {
  if (!error) return db.execute(sql`update meeting_jobs set status = 'done', last_error = null, updated_at = now() where id = ${job.id}`);
  if (error instanceof RetryLater) {
    const attempts = error.count ? job.attempts + 1 : job.attempts;
    return db.execute(sql`update meeting_jobs set status = 'queued', attempts = ${attempts}, run_at = now() + make_interval(secs => ${error.delayMs / 1000}), updated_at = now() where id = ${job.id}`);
  }
  const msg = error instanceof Error ? error.message.slice(0, 500) : "failed";
  console.error(`[meetings] job ${job.kind} ${job.id} failed (try ${job.attempts + 1}): ${msg}`);
  const done = job.attempts + 1 >= 3;
  await db.execute(sql`update meeting_jobs set status = ${done ? "failed" : "queued"}, attempts = attempts + 1, last_error = ${msg},
    run_at = now() + make_interval(secs => ${(BACKOFF[job.attempts] ?? 900_000) / 1000}), updated_at = now() where id = ${job.id}`);
  if (done) await outOfTries(job);
}

/** Out of tries on the audio itself: say so on the meeting instead of leaving it "processing" forever. */
async function outOfTries(job: Job) {
  if (!AUDIO_JOBS.has(job.kind)) return;
  const { giveUp } = await import("../src/server/meetings/jobs");
  const fail = () => giveUp(String(job.payload.recordingId), "The recording couldn't be processed. The audio is kept, so you can try again.");
  const workspaceId = rlsOn() ? await workspaceOf(job) : null;
  await (workspaceId ? withWorkspace(workspaceId, fail) : fail());
}

/**
 * Jobs still "running" whose process is gone (at start, or past `where`) are queued again, and that run counts as a try:
 * a job that kills the process (out of memory) would otherwise repeat for ever.
 */
export async function requeueInterrupted(where = sql``) {
  const rows = await db.execute<Job>(sql`update meeting_jobs j set attempts = attempts + 1, status = case when attempts + 1 >= 3 then 'failed' else 'queued' end,
    last_error = 'The process stopped while this job ran.', updated_at = now() where j.status = 'running'${where}${scopeFilter()} returning id, kind, payload, attempts`);
  for (const job of [...rows]) if (job.attempts >= 3) await outOfTries(job);
}

/** One pass: requeue stuck jobs, then fill the free lanes with what's due. Resolves when the jobs it took are done, and returns how many. Exported for tests. */
export async function drain(max = 50) {
  // Never a job this process is still running, however long it takes.
  const mine = running.size ? sql` and id not in (${sql.join([...running.keys()].map((id) => sql`${id}::uuid`), sql`, `)})` : sql``;
  await requeueInterrupted(sql`${mine} and j.updated_at < now() - make_interval(secs => ${LOST_AFTER_S})`);
  let ran = 0;
  const lane = async () => {
    while (ran < max) {
      const job = await claim();
      if (!job) return;
      ran++;
      try {
        const workspaceId = rlsOn() ? await workspaceOf(job) : null; // 7.8 GP-1: a job of one organisation sees only that one
        await (workspaceId ? withWorkspace(workspaceId, () => handle(job)) : handle(job));
        await finish(job);
      } catch (e) {
        await finish(job, e).catch((x) => console.error("[meetings] job bookkeeping", x));
      } finally {
        running.delete(job.id);
      }
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, lane));
  return ran;
}

/** Keeps this process's jobs from being taken for lost ones. Exported for tests. */
export async function beat() {
  if (running.size) await db.execute(sql`update meeting_jobs set updated_at = now() where status = 'running' and id in (${sql.join([...running.keys()].map((id) => sql`${id}::uuid`), sql`, `)})`);
}

/**
 * `jobsOnly`: a second worker, on this machine or another (server/worker.ts): it only takes jobs. What runs by the clock
 * (the notetaker, the periodic jobs) belongs to one process, the collab server.
 */
export function startMeetingsWorker(every = 2000, notetaker?: () => Promise<void>, jobsOnly = false) {
  let busy = false;
  let lastStale = 0;
  let lastHourly = 0;
  let lastDaily = 0;
  let lastNotetaker = 0;
  let lastAhead = 0;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      if (jobsOnly) return void drain().catch((e) => console.error("[meetings]", e));
      const now = Date.now();
      if (now - lastStale >= 60_000) (lastStale = now), await enqueue(db, "stale_check", {}, { dedupe: "stale_check" });
      if (now - lastHourly >= 3600_000) (lastHourly = now), await enqueue(db, "audio_reminders", {}, { dedupe: "audio_reminders" });
      if (now - lastDaily >= 86_400_000) (lastDaily = now), await enqueue(db, "purge", {}, { dedupe: "purge" });
      const nt = await import("../src/server/meetings/notetaker");
      if (now - lastNotetaker >= 15_000 || (now - lastNotetaker >= 3000 && (await nt.soundOwed()))) (lastNotetaker = now), await (notetaker ?? nt.notetakerTick)().catch((e) => console.error("[notetaker]", e instanceof Error ? e.message : e));
      if (now - lastAhead >= 30_000) (lastAhead = now), await (await import("../src/server/meetings/jobs")).queueAhead();
      // Not awaited: the next tick fills the lanes that are free by then.
      void drain().catch((e) => console.error("[meetings]", e));
    } catch (e) {
      console.error("[meetings]", e);
    } finally {
      busy = false;
    }
  };
  setInterval(() => void beat().catch((e) => console.error("[meetings]", e)), BEAT_MS).unref();
  // Alone, whatever still runs was this process's own and starts again at once. With other workers it may be theirs: the silent ones are found by drain().
  const alone = !jobsOnly && process.env.MEETINGS_MANY_WORKERS !== "1";
  void clearWorkDir().then(() => (alone ? requeueInterrupted() : undefined)).catch((e) => console.error("[meetings]", e)).then(tick);
  if (jobsOnly) return setInterval(tick, every);
  // Notes written before they were pages get their page once (the collab server is listening by now).
  setTimeout(() => void import("../src/server/meetings/summary").then((m) => m.backfillNotesPages()).catch((e) => console.error("[meetings] notes pages:", e instanceof Error ? e.message : e)), 15_000);
  return setInterval(tick, every);
}
