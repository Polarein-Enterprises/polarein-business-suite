/*
 * 7.9 AU-10, AU-11: phone and WhatsApp against local fakes (no real call, no real number). Skipped without DATABASE_URL; run
 * alone: pnpm exec tsx --env-file=.env --test src/server/connectors-phone.db.test.ts
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, createHmac } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { and, eq, isNotNull, like, sql } from "drizzle-orm";
import type * as Yjs from "yjs";
import { connectionSecrets, connections, connectorEvents, meetings, notifications, pages, recordingChunks, recordings, transcriptSegments, transcripts, users } from "./db/schema";
import { as, load, makeWorld } from "./search/test-world";
import { fakeHttp, type Got } from "./test-support/fake-http";

process.env.APP_URL = "https://pbs.example.com";
process.env.PBS_STT_FAKE = "1";

const req = createRequire(`${process.cwd()}/src/server/x.ts`);
const stubFile = (file: string, exports: object) => (req.cache[file] = { id: file, filename: file, loaded: true, exports } as never);
// The same copy of Yjs as the app code under test (two copies can not share a document).
const Y = req("yjs") as typeof Yjs;

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;

const EXOTEL_KEY = "zz-exotel-key";
const EXOTEL_TOKEN = "zz-exotel-very-secret";
const APP_SECRET_META = "zz-meta-app-secret";
const NUMBER_ID = "100000000000001";
const CLIENT_PHONE = "+91 90000 00001";
/** One second of a tone: a real file, so the 7.3 pipeline can read it. */
function tone() {
  const data = Buffer.alloc(32_000);
  for (let i = 0; i < 16_000; i++) data.writeInt16LE(Math.round(8000 * Math.sin(i / 6)), i * 2);
  const head = Buffer.alloc(44);
  head.write("RIFF", 0); head.writeUInt32LE(36 + data.length, 4); head.write("WAVEfmt ", 8); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
  head.writeUInt32LE(16_000, 24); head.writeUInt32LE(32_000, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write("data", 36); head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}
const WAV = tone();
/** Two seconds, each side of the call on its own channel: a different tone on each. */
function stereo(seconds = 2) {
  const n = 16_000 * seconds;
  const data = Buffer.alloc(n * 4);
  for (let i = 0; i < n; i++) (data.writeInt16LE(Math.round(8000 * Math.sin(i / 6)), i * 4), data.writeInt16LE(Math.round(6000 * Math.sin(i / 11)), i * 4 + 2));
  const head = Buffer.from(tone().subarray(0, 44));
  head.writeUInt32LE(36 + data.length, 4); head.writeUInt16LE(2, 22); head.writeUInt32LE(64_000, 28); head.writeUInt16LE(4, 32); head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

test("7.9 phone and WhatsApp connectors", { skip, timeout: 300_000 }, async (t) => {
  const tmp = await mkdtemp(path.join(tmpdir(), "zz-phone-"));
  process.env.MEETINGS_DATA_DIR = tmp;
  const w = await makeWorld();
  const { db } = w;

  // The page body lives in the collab server; here in memory, one doc a page. The blocks are made by the real appendToDoc.
  const docs = new Map<string, Yjs.Doc>();
  let collabDown = false;
  let answerLost = false;
  const append = load<typeof import("./collab-append")>("collab-append");
  stubFile(`${process.cwd()}/src/server/collab-append.ts`, {
    ...append,
    withDoc: async (pageId: string, edit: (d: Yjs.Doc) => void) => {
      if (collabDown) throw new Error("down");
      if (!docs.has(pageId)) docs.set(pageId, new Y.Doc());
      edit(docs.get(pageId)!);
      if (answerLost) throw new Error("timed out"); // written, but nobody heard
    },
  });

  const I = load<typeof import("./connectors/inbound")>("connectors/inbound");
  const P = load<typeof import("./connectors/phone")>("connectors/phone");
  const W = load<typeof import("./connectors/whatsapp")>("connectors/whatsapp");
  const uploads = load<typeof import("./meetings/service")>("meetings/service");
  const R = load<typeof import("./connectors/inbox-run")>("connectors/inbox-run");
  const jobs = load<typeof import("./meetings/jobs")>("meetings/jobs");
  const Q = load<typeof import("./connectors/inbox")>("connectors/inbox");
  const PA = load<typeof import("./phone-actions")>("phone-actions");
  const WA = load<typeof import("./whatsapp-actions")>("whatsapp-actions");

  let keysOk = true;
  let recordingUrl = "https://s3-ap-southeast-1.amazonaws.com/exotelrecordings/zz/call.wav";
  let redirect: string | null = null;
  let audio: Buffer = WAV;
  let apiDown = false;
  let fetching = 0;
  let mostAtOnce = 0;
  let slow = 0;
  let graphCalls = 0;
  const calls = new Map<string, Record<string, string>>();
  const fake = await fakeHttp(async (got: Got) => {
    const host = String(got.headers.host).split(":")[0]!;
    if (host.startsWith("api.")) {
      if (apiDown) return { status: 500, body: {} };
      if (!keysOk) return { status: 401, body: {} };
      const sid = /\/Calls\/([^/.]+)\.json/.exec(got.path)?.[1];
      if (!sid) return { body: { Calls: [] } };
      const call = calls.get(sid);
      return call ? { body: { Call: { Sid: sid, RecordingUrl: recordingUrl, ...call } } } : { status: 404, body: {} };
    }
    if (host === "graph.facebook.com") {
      graphCalls++;
      return got.headers.authorization === "Bearer zz-meta-token" ? { body: { id: NUMBER_ID } } : { status: 401, body: {} };
    }
    if (got.path.includes("gone")) return { status: 404, body: {} };
    if (redirect && !got.path.includes("moved")) return { status: 302, headers: { location: redirect }, body: "" };
    mostAtOnce = Math.max(mostAtOnce, ++fetching);
    if (slow) await new Promise((r) => setTimeout(r, slow));
    fetching--;
    return { raw: audio };
  });
  Object.assign(I.outbound, fake.deps);

  // The inbox works every due line in the database: what a killed run of this file left would be asked of this run's fake.
  await db.execute(sql`update connector_events e set work = null, next_at = null
    from connections c join workspaces ws on ws.id = c.workspace_id where c.id = e.connection_id and ws.name = 'ZZ search A' and ws.id <> ${w.A.id} and e.work is not null`);
  const table = await w.mk({ title: "ZZ clients", kind: "database" });
  const pPhone = await w.prop(table.id, "Phone", "phone");
  const pOptIn = await w.prop(table.id, "WhatsApp opt-in", "checkbox");
  const pText = await w.prop(table.id, "Note", "number");
  const row = (title: string, phone: string, optIn: boolean) => w.mk({ title, parentId: table.id, props: { [pPhone.id]: phone, [pOptIn.id]: optIn } });
  const client = await row("ZZ Client One", CLIENT_PHONE, true);
  const silent = await row("ZZ Client Two", "090000 00002", false);
  const exotelInput = { tableId: table.id, phonePropId: pPhone.id, announcementConfirmed: true as const, accountSid: "zzfirm1", region: "mumbai" as const, apiKey: EXOTEL_KEY, apiToken: EXOTEL_TOKEN };

  const lines = async (connectionId: string) => db.select().from(connectorEvents).where(eq(connectorEvents.connectionId, connectionId));
  const phoneMeetings = async () => db.select({ m: meetings, title: pages.title, deletedAt: pages.deletedAt }).from(meetings).innerJoin(pages, eq(pages.id, meetings.id)).where(and(eq(meetings.workspaceId, w.A.id), eq(meetings.mode, "phone_call")));
  const nowText = (ago = 0) => new Date(Date.now() - ago + 5.5 * 3600_000).toISOString().slice(0, 19).replace("T", " ");

  let phoneToken = "";
  let phoneConn = "";
  const hook = (params: Record<string, string>, token = phoneToken) =>
    P.receiveCall(token, new Request(`https://pbs.example.com/api/connectors/phone/${token}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(params).toString() }));
  const work = () => R.runDue(uploads);
  /** The waiting time has passed. */
  const due = () => db.update(connectorEvents).set({ nextAt: new Date(Date.now() - 1000) }).where(isNotNull(connectorEvents.nextAt));
  const lineOf = async (connectionId: string, key: string) => (await lines(connectionId)).filter((l) => l.externalEventId === key).at(-1)!;
  const call = (sid: string, from = "09000000001", ago = 0) => calls.set(sid, { From: from, To: "08000000000", Direction: "inbound", StartTime: nowText(ago) });
  const notices = async () => db.select().from(notifications).where(and(eq(notifications.workspaceId, w.A.id), eq(notifications.kind, "connector_attention")));
  const filesUnder = async (dir: string) => (await readdir(path.join(tmp, dir), { recursive: true, withFileTypes: true }).catch(() => [])).filter((e) => e.isFile()).map((e) => e.name);

  try {
    await t.test("setup: owners and admins, announcement confirmed, keys tried, own table and columns", async () => {
      as(w.member);
      await assert.rejects(PA.connectExotel(exotelInput), /owners and admins/);
      as(w.owner);
      await assert.rejects(PA.connectExotel({ ...exotelInput, announcementConfirmed: false as never }), /missing or not valid/);
      await assert.rejects(PA.connectExotel({ ...exotelInput, phonePropId: pText.id }), /phone column/);
      await assert.rejects(PA.connectExotel({ ...exotelInput, tableId: client.id }), /full access to each table/);
      keysOk = false;
      await assert.rejects(PA.connectExotel(exotelInput), /did not accept those keys/);
      keysOk = true;
      const made = await PA.connectExotel(exotelInput);
      phoneConn = made.id;
      phoneToken = made.url.split("/").pop()!;
      assert.match(made.url, /^https:\/\/pbs\.example\.com\/api\/connectors\/phone\/[A-Za-z0-9_-]{43}$/);
      await assert.rejects(PA.connectExotel(exotelInput), /Disconnect the current connection/);
      const [conn] = await db.select().from(connections).where(eq(connections.id, phoneConn));
      const [secret] = await db.select().from(connectionSecrets).where(eq(connectionSecrets.connectionId, phoneConn));
      assert.ok(!JSON.stringify([conn, secret]).includes(EXOTEL_TOKEN) && !JSON.stringify(conn).includes(phoneToken));
    });

    await t.test("a call is stored and answered first; the work is done afterwards", async () => {
      assert.equal((await hook({ CallSid: "zzcall-000001" }, "x".repeat(43))).status, 401);
      call("zzcall-000001", "09000000001", 60_000);
      fake.calls.length = 0;
      // Whatever the sender claims, only what Exotel says about the call counts.
      assert.equal((await hook({ CallSid: "zzcall-000001", RecordingUrl: "https://evil.example.net/a.mp3", From: "09999999999" })).status, 200);
      assert.equal(fake.calls.length, 0, "nothing is fetched while the provider waits");
      assert.equal((await phoneMeetings()).length, 0);
      const [queued] = await lines(phoneConn);
      assert.ok(queued!.work && !queued!.work.includes("zzcall"), "the stored event is sealed");
      assert.equal((await hook({ CallSid: "zzcall-000001" })).status, 200);
      assert.equal((await lines(phoneConn)).length, 1, "stored once");
      await work();
      const [made] = await phoneMeetings();
      assert.equal(made!.m.linkedPageId, client.id);
      assert.equal(made!.m.status, "processing");
      assert.equal(made!.m.ownerUserId, w.owner.id);
      assert.equal(made!.title, "Call with ZZ Client One");
      const [rec] = await db.select().from(recordings).where(eq(recordings.meetingId, made!.m.id));
      assert.equal(rec!.kind, "upload");
      assert.equal((await db.select().from(recordingChunks).where(eq(recordingChunks.recordingId, rec!.id))).length, 1);
      // The key goes to Exotel, not to the storage host.
      assert.ok(fake.calls[0]!.headers.authorization?.startsWith("Basic "));
      assert.equal(fake.calls[1]!.headers.authorization, undefined);
      const line = await lineOf(phoneConn, "call:zzcall-000001");
      assert.deepEqual([line.work, line.nextAt, line.status], [null, null, "ok"], "nothing about the caller is kept");
      assert.equal((await hook({ CallSid: "zzcall-000001" })).status, 200);
      await work();
      assert.equal((await phoneMeetings()).length, 1);
      assert.ok(!JSON.stringify(await lines(phoneConn)).includes("9000000001"));
      assert.deepEqual(await filesUnder("incoming-calls"), []);

      // The audio goes once the transcript is stored.
      await jobs.transcribeUploadedRecording(rec!.id, 1);
      const [after_] = await db.select().from(recordings).where(eq(recordings.id, rec!.id));
      assert.equal(after_!.deleteStatus, "deleted");
      assert.deepEqual(await filesUnder(`ws/${w.A.id}/${rec!.id}`), []);
      assert.equal((await db.select().from(meetings).where(eq(meetings.id, made!.m.id)))[0]!.status, "ready");
    });

    await t.test("the provider is down: tried again, and after the last try the admins are told", async () => {
      call("zzcall-000010");
      apiDown = true;
      await hook({ CallSid: "zzcall-000010" });
      await work();
      let line = await lineOf(phoneConn, "call:zzcall-000010");
      const state = () => JSON.stringify({ status: line.status, attempts: line.attempts, nextAt: line.nextAt, summary: line.summary, now: new Date() });
      assert.ok(line.work && line.attempts === 1 && line.nextAt!.getTime() > Date.now(), state());
      for (let i = 0; i < 5; i++) (await due(), await work());
      line = await lineOf(phoneConn, "call:zzcall-000010");
      assert.deepEqual([line.status, line.attempts, line.nextAt], ["failed", 6, null], state());
      assert.ok((await notices()).length >= 1, "needs-attention notice");
      // The provider sends it again later: taken as new, and it lands.
      apiDown = false;
      await hook({ CallSid: "zzcall-000010" });
      await work();
      assert.equal((await lineOf(phoneConn, "call:zzcall-000010")).status, "ok");
      assert.equal((await phoneMeetings()).length, 2);
    });

    await t.test("recording hosts and redirects: every hop is checked", async () => {
      for (const bad of ["https://evil.example.net/a.mp3", "http://recordings.exotel.com/a.mp3", "https://s3-ap-southeast-1.amazonaws.com/otherbucket/a.mp3", "https://exotel.com.evil.example.net/a.mp3", "https://recordings.exotel.com:8443/a.mp3"]) assert.equal(P.recordingAllowed("exotel", new URL(bad)), false, bad);
      assert.equal(P.recordingAllowed("knowlarity", new URL("https://knowlarity.com.evil.example.net/a.mp3")), false);
      call("zzcall-000002");
      redirect = "https://169.254.169.254/latest/meta-data";
      fake.calls.length = 0;
      const before = (await notices()).length;
      await hook({ CallSid: "zzcall-000002" });
      await work();
      assert.equal(fake.calls.length, 2, "the call lookup and the first hop only");
      assert.equal((await phoneMeetings()).length, 2);
      assert.equal((await lineOf(phoneConn, "call:zzcall-000002")).status, "failed", "no retry can help");
      assert.ok((await notices()).length >= before);
      // A redirect to an allowed host is followed.
      redirect = "https://recordings.exotel.com/moved/call.wav";
      await hook({ CallSid: "zzcall-000002" });
      await work();
      assert.equal((await phoneMeetings()).length, 3);
      redirect = null;
    });

    await t.test("one recording of an organisation at a time", async () => {
      for (const sid of ["zzcall-000020", "zzcall-000021", "zzcall-000022"]) (call(sid), await hook({ CallSid: sid }));
      slow = 150;
      mostAtOnce = 0;
      await Promise.all([work(), work()]);
      slow = 0;
      assert.equal(mostAtOnce, 1);
      assert.equal((await phoneMeetings()).length, 6);
    });

    await t.test("not audio: nothing stays on disk and a later try works", async () => {
      call("zzcall-000003", "09000000009");
      audio = Buffer.from("<html>sign in</html>");
      await hook({ CallSid: "zzcall-000003" });
      await work();
      assert.deepEqual(await filesUnder("incoming-calls"), []);
      audio = WAV;
      await due();
      await work();
      const unlinked = (await phoneMeetings()).find((m) => m.title === "Phone call");
      assert.equal(unlinked?.m.linkedPageId, null, "no client has that number");
      // 7.9: the number is shown to people who may open the meeting, and it can be linked where the screen links meetings.
      assert.equal((await uploads.getMeeting(w.owner as never, unlinked!.m.id)).meeting.phoneNumber, "09000000009");
      await assert.rejects(uploads.getMeeting(w.member as never, unlinked!.m.id), /can't open/);
      as(w.owner);
      await load<typeof import("./meetings/context")>("meetings/context").moveMeetingContext(w.owner as never, unlinked!.m.id, { context: { type: "page", id: silent.id } });
      assert.equal((await db.select().from(meetings).where(eq(meetings.id, unlinked!.m.id)))[0]!.linkedPageId, silent.id);
    });

    await t.test("two rows with one number: the call stays unlinked and the log says why", async () => {
      const a = await row("ZZ Twin A", "+91 90000 00005", false);
      const b = await row("ZZ Twin B", "090000 00005", false);
      call("zzcall-000030", "09000000005");
      await hook({ CallSid: "zzcall-000030" });
      await work();
      const line = await lineOf(phoneConn, "call:zzcall-000030");
      assert.match(line.summary, /more than one/i);
      const [m] = await db.select().from(meetings).where(eq(meetings.id, line.rowIds[0]!));
      assert.equal(m!.linkedPageId, null);
      await db.delete(pages).where(eq(pages.id, a.id));
      await db.delete(pages).where(eq(pages.id, b.id));
    });

    await t.test("a transcription that fails for good keeps the audio for Try again (7.3); deleting the meeting removes it", async () => {
      call("zzcall-000040");
      await hook({ CallSid: "zzcall-000040" });
      await work();
      const id = (await lineOf(phoneConn, "call:zzcall-000040")).rowIds[0]!;
      const [rec] = await db.select().from(recordings).where(eq(recordings.meetingId, id));
      delete process.env.PBS_STT_FAKE;
      await jobs.transcribeUploadedRecording(rec!.id, 3);
      process.env.PBS_STT_FAKE = "1";
      assert.equal((await db.select().from(meetings).where(eq(meetings.id, id)))[0]!.status, "failed");
      assert.ok((await filesUnder(`ws/${w.A.id}/${rec!.id}`)).length > 0);
      as(w.owner);
      await uploads.deleteMeeting(w.owner as never, id);
      await uploads.deleteMeetingForever(w.owner as never, id);
      assert.deepEqual(await filesUnder(`ws/${w.A.id}/${rec!.id}`), []);
    });

    await t.test("the process dies between download and upload: no stray file, one meeting", async () => {
      call("zzcall-000050");
      await hook({ CallSid: "zzcall-000050" });
      const count = async () => (await phoneMeetings()).filter((m) => !m.deletedAt).length;
      const before = await count();
      const child = spawn(process.execPath, [...process.execArgv.filter((a) => !a.startsWith("--test")), "src/server/test-support/phone-die.ts"], { env: { ...process.env, ZZ_FAKE_PORT: String(fake.port) }, stdio: ["ignore", "inherit", "inherit"] });
      const signal = await new Promise((r) => child.on("exit", (_, s) => r(s)));
      assert.equal(signal, "SIGKILL");
      assert.equal((await filesUnder("incoming-calls")).length, 1, "what a killed process leaves");
      const half = (await lineOf(phoneConn, "call:zzcall-000050")).rowIds[0]!;
      await R.clearIncoming(); // what the loop does when it starts
      assert.deepEqual(await filesUnder("incoming-calls"), []);
      await due();
      await work();
      assert.equal(await count(), before + 1);
      assert.ok((await db.select().from(pages).where(eq(pages.id, half)))[0]!.deletedAt, "the half-made meeting is in the Trash");
      const [rec] = await db.select().from(recordings).where(eq(recordings.meetingId, half));
      assert.deepEqual(await filesUnder(`ws/${w.A.id}/${rec!.id}`), []);
    });

    await t.test("two channels: each side transcribed, Us and Them; an uploaded stereo file is as before", async () => {
      audio = stereo();
      call("zzcall-000060");
      await hook({ CallSid: "zzcall-000060" });
      await work();
      audio = WAV;
      const id = (await lineOf(phoneConn, "call:zzcall-000060")).rowIds[0]!;
      assert.equal((await db.select().from(meetings).where(eq(meetings.id, id)))[0]!.options.phoneUs, 1, "an inbound call: the caller is on the left");
      const [rec] = await db.select().from(recordings).where(eq(recordings.meetingId, id));
      await jobs.transcribeUploadedRecording(rec!.id, 1);
      const labels = async (meetingId: string) => new Set((await db.select({ l: transcriptSegments.speakerLabel }).from(transcriptSegments).innerJoin(transcripts, eq(transcripts.id, transcriptSegments.transcriptId)).where(eq(transcripts.meetingId, meetingId))).map((s) => s.l));
      assert.deepEqual([...(await labels(id))].sort(), ["them", "us"]);
      assert.deepEqual(await filesUnder(`ws/${w.A.id}/${rec!.id}`), []);

      as(w.owner);
      const hand = stereo();
      const up = await uploads.startRecordingUpload(w.owner as never, { title: "ZZ by hand", sourceName: "call.wav", sizeBytes: hand.length, heldAt: new Date(), kind: "phone_call", consent: true });
      await uploads.uploadRecordingChunk(w.owner as never, up.recordingId!, { channel: "upload", seq: 0, startMs: 0, durationMs: 0, mime: "audio/wav", sha256: createHash("sha256").update(hand).digest("hex"), bytes: hand });
      await uploads.completeRecordingUpload(w.owner as never, up.recordingId!);
      await jobs.transcribeUploadedRecording(up.recordingId!, 1);
      assert.ok([...(await labels(up.meetingId))].every((l) => l !== "us" && l !== "them"));
    });

    await t.test("Q3: only the other side's number is matched", async () => {
      // Outgoing: our person's number (From) is on a client row; the number called is unknown.
      calls.set("zzcall-000070", { From: "09000000001", To: "09000000088", Direction: "outbound-api", StartTime: nowText() });
      await hook({ CallSid: "zzcall-000070" });
      await work();
      const [m] = await db.select().from(meetings).where(eq(meetings.id, (await lineOf(phoneConn, "call:zzcall-000070")).rowIds[0]!));
      assert.deepEqual([m!.linkedPageId, m!.phoneNumber, m!.options.phoneUs], [null, "09000000088", 0]);
    });

    await t.test("Q1: an unknown call is given up on the second try", async () => {
      await hook({ CallSid: "zzcall-nobody1" });
      await work();
      assert.ok((await lineOf(phoneConn, "call:zzcall-nobody1")).work);
      await due();
      await work();
      const line = await lineOf(phoneConn, "call:zzcall-nobody1");
      assert.deepEqual([line.status, line.attempts, line.nextAt], ["failed", 2, null]);
    });

    await t.test("R33-1: only confirmed calls count towards the day's limit, and calls over it wait", async () => {
      const made = async () => (await lines(phoneConn)).filter((l) => l.externalEventId?.startsWith("call:") && l.rowIds.length).length;
      // Invented ids, far more than the limit: none counts, so the next real call still gets in.
      P.limits.callsADay = (await made()) + 1;
      for (let i = 0; i < 5; i++) assert.equal((await hook({ CallSid: `zzinvented-00000${i}` })).status, 200);
      await work();
      (await due(), await work());
      call("zzcall-000080");
      assert.equal((await hook({ CallSid: "zzcall-000080" })).status, 200);
      await work();
      assert.equal((await lineOf(phoneConn, "call:zzcall-000080")).rowIds.length, 1);
      // Over the limit: stored, answered 200, waiting; the admins are told.
      call("zzcall-000081");
      const before = (await phoneMeetings()).length;
      assert.equal((await hook({ CallSid: "zzcall-000081" })).status, 200);
      await work();
      let line = await lineOf(phoneConn, "call:zzcall-000081");
      assert.ok(line.work && line.attempts === 0 && line.nextAt!.getTime() > Date.now() + 60_000, "waiting, and no try used up");
      assert.equal((await phoneMeetings()).length, before);
      assert.ok((await notices()).some((n) => /limit/i.test(JSON.stringify(n.detail))));
      // Room again: it is added.
      P.limits.callsADay = 300;
      (await due(), await work());
      line = await lineOf(phoneConn, "call:zzcall-000081");
      assert.deepEqual([line.status, line.work, line.rowIds.length], ["ok", null, 1]);
    });

    await t.test("R33-1: unconfirmed calls have their own small limit and can't fill the table", async () => {
      P.limits.unconfirmed = 3;
      P.limits.unknownKept = 2;
      for (let i = 0; i < 3; i++) assert.equal((await hook({ CallSid: `zzflood-000000${i}` })).status, 200);
      assert.equal((await hook({ CallSid: "zzflood-0000009" })).status, 429);
      await work();
      (await due(), await work());
      const unknown = (await lines(phoneConn)).filter((l) => l.status === "failed" && /zz(flood|invented)/.test(l.externalEventId ?? ""));
      assert.equal(unknown.length, 2, "only the newest few stay in the log");
      call("zzcall-000082");
      assert.equal((await hook({ CallSid: "zzcall-000082" })).status, 200, "checked calls make room again");
      await work();
      assert.equal((await lineOf(phoneConn, "call:zzcall-000082")).rowIds.length, 1);
      P.limits.unconfirmed = 100;
      P.limits.unknownKept = 20;
    });

    await t.test("R33-1: only never-tried calls hold a waiting place, and the next call starts as one finishes", async () => {
      P.limits.unconfirmed = 3;
      for (let i = 0; i < 3; i++) assert.equal((await hook({ CallSid: `zzagain-000000${i}` })).status, 200);
      assert.equal((await hook({ CallSid: "zzagain-0000009" })).status, 429);
      // A call with no recording (missed, busy) is one of those tried: it holds no place while it waits.
      await work();
      calls.set("zzcall-000083", { From: "09000000001", To: "08000000000", Direction: "inbound", StartTime: nowText(), RecordingUrl: "" });
      assert.equal((await hook({ CallSid: "zzcall-000083" })).status, 200, "the places are free once tried");
      await work();
      for (let i = 0; i < 3; i++) assert.equal((await hook({ CallSid: `zzagain-000001${i}` })).status, 200);
      await work();
      await due();
      await work();
      P.limits.unconfirmed = 100;
      // Two calls, one look at the inbox: the second starts when the first finishes, not at the next look.
      call("zzcall-000084");
      call("zzcall-000085");
      await hook({ CallSid: "zzcall-000084" });
      await hook({ CallSid: "zzcall-000085" });
      const again = () => void R.tick(uploads, again);
      await R.tick(uploads, again);
      const made = async () => (await Promise.all(["zzcall-000084", "zzcall-000085"].map((x) => lineOf(phoneConn, `call:${x}`)))).filter((l) => l.rowIds.length && l.work === null).length;
      for (let i = 0; i < 100 && (await made()) < 2; i++) await new Promise((r) => setTimeout(r, 100));
      assert.equal(await made(), 2);
    });

    await t.test("Q7: a death before the meeting was noted still leaves one meeting", async () => {
      call("zzcall-000090");
      await hook({ CallSid: "zzcall-000090" });
      const count = async () => (await phoneMeetings()).filter((m) => !m.deletedAt).length;
      const before = await count();
      const child = spawn(process.execPath, [...process.execArgv.filter((a) => !a.startsWith("--test")), "src/server/test-support/phone-die.ts"], { env: { ...process.env, ZZ_FAKE_PORT: String(fake.port) }, stdio: ["ignore", "inherit", "inherit"] });
      await new Promise((r) => child.on("exit", r));
      await db.update(connectorEvents).set({ rowIds: [] }).where(eq(connectorEvents.externalEventId, "call:zzcall-000090"));
      await R.clearIncoming();
      await due();
      await work();
      assert.equal(await count(), before + 1);
    });

    await t.test("F6: the ordinary share action leaves a meeting's page to the meeting's own Share", async () => {
      as(w.owner);
      const S = load<typeof import("./share-actions")>("share-actions");
      const [made] = await phoneMeetings();
      const res = await S.invite(made!.m.id, { principals: [{ kind: "user", id: w.member.id }], level: "view" });
      assert.equal(res.ok, false);
      assert.match((res as { error: string }).error, /meeting.*Share/);
    });

    await t.test("an old call, and a person who is no longer an admin, add nothing", async () => {
      const before = (await phoneMeetings()).length;
      call("zzcall-000004", "09000000001", 9 * 86_400_000);
      await hook({ CallSid: "zzcall-000004" });
      await work();
      assert.equal((await lineOf(phoneConn, "call:zzcall-000004")).status, "refused");
      call("zzcall-000005");
      await hook({ CallSid: "zzcall-000005" });
      await db.update(users).set({ role: "member" }).where(eq(users.id, w.owner.id));
      await work();
      await db.update(users).set({ role: "owner" }).where(eq(users.id, w.owner.id));
      assert.equal((await phoneMeetings()).length, before);
      assert.ok((await lineOf(phoneConn, "call:zzcall-000005")).work, "kept, to be tried again");
      await due();
      await work();
      assert.equal((await phoneMeetings()).length, before + 1);
    });

    await t.test("Knowlarity: the webhook's recording, only from knowlarity.com", async () => {
      as(w.owner);
      const made = await PA.connectKnowlarity({ tableId: table.id, phonePropId: pPhone.id, announcementConfirmed: true, apiKey: "zz-k", authKey: "zz-auth" });
      const token = made.url.split("/").pop()!;
      const get = async (params: Record<string, string>) => {
        const res = await P.receiveCall(token, new Request(`https://pbs.example.com/api/connectors/phone/${token}?${new URLSearchParams(params)}`));
        await work();
        return res;
      };
      const before0 = (await phoneMeetings()).filter((m) => m.m.linkedPageId === client.id).length;
      const linked = () => before0;
      let before = 0;
      await get({ customer_number: "+919000000088", caller_id: "+919000000001", resource_url: "https://sr.knowlarity.com/r/0.wav", start_time: nowText() });
      assert.equal((await phoneMeetings()).filter((m) => m.m.linkedPageId === client.id).length, linked(), "only the customer's number");
      // Q6: the same recording with a new signature is the same call; another recording id is not.
      const startedAt = nowText();
      const signed = async (query: string) => get({ customer_number: "+919000000088", resource_url: `https://sr.knowlarity.com/r/9.wav?${query}`, start_time: startedAt });
      const n = (await phoneMeetings()).length;
      await signed("id=1&Signature=aaa&Expires=1");
      await signed("id=1&Signature=bbb&Expires=2");
      assert.equal((await phoneMeetings()).length, n + 1);
      await signed("id=2&Signature=ccc&Expires=3");
      assert.equal((await phoneMeetings()).length, n + 2);
      const stored = (await lines(made.id)).filter((l) => l.externalEventId).length;
      await get({ caller_id: "+919000000001", resource_url: "https://evil.example.net/a.wav", start_time: nowText() });
      assert.equal((await lines(made.id)).filter((l) => l.externalEventId).length, stored, "another host is refused before anything is stored");
      assert.equal((await phoneMeetings()).length, (before = (await phoneMeetings()).length));
      // R33-4: two calls whose addresses differ only in a token are two calls.
      await get({ customer_number: "+919000000088", resource_url: "https://sr.knowlarity.com/r/7.wav?token=one", start_time: nowText(120_000) });
      await get({ customer_number: "+919000000088", resource_url: "https://sr.knowlarity.com/r/7.wav?token=two", start_time: nowText(60_000) });
      await get({ customer_number: "+919000000077", resource_url: "https://sr.knowlarity.com/r/7.wav?token=three", start_time: nowText(60_000) });
      assert.equal((await phoneMeetings()).length, before + 3);
      before += 3;
      // A recording Knowlarity doesn't have is given up at the second try.
      await get({ uuid: "zzgone-1", customer_number: "+919000000001", resource_url: "https://sr.knowlarity.com/r/gone.wav", start_time: nowText() });
      await due();
      await work();
      const lost = await lineOf(made.id, "call:zzgone-1");
      assert.deepEqual([lost.status, lost.attempts, lost.nextAt], ["failed", 2, null]);
      assert.equal((await get({ customer_number: "+919000000001", resource_url: "https://sr.knowlarity.com/r/1.wav", start_time: nowText() })).status, 200);
      assert.equal((await phoneMeetings()).length, before + 1);
    });

    await t.test("a body over 64 KB is refused before it is read", async () => {
      assert.equal((await hook({ CallSid: "zzcall-000001", pad: "x".repeat(70_000) })).status, 413);
    });

    let waToken = "";
    let waConn = "";
    let verifyToken = "";
    const message = (id: string, from: string, body: string, at = Date.now()) => ({ id, from, timestamp: String(Math.floor(at / 1000)), type: "text", text: { body } });
    const payload = (messages: object[], numberId = NUMBER_ID) => JSON.stringify({ object: "whatsapp_business_account", entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: numberId }, messages } }] }] });
    const send = (body: string, secret = APP_SECRET_META, token = waToken) =>
      W.receiveWhatsapp(token, new Request(`https://pbs.example.com/api/connectors/whatsapp/${token}`, { method: "POST", headers: { "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}` }, body }));
    const deliver = async (body: string) => {
      const res = await send(body);
      await work();
      return res;
    };
    const textOf = (id: string) => docs.get(id)?.getXmlFragment("document-store").toString() ?? "";

    await t.test("WhatsApp setup and Meta's address check", async () => {
      as(w.owner);
      const input = { phoneNumberId: NUMBER_ID, accessToken: "zz-meta-token", appSecret: APP_SECRET_META, tableId: table.id, phonePropId: pPhone.id, optInPropId: pOptIn.id };
      await assert.rejects(WA.connectWhatsapp({ ...input, optInPropId: pPhone.id }), /checkbox/);
      await assert.rejects(WA.connectWhatsapp({ ...input, accessToken: "zz-wrong-token" }), /did not accept/);
      const made = await WA.connectWhatsapp(input);
      [waConn, waToken, verifyToken] = [made.id, made.url.split("/").pop()!, made.verifyToken];
      const check = (verify: string) => W.verifyWhatsapp(waToken, new Request(`https://pbs.example.com/x?hub.mode=subscribe&hub.verify_token=${verify}&hub.challenge=12345`));
      assert.equal(await (await check(verifyToken)).text(), "12345");
      assert.equal((await check("nope")).status, 403);

      // The access token is not kept, and one saved earlier is removed.
      const C = load<typeof import("./connectors/connections")>("connectors/connections");
      const stored = async () => Object.keys((await C.readSecrets(waConn))!).sort();
      assert.deepEqual(await stored(), ["appSecret", "verifyToken"]);
      const before = (await C.readSecrets(waConn))!;
      await db.transaction((tx) => C.writeSecrets(tx, { id: waConn, workspaceId: w.A.id }, { ...before, accessToken: "zz-meta-token" }));
      await W.dropStoredAccessTokens();
      assert.deepEqual(await C.readSecrets(waConn), before);
    });

    await t.test("a wrong signature or address stores nothing", async () => {
      assert.equal((await send(payload([message("wamid.zz1", "919000000001", "ZZ hello")]), "wrong")).status, 401);
      assert.equal((await send(payload([message("wamid.zz1", "919000000001", "ZZ hello")]), APP_SECRET_META, "y".repeat(43))).status, 401);
      assert.equal(docs.size, 0);
    });

    await t.test("only an opted-in client's messages are stored; nothing of the others, not even in the log", async () => {
      const body = payload([message("wamid.zz1", "919000000001", "ZZ hello"), message("wamid.zz2", "919000000002", "ZZ not opted in"), message("wamid.zz3", "919000000077", "ZZ stranger")]);
      const used = graphCalls;
      assert.equal((await deliver(body)).status, 200);
      // The access token is for the check at connect only: an expired one stops nothing.
      assert.equal(graphCalls, used);
      assert.match(textOf(client.id), /<heading[^>]*>WhatsApp<\/heading>.*ZZ hello/);
      assert.equal(docs.has(silent.id), false);
      const log = JSON.stringify(await lines(waConn));
      for (const secret of ["ZZ hello", "ZZ not opted in", "ZZ stranger", "919000000002", "919000000077"]) assert.ok(!log.includes(secret), secret);
      // Sent again: stored once.
      assert.equal((await deliver(body)).status, 200);
      assert.equal(textOf(client.id).split("ZZ hello").length, 2);
      // Another business number's messages are not ours.
      await deliver(payload([message("wamid.zz4", "919000000001", "ZZ other number")], "200000000000002"));
      assert.ok(!textOf(client.id).includes("ZZ other number"));
    });

    await t.test("later messages join the section, above what comes after it", async () => {
      load<typeof import("./collab-append")>("collab-append").appendToDoc(docs.get(client.id)!, [{ type: "heading", text: "ZZ Later", level: 2 }]);
      await deliver(payload([message("wamid.zz5", "919000000001", "ZZ second")]));
      assert.match(textOf(client.id), /ZZ hello.*ZZ second.*ZZ Later/);
    });

    await t.test("the page can't be reached: the stored message is tried again and lands once", async () => {
      collabDown = true;
      const body = payload([message("wamid.zz6", "919000000001", "ZZ retry")]);
      assert.equal((await deliver(body)).status, 200);
      collabDown = false;
      assert.ok((await lineOf(waConn, "msg:wamid.zz6")).work);
      await due();
      await work();
      assert.equal((await deliver(body)).status, 200);
      assert.equal(textOf(client.id).split("ZZ retry").length, 2);
      assert.equal((await lineOf(waConn, "msg:wamid.zz6")).work, null);
    });

    await t.test("the opt-in is checked again when the message is added", async () => {
      await send(payload([message("wamid.zz8", "919000000001", "ZZ too late")]));
      await db.update(pages).set({ props: { [pPhone.id]: CLIENT_PHONE, [pOptIn.id]: false } }).where(eq(pages.id, client.id));
      await work();
      await db.update(pages).set({ props: { [pPhone.id]: CLIENT_PHONE, [pOptIn.id]: true } }).where(eq(pages.id, client.id));
      assert.ok(!textOf(client.id).includes("ZZ too late"));
      assert.equal((await lineOf(waConn, "msg:wamid.zz8")).work, null);
    });

    await t.test("Q2: the answer to the write is lost: the message is on the page once", async () => {
      answerLost = true;
      await deliver(payload([message("wamid.zz9", "919000000001", "ZZ lost answer")]));
      answerLost = false;
      await due();
      await work();
      assert.equal(textOf(client.id).split("ZZ lost answer").length, 2);
      assert.equal((await lineOf(waConn, "msg:wamid.zz9")).work, null);
    });

    await t.test("Q1: one connection's waiting calls don't fill the list of what is due", async () => {
      const old = new Date(Date.now() - 3_600_000);
      await db.insert(connectorEvents).values(Array.from({ length: 250 }, (_, i) => ({ workspaceId: w.A.id, connectionId: phoneConn, direction: "in" as const, status: "ok" as const, summary: "ZZ", externalEventId: `call:zzflood-${i}`, work: "x", nextAt: old })));
      await db.insert(connectorEvents).values({ workspaceId: w.A.id, connectionId: waConn, direction: "in", status: "ok", summary: "ZZ", externalEventId: "msg:zzlate", work: "x", nextAt: new Date(Date.now() - 1000) });
      const list = await Q.dueLines();
      assert.ok(list.some((l) => l.key === "msg:zzlate"));
      assert.ok(list.filter((l) => l.connectionId === phoneConn).length <= 5);
      await db.delete(connectorEvents).where(like(connectorEvents.externalEventId, "%:zz%late"));
      await db.delete(connectorEvents).where(like(connectorEvents.externalEventId, "call:zzflood-%"));
    });

    await t.test("two rows with one number: neither gets the message", async () => {
      const twin = await row("ZZ Client Twin", "9000000001", true);
      await deliver(payload([message("wamid.zz7", "919000000001", "ZZ which one")]));
      assert.ok(!textOf(client.id).includes("ZZ which one") && !docs.has(twin.id));
      assert.ok((await lines(waConn)).some((l) => /more than one/i.test(l.summary) && !l.work));
    });
  } finally {
    await fake.close();
    await db.delete(connections).where(eq(connections.workspaceId, w.A.id));
    await w.cleanup().catch(() => undefined);
    await rm(tmp, { recursive: true, force: true });
  }
});
