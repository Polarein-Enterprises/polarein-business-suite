/*
 * 7.3 MT-23 Polarein Notetaker against Postgres with a fake bot adapter (no real call is ever joined): dispatch timing,
 * states, switches, in-person excluded, retries, Remove, lines into the transcript, the meeting's end. Skipped without
 * DATABASE_URL; run: pnpm exec tsx --env-file=.env --test src/server/meetings/notetaker.db.test.ts
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { and, eq } from "drizzle-orm";

const skip = !process.env.DATABASE_URL;
const tmp = mkdtempSync(path.join(process.cwd(), "data-test-"));
process.env.MEETINGS_DATA_DIR = tmp;
process.env.PBS_STT_FAKE = "1";
process.env.VEXA_JITSI = "1"; // the test meetings use a Jitsi link (it needs no provider account)

after(async () => {
  rmSync(tmp, { recursive: true, force: true });
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
});

test("Polarein Notetaker: scheduler, states, switches, retries, transcript", { skip, timeout: 120_000 }, async () => {
  const { db, schema } = await import("../db");
  const svc = await import("./service");
  const nt = await import("./notetaker");
  const bot = await import("./notetaker-bot");
  const { readNt, MAX_AUTO_TRIES } = await import("../../lib/meetings/notetaker");
  const { workspaces, users, meetings, meetingAttendees, transcriptSegments, transcripts, pages } = schema;
  const tag = `zz-nt-${Date.now()}`;
  const [ws] = await db.insert(workspaces).values({ name: `ZZ ${tag}`, settings: { meetings: { notetakerEnabled: true } } }).returning(); // off by default: these tests switch it on
  process.env.MEETINGS_JOBS_WORKSPACE = ws.id; // every tick below is scoped to ws.id too: a real workspace's meeting is never touched

  // The fake bot service: what it was asked, and what it answers.
  const fake = {
    joins: [] as { meetingUrl: string; name: string; platform: string }[],
    leaves: 0,
    status: { state: "joining" } as import("./notetaker-bot").BotStatus,
    lines: [] as import("./notetaker-bot").BotLine[],
    joinError: null as Error | null,
    down: false,
    audioId: undefined as number | undefined, // set: the service records the call, there are no live lines
    sound: null as Uint8Array | null,
    spoke: [] as { name: string; startMs: number; endMs: number }[],
    forgotten: [] as number[],
  };
  bot.setBotAdapter({
    async join(j) {
      fake.joins.push({ meetingUrl: j.meetingUrl, name: j.name, platform: j.platform });
      if (fake.joinError) throw fake.joinError;
      return { platform: j.platform, nativeId: `zz-${fake.joins.length}`, ...(fake.audioId ? { audioId: fake.audioId } : {}) };
    },
    async poll(_ref, after) {
      return { bot: fake.status, lines: fake.lines.filter((l) => l.startMs >= after) };
    },
    async leave() {
      fake.leaves++;
      if (fake.down) throw new Error("The notetaker service doesn't answer. Is it running?");
    },
    async audio() {
      return fake.sound && new Response(fake.sound.slice()).body;
    },
    async spoke() {
      return fake.spoke;
    },
    async forgetAudio(id) {
      fake.forgotten.push(id);
    },
  });
  const reset = () => ((fake.joins.length = 0), (fake.leaves = 0), (fake.status = { state: "joining" }), (fake.lines = []), (fake.joinError = null), (fake.down = false), (fake.audioId = undefined), (fake.sound = null), (fake.spoke = []), (fake.forgotten = []));

  try {
    delete process.env.VEXA_API_URL;
    assert.deepEqual(await nt.notetakerTick(new Date(), ws.id), { dispatched: 0, polled: 0 }, "no bot service on this server: the tick does nothing");
    process.env.VEXA_API_URL = "http://127.0.0.1:1"; // the fake adapter below never calls it
    await nt.notetakerTick(new Date(), ws.id); // bots left over from an earlier run are sent away first
    const [owner] = await db.insert(users).values({ workspaceId: ws.id, email: `owner-${tag}@example.com`, name: "Owner Person", role: "admin" }).returning();
    const [ana] = await db.insert(users).values({ workspaceId: ws.id, email: `ana-${tag}@example.com`, name: "Ana Rao", role: "member" }).returning();
    const base = Date.now() + 3600_000; // an hour from now: every tick below passes its own "now"
    const plan = async (o: { title: string; online?: boolean; options?: Record<string, unknown>; startsInMs?: number; attendees?: { userId: string }[] }) => {
      const r = await svc.scheduleMeeting(owner, {
        title: `ZZ ${o.title}`,
        mode: o.online === false ? "in_person" : "online",
        platform: o.online === false ? null : "jitsi",
        startsAt: new Date(base + (o.startsInMs ?? 0)).toISOString(),
        endsAt: new Date(base + (o.startsInMs ?? 0) + 30 * 60_000).toISOString(),
        options: o.options,
        attendees: o.attendees ?? [],
      });
      return r.meetingId;
    };
    const row = async (id: string) => (await db.select().from(meetings).where(eq(meetings.id, id)))[0];
    const state = async (id: string) => readNt((await row(id)).options);
    const at = (ms: number) => new Date(base + ms);
    const closeTo = (extra: number) => at(-30_000 + extra);

    const a = await plan({ title: "dispatch" });
    const inPerson = await plan({ title: "in person", online: false });
    const off = await plan({ title: "switched off", options: { notetaker: false } });
    const far = await plan({ title: "tomorrow", startsInMs: 24 * 3600_000 });

    // Timing and exclusions
    assert.deepEqual(await nt.notetakerTick(at(-5 * 60_000), ws.id), { dispatched: 0, polled: 0 }, "five minutes early: nothing");
    assert.equal(fake.joins.length, 0);
    const first = await nt.notetakerTick(closeTo(0), ws.id);
    assert.equal(first.dispatched, 1, "only the due, online, switched-on meeting");
    assert.equal(fake.joins.length, 1);
    assert.equal(fake.joins[0].name, "Polarein Notetaker");
    assert.match(fake.joins[0].meetingUrl, /^https:\/\//);
    for (const id of [inPerson, off, far]) assert.equal(await state(id), null);
    const s1 = await state(a);
    assert.equal(s1?.state, "requested");
    assert.ok(s1?.announcedAt, "the PBS meeting records that the notetaker was announced");
    assert.deepEqual(s1?.ref, { platform: "jitsi", nativeId: "zz-1" });
    await nt.notetakerTick(closeTo(1000), ws.id);
    assert.equal(fake.joins.length, 1, "never sent twice");

    // States: lobby -> in call, the meeting becomes the bot's recording, lines are saved
    fake.status = { state: "lobby" };
    await nt.notetakerTick(closeTo(2000), ws.id);
    assert.equal((await state(a))?.state, "lobby");
    assert.equal((await row(a)).status, "scheduled");
    const [anaA] = await db.insert(meetingAttendees).values({ meetingId: a, userId: ana.id, displayName: "Ana Rao", addedBy: owner.id }).returning();
    fake.status = { state: "active" };
    fake.lines = [
      { speaker: "Ana Rao", text: "Let's start.", startMs: 1000, endMs: 3000 },
      { speaker: "Visitor Vik", text: "Hello all.", startMs: 4000, endMs: 5000 },
      { speaker: "", text: "Unattributed line.", startMs: 6000, endMs: 7000 },
    ];
    await nt.notetakerTick(closeTo(3000), ws.id);
    await nt.notetakerTick(closeTo(4000), ws.id); // the same lines again: saved once
    const m = await row(a);
    assert.equal(m.status, "recording");
    assert.match(m.consentText ?? "", /Polarein Notetaker joined the call as a visible participant/);
    assert.equal((await state(a))?.state, "in_call");
    assert.equal((await state(a))?.capture, true);
    const [t] = await db.select().from(transcripts).where(eq(transcripts.meetingId, a));
    const segs = await db.select().from(transcriptSegments).where(eq(transcriptSegments.transcriptId, t.id));
    assert.equal(segs.length, 3);
    const label = (txt: string) => segs.find((s) => s.text === txt)!.speakerLabel;
    assert.equal(label("Unattributed line."), "them");
    const people = await db.select().from(meetingAttendees).where(eq(meetingAttendees.meetingId, a));
    assert.equal(people.find((p) => p.id === anaA.id)?.speakerLabel, label("Let's start."), "a call name that matches an attendee names that attendee");
    const vik = people.find((p) => p.displayName === "Visitor Vik");
    assert.equal(vik?.isExternal, true);
    assert.equal(vik?.speakerLabel, label("Hello all."));

    // The meeting ends: the bot left on its own
    fake.lines.push({ speaker: "Ana Rao", text: "Bye.", startMs: 9000, endMs: 9500 });
    fake.status = { state: "left" };
    await nt.notetakerTick(closeTo(5000), ws.id);
    assert.equal((await state(a))?.state, "left");
    assert.equal((await row(a)).status, "processing", "the meeting is stopped and goes on to its summary");
    assert.equal((await db.select().from(transcriptSegments).where(eq(transcriptSegments.transcriptId, t.id))).length, 4);

    // Real end: a call that runs past its planned end is not cut, and one that ends early stops at once
    reset();
    const long = await plan({ title: "runs long", options: { autoTranscribe: true } }); // autoTranscribe alone asks for the bot (the organisation default is also on here)
    await nt.notetakerTick(closeTo(0), ws.id);
    fake.status = { state: "active" };
    fake.lines = [{ speaker: "Ana Rao", text: "Still talking.", startMs: 1000, endMs: 2000 }];
    await nt.notetakerTick(closeTo(1000), ws.id);
    await nt.notetakerTick(at(45 * 60_000), ws.id); // 15 minutes after the planned end, bot still in the call
    assert.equal((await row(long)).status, "recording", "not stopped at the planned end");
    fake.status = { state: "left" };
    await nt.notetakerTick(at(46 * 60_000), ws.id);
    assert.equal((await row(long)).status, "processing", "stopped when the call really ended");
    assert.ok((await row(long)).endedAt, "ended time is recorded");
    const [note] = await db.select().from(schema.notifications).where(eq(schema.notifications.pageId, long));
    assert.ok(note, "the owner is told in the app");
    await nt.notetakerTick(at(47 * 60_000), ws.id);
    assert.equal(fake.joins.length, 1, "never a second bot after the end " + JSON.stringify(fake.joins));
    const early = await plan({ title: "ends early" });
    reset();
    await nt.notetakerTick(closeTo(0), ws.id);
    fake.status = { state: "active" };
    fake.lines = [{ speaker: "Ana Rao", text: "Quick one.", startMs: 1000, endMs: 2000 }];
    await nt.notetakerTick(closeTo(1000), ws.id);
    fake.status = { state: "left" };
    await nt.notetakerTick(at(5 * 60_000), ws.id); // planned end is 30 minutes in
    assert.equal((await row(early)).status, "processing", "stopped long before the planned end");

    // R37-3: what was said after the last poll is saved when a person stops the meeting or removes the bot
    for (const how of ["stop", "remove"] as const) {
      const last = await plan({ title: `last lines ${how}` });
      reset();
      await nt.notetakerTick(closeTo(0), ws.id);
      fake.status = { state: "active" };
      fake.lines = [{ speaker: "Ana Rao", text: "First part.", startMs: 1000, endMs: 2000 }];
      await nt.notetakerTick(closeTo(1000), ws.id);
      fake.lines.push({ speaker: "Ana Rao", text: "And one last thing.", startMs: 9000, endMs: 10000 });
      if (how === "stop") await svc.stopMeeting(owner, last);
      else await nt.removeNotetaker(owner, last);
      const [t] = await db.select().from(schema.transcripts).where(eq(schema.transcripts.meetingId, last));
      const said = (await db.select().from(transcriptSegments).where(eq(transcriptSegments.transcriptId, t!.id))).map((r) => r.text);
      assert.ok(said.includes("And one last thing."), `${how}: the last line is saved`);
      if (how === "remove") await svc.stopMeeting(owner, last);
    }

    // D-1: an organisation being deleted gets no bot; one already in a call leaves; after a cancel, bots are sent again
    const { neededMeetings } = await import("./vexa-manager");
    const deleting = (on: boolean) => db.update(schema.workspaces).set({ deletedAt: on ? new Date() : null }).where(eq(schema.workspaces.id, ws.id));
    const running = await plan({ title: "org deleted in call" });
    reset();
    await nt.notetakerTick(closeTo(0), ws.id);
    fake.status = { state: "active" };
    fake.lines = [{ speaker: "Ana Rao", text: "Before.", startMs: 1000, endMs: 2000 }];
    await nt.notetakerTick(closeTo(1000), ws.id);
    const next = await plan({ title: "org deleted planned" });
    await deleting(true);
    fake.lines.push({ speaker: "Ana Rao", text: "After the deletion.", startMs: 9000, endMs: 10000 });
    const joined = fake.joins.length;
    assert.ok(!(await neededMeetings(closeTo(2000), undefined, 50, ws.id)).some((m) => m.id === next), "no stack is started for it");
    await nt.notetakerTick(closeTo(2000), ws.id);
    assert.equal(fake.joins.length, joined, "no bot joins");
    assert.ok(fake.leaves >= 1, "the bot in the call leaves");
    assert.equal((await state(running))!.state, "left");
    const [kept] = await db.select().from(schema.transcripts).where(eq(schema.transcripts.meetingId, running));
    assert.deepEqual((await db.select().from(transcriptSegments).where(eq(transcriptSegments.transcriptId, kept!.id))).map((r) => r.text), ["Before."], "nothing more is written down");
    await deleting(false);
    await nt.notetakerTick(closeTo(3000), ws.id);
    assert.equal(fake.joins.length, joined + 1, "joined again after the cancel");
    await svc.stopMeeting(owner, next); // the rejoined bot had taken it
    await svc.stopMeeting(owner, running);
    await nt.notetakerTick(closeTo(3500), ws.id); // the bot of the stopped meeting leaves here, not in a later section's count

    // Retries
    reset();
    const r = await plan({ title: "retry" });
    fake.joinError = new Error("The notetaker service refused the join (500).");
    await nt.notetakerTick(closeTo(0), ws.id);
    let s = await state(r);
    assert.equal(s?.state, "failed");
    assert.equal(s?.attempts, 1);
    assert.match(s?.error ?? "", /refused/);
    await nt.notetakerTick(closeTo(10_000), ws.id);
    assert.equal(fake.joins.length, 1, "waits before trying again");
    await nt.notetakerTick(closeTo(70_000), ws.id);
    assert.equal(fake.joins.length, 2);
    await nt.notetakerTick(closeTo(140_000), ws.id);
    assert.equal(fake.joins.length, 3);
    assert.equal((await state(r))?.attempts, MAX_AUTO_TRIES);
    await nt.notetakerTick(closeTo(300_000), ws.id);
    assert.equal(fake.joins.length, 3, "gives up after three tries");
    fake.joinError = null;
    await nt.retryNotetaker(owner, r); // the person's Retry works at once
    assert.equal(fake.joins.length, 4);
    assert.equal((await state(r))?.state, "requested");
    assert.equal((await state(r))?.attempts, 1);

    // Remove notetaker: it leaves and is not sent again
    await assert.rejects(() => nt.removeNotetaker(owner, a), /over/);
    await nt.removeNotetaker(owner, r);
    assert.equal(fake.leaves, 1);
    assert.equal((await state(r))?.state, "removed");
    await nt.notetakerTick(closeTo(400_000), ws.id);
    assert.equal(fake.joins.length, 4);

    // A service that isn't set up is not retried by itself; Retry says why when it is still not
    reset();
    const u = await plan({ title: "unavailable" });
    fake.joinError = new bot.BotUnavailable("The notetaker service isn't set up on this server.");
    await nt.notetakerTick(closeTo(0), ws.id);
    assert.equal((await state(u))?.attempts, MAX_AUTO_TRIES);
    await nt.notetakerTick(closeTo(200_000), ws.id);
    assert.equal(fake.joins.length, 1);

    // The switch: off removes a waiting bot, on lets the scheduler send one
    reset();
    const sw = await plan({ title: "switch" });
    await nt.notetakerTick(closeTo(0), ws.id);
    fake.status = { state: "lobby" };
    await nt.notetakerTick(closeTo(1000), ws.id);
    await nt.setMeetingNotetaker(owner, sw, false);
    assert.equal(fake.leaves, 1);
    assert.equal((await state(sw))?.state, "removed");
    assert.equal((await row(sw)).options.notetaker, false);
    await nt.setMeetingNotetaker(owner, sw, true);
    assert.equal(await state(sw), null, "switching on again clears a removed bot");
    await nt.notetakerTick(closeTo(2000), ws.id);
    assert.equal(fake.joins.length, 2);

    // Cancelled or trashed meetings send the bot away; one that never gets in gives up after the end
    reset();
    const c = await plan({ title: "cancel" });
    await nt.notetakerTick(closeTo(0), ws.id);
    fake.status = { state: "lobby" };
    await svc.cancelMeeting(owner, c);
    await nt.notetakerTick(closeTo(1000), ws.id);
    assert.equal(fake.leaves, 1);
    assert.equal((await state(c))?.state, "left");
    reset();
    const late = await plan({ title: "never admitted" });
    await nt.notetakerTick(closeTo(0), ws.id);
    fake.status = { state: "lobby" };
    await nt.notetakerTick(at(30 * 60_000 + 16 * 60_000), ws.id);
    assert.equal((await state(late))?.state, "failed");
    assert.match((await state(late))?.error ?? "", /ended before/);

    // Someone already records in the browser: the bot joins as a presence only and saves no second transcript
    reset();
    const human = await plan({ title: "human records" });
    await nt.notetakerTick(closeTo(0), ws.id);
    await svc.beginScheduledMeeting(owner, human, { mode: "online", consent: true });
    fake.status = { state: "active" };
    fake.lines = [{ speaker: "Ana Rao", text: "From the bot.", startMs: 1000, endMs: 2000 }];
    await nt.notetakerTick(closeTo(1000), ws.id);
    const hs = await state(human);
    assert.equal(hs?.state, "in_call");
    assert.equal(hs?.capture, false);
    const [ht] = await db.select().from(transcripts).where(eq(transcripts.meetingId, human));
    assert.equal((await db.select().from(transcriptSegments).where(eq(transcriptSegments.transcriptId, ht.id))).length, 0);

    // Start now with a link: one bot at once when wanted, none when the switch is off; "Send notetaker now" is idempotent.
    await svc.stopMeeting(owner, human, "user"); // one live recording per person
    reset();
    const live = await svc.startMeeting(owner, { title: "ZZ start now", mode: "online", platform: "jitsi", attendees: [], consent: true });
    assert.equal(fake.joins.length, 1, "Start now with a link and the notetaker wanted sends one bot");
    assert.equal((await state(live.meetingId))?.state, "requested");
    await svc.stopMeeting(owner, live.meetingId, "user");
    reset();
    const quiet = await svc.startMeeting(owner, { title: "ZZ start now off", mode: "online", platform: "jitsi", attendees: [], consent: true, options: { notetaker: false } });
    assert.equal(fake.joins.length, 0, "switch off: no bot");
    await nt.retryNotetaker(owner, quiet.meetingId); // "Send notetaker now"
    await nt.retryNotetaker(owner, quiet.meetingId).catch(() => undefined);
    assert.equal(fake.joins.length, 1, "sent once, a second press sends nothing");
    await svc.stopMeeting(owner, quiet.meetingId, "user");

    // Two people talking over each other: the longer line arrives after the shorter one and is still saved; two who start in
    // the same millisecond are both kept; a line corrected later is changed, not doubled.
    reset();
    const over = await plan({ title: "overlap" });
    await nt.notetakerTick(closeTo(0), ws.id);
    fake.status = { state: "active" };
    fake.lines = [{ speaker: "Bo", text: "Yes.", startMs: 20_000, endMs: 21_000 }];
    await nt.notetakerTick(closeTo(1000), ws.id);
    fake.lines = [
      { speaker: "Ana Rao", text: "A long point, now finish.", startMs: 10_000, endMs: 30_000 },
      { speaker: "Bo", text: "Yes.", startMs: 20_000, endMs: 21_000 },
      { speaker: "Cy", text: "Same moment.", startMs: 20_000, endMs: 22_000 },
      { speaker: "Ana Rao", text: "word ".repeat(150).trim(), startMs: 40_000, endMs: 70_000 }, // longer than one stored row
    ];
    await nt.notetakerTick(closeTo(2000), ws.id);
    const saidIn = async () => {
      const [tr] = await db.select().from(transcripts).where(eq(transcripts.meetingId, over));
      const rows = await db.select().from(transcriptSegments).where(eq(transcriptSegments.transcriptId, tr.id));
      return { tr, rows: rows.sort((x, y) => x.startMs - y.startMs), texts: rows.sort((x, y) => x.startMs - y.startMs).map((x) => x.text) };
    };
    let said = await saidIn();
    assert.deepEqual(said.texts.filter((x) => !x.startsWith("word")), ["A long point, now finish.", "Yes.", "Same moment."]);
    assert.equal(said.rows.length, 5);
    fake.lines[0] = { ...fake.lines[0], text: "A long point, now finished." };
    fake.lines[3] = { ...fake.lines[3], text: `${"word ".repeat(150)}done.` };
    await nt.notetakerTick(closeTo(3000), ws.id);
    await nt.notetakerTick(closeTo(4000), ws.id);
    said = await saidIn();
    assert.deepEqual(said.texts.filter((x) => !x.startsWith("word")), ["A long point, now finished.", "Yes.", "Same moment."]);
    assert.equal(said.rows.length, 5, "nothing doubled");
    assert.equal(said.texts.filter((x) => x.startsWith("word")).join(" "), `${"word ".repeat(150)}done.`);
    assert.equal(said.tr.segmentCount, 5);
    assert.equal(said.tr.wordCount, said.texts.join(" ").split(/\s+/).length);

    // Stopped while the service doesn't answer: PBS keeps asking the bot to leave; after an hour it says it may still be there.
    fake.down = true;
    fake.leaves = 0;
    await svc.stopMeeting(owner, over, "user");
    await nt.notetakerTick(closeTo(5000), ws.id);
    assert.equal((await state(over))?.state, "in_call", "not called left while the service did not answer");
    await nt.notetakerTick(closeTo(20_000), ws.id);
    assert.equal(fake.leaves, 2, "asked again");
    fake.down = false;
    await nt.notetakerTick(closeTo(40_000), ws.id);
    assert.equal((await state(over))?.state, "left");
    reset();
    const stuck = await plan({ title: "never leaves" });
    await nt.notetakerTick(closeTo(0), ws.id);
    fake.status = { state: "lobby" };
    await nt.notetakerTick(closeTo(1000), ws.id);
    await svc.cancelMeeting(owner, stuck);
    fake.down = true;
    await nt.notetakerTick(closeTo(2000), ws.id);
    await nt.notetakerTick(closeTo(2000 + 61 * 60_000), ws.id);
    assert.equal((await state(stuck))?.state, "failed");
    assert.match((await state(stuck))?.error ?? "", /may still be in the call/);
    fake.leaves = 0;
    await nt.notetakerTick(closeTo(2000 + 62 * 60_000), ws.id);
    assert.equal(fake.leaves, 0, "given up");

    // No live transcript: the bot only records. Its sound is taken over after the call, transcribed, and deleted on both sides.
    const jobs = await import("./jobs");
    const { recordings, recordingChunks, meetingJobs } = schema;
    const wav = path.join(tmp, "call.wav");
    execFileSync(process.env.FFMPEG_PATH ?? "ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=300:duration=12", "-ac", "1", "-ar", "16000", wav]);
    const recorded = async (title: string, id: number) => {
      const mid = await plan({ title });
      reset();
      fake.audioId = id;
      await nt.notetakerTick(closeTo(0), ws.id);
      fake.status = { state: "active" };
      await nt.notetakerTick(closeTo(1000), ws.id);
      assert.equal((await row(mid)).status, "recording");
      // Its lines are placeholders with the time of day: neither the ticks nor Stop's last look may save them.
      fake.lines = [{ speaker: "ZZ Ana", startMs: Date.now(), endMs: Date.now() + 2000, text: "voice 12" }];
      await nt.notetakerTick(closeTo(2000), ws.id);
      fake.status = { state: "left" };
      await nt.notetakerTick(closeTo(13_000), ws.id);
      assert.equal((await db.select().from(transcriptSegments).innerJoin(transcripts, eq(transcripts.id, transcriptSegments.transcriptId)).where(eq(transcripts.meetingId, mid))).length, 0, "no placeholder is in the transcript");
      assert.equal((await row(mid)).status, "processing", "not taken for an empty meeting: the sound is still to come");
      await nt.notetakerTick(closeTo(20_000), ws.id);
      assert.deepEqual(fake.forgotten, [], "not ready yet: asked again later");
      const [rec] = await db.select().from(recordings).where(eq(recordings.meetingId, mid));
      const job = async () => (await db.select().from(meetingJobs).where(eq(meetingJobs.dedupeKey, `finalize:${rec.id}`)))[0];
      return { mid, rec, job };
    };
    const only = await recorded("records only", 41);
    assert.ok((await only.job()).runAt.getTime() > Date.now() + 60_000, "finalize waits for the sound");
    fake.sound = new Uint8Array(readFileSync(wav));
    // The whole call, by a name nobody invited: it becomes an outside attendee and carries the lines.
    fake.spoke = [{ name: "ZZ Ana", startMs: only.rec.startedAt.getTime(), endMs: only.rec.startedAt.getTime() + 12_000 }];
    await nt.notetakerTick(closeTo(40_000), ws.id);
    assert.deepEqual(fake.forgotten, [41], "the service's copy is deleted");
    assert.equal((await state(only.mid))?.audio?.length, 0);
    assert.ok((await only.job()).runAt.getTime() <= Date.now() + 1000, "finalize runs now");
    await nt.notetakerTick(closeTo(60_000), ws.id);
    const pieces = await db.select().from(recordingChunks).where(eq(recordingChunks.recordingId, only.rec.id));
    assert.equal(pieces.length, 1, "taken once");
    assert.equal(pieces[0].channel, "tab");
    assert.ok(Math.abs(pieces[0].durationMs - 12_000) < 500);
    await db.update(transcripts).set({ provider: "dev-fake" }).where(eq(transcripts.meetingId, only.mid)); // no speech engine in this test
    await jobs.finalizeRecording(only.rec.id);
    await jobs.repairGaps(only.rec.id, 0);
    const [ot] = await db.select().from(transcripts).where(eq(transcripts.meetingId, only.mid));
    assert.equal(ot.status, "ready");
    assert.ok((await db.select().from(transcriptSegments).where(eq(transcriptSegments.transcriptId, ot.id))).length > 0, "there is a transcript");
    const [shown] = await db.select().from(schema.meetingAttendees).where(and(eq(schema.meetingAttendees.meetingId, only.mid), eq(schema.meetingAttendees.displayName, "ZZ Ana")));
    assert.ok(shown?.speakerLabel, "the name the call showed is on the transcript");
    const hers = await db.select().from(transcriptSegments).where(and(eq(transcriptSegments.transcriptId, ot.id), eq(transcriptSegments.speakerLabel, shown.speakerLabel!)));
    assert.ok(hers.length > 0, "her lines carry her label");
    const [or] = await db.select().from(recordings).where(eq(recordings.id, only.rec.id));
    assert.deepEqual(or.finalFiles, {}, "no audio is kept");

    // The sound never comes: the meeting says so instead of waiting for ever.
    const never = await recorded("sound lost", 42);
    await nt.notetakerTick(closeTo(20_000 + 26 * 60_000), ws.id);
    assert.equal((await row(never.mid)).status, "failed");
    assert.match((await row(never.mid)).failureReason ?? "", /couldn't be read/);
    assert.equal(await never.job(), undefined, "nothing is left to run");

    // Guard: a tick scoped to another workspace never touches this workspace's due meeting.
    reset();
    const guarded = await plan({ title: "other workspace tick" });
    const [other] = await db.insert(workspaces).values({ name: `ZZ ${tag}-other` }).returning();
    assert.deepEqual(await nt.notetakerTick(closeTo(0), other.id), { dispatched: 0, polled: 0 });
    assert.equal(fake.joins.length, 0);
    assert.equal(await state(guarded), null);
  } finally {
    // Scratch data: the meetings' pages go to the Trash, the scratch workspace stays marked "ZZ".
    const ids = (await db.select({ id: meetings.id }).from(meetings).where(eq(meetings.workspaceId, ws.id))).map((x) => x.id);
    for (const id of ids) await db.update(pages).set({ deletedAt: new Date() }).where(eq(pages.id, id));
    const trashed = await db.select({ d: pages.deletedAt }).from(pages).where(eq(pages.workspaceId, ws.id));
    assert.ok(trashed.every((p) => p.d), "every scratch page is trashed");
    await nt.notetakerTick(new Date(), ws.id); // a trashed meeting sends its bot away
    bot.setBotAdapter(null);
  }
});
