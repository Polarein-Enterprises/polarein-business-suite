// End-to-end check of local transcription on real (macOS `say`) audio, through the app's own services and the running
// dev stack (collab worker + realtime gateway must be up: `pnpm dev`). Needs ffmpeg and `say`; test tool only.
//   pnpm exec tsx --env-file=.env scripts/stt-e2e.ts <audio dir> [--only upload|live]
// <audio dir> holds en.wav (Samantha/Daniel in turns), hi.wav, hx.wav (+ <name>.ref.txt) and enroll.wav (Samantha, other text).
// Upload clips go into the real workspace as "ZZ whisper e2e ..." meetings (then trashed). Live + voice profile run in a
// scratch workspace (own users) that is deleted at the end. Prints the numbers for the report as JSON.
import { purgeAuditLog } from "../src/server/test-support/purge-audit";
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { and, eq, isNull, sql } from 'drizzle-orm';
import WebSocket from 'ws';
import { db, schema } from '../src/server/db';
import { signStreamToken } from '../src/lib/meetings/rt-token';
import * as svc from '../src/server/meetings/service';
import * as admin from '../src/server/meetings/admin';

const dir = process.argv[2];
const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : '';
if (!dir) (console.error('Usage: stt-e2e.ts <audio dir>'), process.exit(1));
const { users, workspaces, meetings, transcripts, transcriptSegments, pages, voiceProfiles, meetingAttendees } = schema;
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const durationS = (f: string) => Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f]).toString());
const report: Record<string, unknown> = {};

// word error rate (letters, marks, digits; lowercase)
const words = (s: string) => s.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
function wer(ref: string, hyp: string) {
  const r = words(ref), h = words(hyp);
  let prev = Array.from({ length: h.length + 1 }, (_, j) => j);
  for (let i = 1; i <= r.length; i++) {
    const cur = [i];
    for (let j = 1; j <= h.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (r[i - 1] === h[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[h.length] / r.length;
}

// CPU / RAM of the engine processes, sampled once a second while we work
const peaks = new Map<string, { rss: number; cpu: number }>();
const sampler = setInterval(() => {
  try {
    for (const line of execFileSync('ps', ['-axo', 'rss=,pcpu=,command=']).toString().split('\n')) {
      const m = /^\s*(\d+)\s+([\d.]+)\s+(.*)$/.exec(line);
      if (!m) continue;
      const name = /whisper-server/.test(m[3]) ? 'whisper-server' : /sherpa-worker/.test(m[3]) ? 'sherpa-worker' : /diarize-cli/.test(m[3]) ? 'diarize-cli' : /server\/collab\.ts/.test(m[3]) && !/tsx\/dist\/cli/.test(m[3]) ? 'collab' : '';
      if (!name) continue;
      const p = peaks.get(name) ?? { rss: 0, cpu: 0 };
      peaks.set(name, { rss: Math.max(p.rss, Number(m[1]) / 1024), cpu: Math.max(p.cpu, Number(m[2])) });
    }
  } catch {}
}, 1000);

async function waitFor<T>(what: string, fn: () => Promise<T | null | false>, ms = 600_000): Promise<T> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const r = await fn();
    if (r) return r;
    await sleep(1000);
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function segmentsOf(meetingId: string) {
  return db.select({ s: transcriptSegments }).from(transcriptSegments).innerJoin(transcripts, eq(transcripts.id, transcriptSegments.transcriptId)).where(eq(transcripts.meetingId, meetingId)).orderBy(transcriptSegments.startMs).then((r) => r.map((x) => x.s).filter((s) => !s.isSuppressed));
}

async function upload(user: typeof users.$inferSelect, file: string, title: string, language: 'en' | 'hi' | 'hinglish', attendees: { userId: string }[] = []) {
  const bytes = new Uint8Array(readFileSync(file));
  const t0 = Date.now();
  const { meetingId, recordingId } = (await svc.startRecordingUpload(user, { title, sourceName: path.basename(file), sizeBytes: bytes.length, heldAt: new Date(), language, attendees, consent: true })) as { meetingId: string; recordingId: string };
  await svc.uploadRecordingChunk(user, recordingId, { channel: 'upload', seq: 0, startMs: 0, durationMs: Math.round(durationS(file) * 1000), mime: 'audio/wav', sha256: sha(bytes), bytes });
  await svc.completeRecordingUpload(user, recordingId);
  const m = await waitFor('upload processing', async () => {
    const [x] = await db.select().from(meetings).where(eq(meetings.id, meetingId));
    return x && ['ready', 'failed', 'summarizing', 'processing'].includes(x.status) && x.status !== 'processing' ? x : null;
  });
  const segs = await segmentsOf(meetingId);
  return { meetingId, status: m.status, failure: m.failureReason, seconds: (Date.now() - t0) / 1000, segs };
}

const trashed: { user: typeof users.$inferSelect; id: string }[] = [];

// ---------------------------------------------------------------------------------------------------------- upload
async function phaseUpload() {
  // E2E_USER: email of the real account whose browser session will look at the result (its own workspace).
  const [owner] = await db.select().from(users).where(and(eq(users.role, 'owner'), eq(users.workspaceId, process.env.E2E_WORKSPACE ?? '028862af-2e4f-4794-9d59-7a6602acb308'))).limit(1);
  const out: Record<string, unknown> = {};
  for (const [name, lang] of [['en', 'en'], ['hi', 'hi'], ['hx', 'hinglish']] as const) {
    const f = path.join(dir, `${name}.wav`);
    const r = await upload(owner, f, `ZZ whisper e2e upload ${name}`, lang);
    trashed.push({ user: owner, id: r.meetingId });
    const text = r.segs.map((s) => s.text).join(' ');
    const ref = readFileSync(path.join(dir, `${name}.ref.txt`), 'utf8');
    out[name] = { status: r.status, failure: r.failure, audioS: Math.round(durationS(f) * 10) / 10, processingS: Math.round(r.seconds * 10) / 10, perAudioMinuteS: Math.round((r.seconds / (durationS(f) / 60)) * 10) / 10, wer: Math.round(wer(ref, text) * 1000) / 10, speakers: [...new Set(r.segs.map((s) => s.speakerLabel))], langs: [...new Set(r.segs.map((s) => s.detectedLanguage))], meetingId: r.meetingId, text };
    console.log(name, JSON.stringify(out[name]));
  }
  report.upload = out;
}

// ------------------------------------------------------------------------------------------------ scratch workspace
async function phaseLive() {
  const tag = `zz-whisper-${Date.now()}`;
  const [ws] = await db.insert(workspaces).values({ name: `ZZ ${tag}` }).returning();
  try {
    const person = async (name: string) => (await db.insert(users).values({ workspaceId: ws.id, email: `${name.toLowerCase()}-${tag}@example.com`, name, role: name === 'ZZ Owner' ? 'owner' : 'member' }).returning())[0];
    const owner = await person('ZZ Owner');
    const sam = await person('ZZ Samantha');
    const dan = await person('ZZ Daniel');

    // ---- voice profile: enrol Samantha (different sentences than the meeting), wait for the worker
    const enroll = new Uint8Array(readFileSync(path.join(dir, 'enroll.wav')));
    const t0 = Date.now();
    await admin.saveVoiceSample(sam, { consent: true, bytes: enroll, mime: 'audio/webm' });
    const prof = await waitFor('voice profile', async () => {
      const [p] = await db.select().from(voiceProfiles).where(eq(voiceProfiles.userId, sam.id));
      return p && p.status !== 'pending' ? p : null;
    }, 120_000);
    report.profile = { status: prof.status, error: prof.error, model: prof.modelVersion, enrolSeconds: (Date.now() - t0) / 1000 };
    console.log('profile', JSON.stringify(report.profile));

    // ---- live: stream en.wav like the recorder (16 kHz PCM frames over the gateway socket)
    const wav = path.join(dir, 'en.wav');
    const pcm = execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', wav, '-f', 's16le', '-ac', '1', '-ar', '16000', 'pipe:1'], { maxBuffer: 1 << 28 });
    const started = await svc.startMeeting(owner, { title: 'ZZ whisper e2e live', mode: 'in_person', language: 'en', attendees: [{ userId: sam.id }, { userId: dan.id }], consent: true });
    const meetingId = started.meetingId as string;
    const recordingId = started.recordingId as string;
    const token = signStreamToken({ userId: owner.id, name: owner.name, meetingId, level: 'full', role: 'capture' });
    const ws1 = new WebSocket(`ws://127.0.0.1:${process.env.REALTIME_PORT ?? 1235}/rt/meetings/${meetingId}?token=${encodeURIComponent(token)}`);
    const events: { at: number; m: any }[] = [];
    let t = 0;
    ws1.on('message', (d) => events.push({ at: Date.now() - t, m: JSON.parse(String(d)) }));
    await new Promise<void>((res, rej) => (ws1.once('open', () => res()), ws1.once('close', (c, r) => rej(new Error(`gateway closed ${c} ${r}`)))));
    await sleep(500);
    ws1.send(JSON.stringify({ type: 'hello', at: { mic: 0, tab: 0 } }));
    t = Date.now();
    for (let i = 0; i < pcm.length; i += 3200) {
      ws1.send(Buffer.concat([Buffer.from([0]), pcm.subarray(i, i + 3200)]));
      await sleep(100);
    }
    const streamedMs = Date.now() - t;
    ws1.send(JSON.stringify({ type: 'stop' }));
    await waitFor('gateway stopped', async () => events.some((e) => e.m.type === 'status' && e.m.state === 'stopped'), 60_000);
    const stopLatencyS = (Date.now() - t - streamedMs) / 1000;
    ws1.close();
    const liveFinals = events.filter((e) => e.m.type === 'final').flatMap((e) => e.m.segments.map((s: any) => ({ at: e.at, ...s })));
    const firstPartial = events.find((e) => e.m.type === 'partial');
    const firstFinal = events.find((e) => e.m.type === 'final');
    const speechStartMs = 170; // en.wav: Samantha starts at ~0.17 s (see Silero)
    const liveSpeakers = [...new Set(liveFinals.map((s) => s.speakerLabel))];
    report.live = {
      firstWordsMs: (firstPartial ?? firstFinal)?.at! - speechStartMs,
      firstPartialMs: firstPartial ? firstPartial.at - speechStartMs : null,
      firstFinalMs: firstFinal ? firstFinal.at - speechStartMs : null,
      streamedS: streamedMs / 1000,
      stopFlushS: stopLatencyS,
      liveSpeakers,
      liveLines: liveFinals.map((s) => `${s.speakerLabel}: ${s.text}`),
      nameEvents: events.filter((e) => e.m.type === 'speaker').map((e) => ({ at: e.at, ...e.m })),
    };
    console.log('live', JSON.stringify(report.live, null, 1));

    // ---- Stop: the safety copy goes up, the meeting is stopped; the worker finalizes and cleans up speakers
    await svc.uploadRecordingChunk(owner, recordingId, { channel: 'mic', seq: 0, startMs: 0, durationMs: Math.round(durationS(wav) * 1000), mime: 'audio/wav', sha256: sha(new Uint8Array(readFileSync(wav))), bytes: new Uint8Array(readFileSync(wav)) });
    const ts = Date.now();
    await svc.stopMeeting(owner, meetingId);
    await waitFor('final meeting', async () => {
      const [x] = await db.select().from(meetings).where(eq(meetings.id, meetingId));
      const [tr] = await db.select().from(transcripts).where(eq(transcripts.meetingId, meetingId));
      return x && tr?.status === 'ready' ? x : null;
    }, 300_000);
    const finalSegs = await segmentsOf(meetingId);
    const atts = await db.select().from(meetingAttendees).where(eq(meetingAttendees.meetingId, meetingId));
    report.afterStop = {
      processingS: (Date.now() - ts) / 1000,
      lines: finalSegs.map((s) => `${s.speakerLabel}: ${s.text}`),
      attendeeLabels: atts.map((a) => `${a.displayName}=${a.speakerLabel ?? '-'}`),
      sameAsLive: finalSegs.every((s) => liveFinals.length === 0 || /^speaker_\d+$/.test(s.speakerLabel)),
    };
    console.log('afterStop', JSON.stringify(report.afterStop, null, 1));
    trashed.push({ user: owner, id: meetingId });

    // ---- upload with profile matching in the same scratch workspace
    const up = await upload(owner, wav, 'ZZ whisper e2e upload profile', 'en', [{ userId: sam.id }, { userId: dan.id }]);
    trashed.push({ user: owner, id: up.meetingId });
    const upAtts = await db.select().from(meetingAttendees).where(eq(meetingAttendees.meetingId, up.meetingId));
    report.uploadProfile = { status: up.status, speakers: [...new Set(up.segs.map((s) => s.speakerLabel))], attendeeLabels: upAtts.map((a) => `${a.displayName}=${a.speakerLabel ?? '-'}`), seconds: up.seconds };
    console.log('uploadProfile', JSON.stringify(report.uploadProfile));

    // trash, confirm, then purge the scratch workspace
    for (const x of trashed.filter((x) => x.user.workspaceId === ws.id)) await svc.deleteMeeting(x.user, x.id);
    trashed.splice(0, trashed.length, ...trashed.filter((x) => x.user.workspaceId !== ws.id));
    const gone = await db.select({ id: pages.id, deletedAt: pages.deletedAt }).from(pages).where(eq(pages.workspaceId, ws.id));
    report.scratchTrashed = gone.filter((p) => p.deletedAt).length;
  } finally {
    await sleep(1500);
    await db.execute(sql`delete from meeting_jobs where payload->>'recordingId' in (select r.id::text from recordings r join meetings m on m.id = r.meeting_id where m.workspace_id = ${ws.id}) or payload->>'meetingId' in (select id::text from meetings where workspace_id = ${ws.id}) or payload->>'summaryId' in (select s.id::text from meeting_summaries s join meetings m on m.id = s.meeting_id where m.workspace_id = ${ws.id}) or payload->>'profileId' in (select id::text from voice_profiles where workspace_id = ${ws.id})`);
    const ids = (await db.select({ id: users.id }).from(users).where(eq(users.workspaceId, ws.id))).map((u) => u.id);
    await purgeAuditLog(db, [ws.id]);
    for (const q of [
      sql`delete from notifications where workspace_id = ${ws.id}`,
      sql`delete from meeting_action_items where meeting_id in (select id from meetings where workspace_id = ${ws.id})`,
      sql`update meeting_templates set default_task_target_id = null where workspace_id = ${ws.id}`,
      sql`delete from meeting_task_targets where workspace_id = ${ws.id}`,
      sql`delete from pages where workspace_id = ${ws.id} and parent_id is not null`,
      sql`delete from pages where workspace_id = ${ws.id}`,
      sql`delete from meeting_templates where workspace_id = ${ws.id}`,
      sql`delete from voice_profiles where workspace_id = ${ws.id}`,
    ]) await db.execute(q).catch((e) => console.warn('cleanup:', String(e.message).slice(0, 120)));
    for (const id of ids) await db.delete(users).where(eq(users.id, id)).catch((e) => console.warn('cleanup user:', String(e.message).slice(0, 120)));
    await db.delete(workspaces).where(eq(workspaces.id, ws.id)).catch((e) => console.warn('cleanup workspace:', String(e.message).slice(0, 120)));
  }
}

try {
  if (only !== 'live') await phaseUpload();
  if (only !== 'upload') await phaseLive();
  // Trash the real-workspace scratch meetings and confirm.
  if (process.argv.includes('--keep')) report.kept = trashed.map((x) => x.id); // trash later: stt-e2e-cleanup (or the app) after looking at them
  else for (const x of trashed.splice(0)) await svc.deleteMeeting(x.user, x.id);
  const left = await db.execute(sql`select count(*)::int as n from pages p join meetings m on m.id = p.id where p.title like 'ZZ whisper e2e%' and p.deleted_at is null`).catch(() => null);
  report.untrashedScratchMeetings = left ? [...left][0] : 'unknown';
} finally {
  clearInterval(sampler);
  report.peaks = Object.fromEntries([...peaks].map(([k, v]) => [k, { rssMB: Math.round(v.rss), cpuPercent: Math.round(v.cpu) }]));
  console.log('REPORT', JSON.stringify(report, null, 1));
  process.exit(0);
}
