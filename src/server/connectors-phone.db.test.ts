/*
 * 7.9 AU-10, AU-11: phone and WhatsApp against local fakes (no real call, no real number). Skipped without DATABASE_URL; run
 * alone: pnpm exec tsx --env-file=.env --test src/server/connectors-phone.db.test.ts
 */
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { and, eq } from "drizzle-orm";
import type * as Yjs from "yjs";
import { connectionSecrets, connections, connectorEvents, meetings, pages, recordingChunks, recordings, users } from "./db/schema";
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
const WAV = Buffer.concat([Buffer.from("RIFF\0\0\0\0WAVEfmt "), Buffer.alloc(2000)]);

test("7.9 phone and WhatsApp connectors", { skip, timeout: 120_000 }, async (t) => {
  const tmp = await mkdtemp(path.join(tmpdir(), "zz-phone-"));
  process.env.MEETINGS_DATA_DIR = tmp;
  const w = await makeWorld();
  const { db } = w;

  // The page body lives in the collab server; here in memory, one doc a page. The blocks are made by the real appendToDoc.
  const docs = new Map<string, Yjs.Doc>();
  let collabDown = false;
  const append = load<typeof import("./collab-append")>("collab-append");
  stubFile(`${process.cwd()}/src/server/collab-append.ts`, {
    ...append,
    withDoc: async (pageId: string, edit: (d: Yjs.Doc) => void) => {
      if (collabDown) throw new Error("down");
      if (!docs.has(pageId)) docs.set(pageId, new Y.Doc());
      edit(docs.get(pageId)!);
    },
  });

  const I = load<typeof import("./connectors/inbound")>("connectors/inbound");
  const P = load<typeof import("./connectors/phone")>("connectors/phone");
  const W = load<typeof import("./connectors/whatsapp")>("connectors/whatsapp");
  const uploads = load<typeof import("./meetings/service")>("meetings/service");
  const PA = load<typeof import("./phone-actions")>("phone-actions");
  const WA = load<typeof import("./whatsapp-actions")>("whatsapp-actions");

  let keysOk = true;
  let recordingUrl = "https://s3-ap-southeast-1.amazonaws.com/exotelrecordings/zz/call.wav";
  let redirect: string | null = null;
  let audio: Buffer = WAV;
  const calls = new Map<string, Record<string, string>>();
  const fake = await fakeHttp((got: Got) => {
    const host = String(got.headers.host).split(":")[0]!;
    if (host.startsWith("api.")) {
      if (!keysOk) return { status: 401, body: {} };
      const sid = /\/Calls\/([^/.]+)\.json/.exec(got.path)?.[1];
      if (!sid) return { body: { Calls: [] } };
      const call = calls.get(sid);
      return call ? { body: { Call: { Sid: sid, RecordingUrl: recordingUrl, ...call } } } : { status: 404, body: {} };
    }
    if (host === "graph.facebook.com") return got.headers.authorization === "Bearer zz-meta-token" ? { body: { id: NUMBER_ID } } : { status: 401, body: {} };
    if (redirect && !got.path.includes("moved")) return { status: 302, headers: { location: redirect }, body: "" };
    return { body: audio.toString("latin1"), raw: audio };
  });
  Object.assign(I.outbound, fake.deps);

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
    P.receiveCall(token, new Request(`https://pbs.example.com/api/connectors/phone/${token}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(params).toString() }), uploads);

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

    await t.test("an unknown address and an unknown call change nothing", async () => {
      assert.equal((await hook({ CallSid: "zzcall-000001" }, "x".repeat(43))).status, 401);
      fake.calls.length = 0;
      // Whatever the sender claims, only what Exotel says about the call counts.
      assert.equal((await hook({ CallSid: "zzcall-forged1", RecordingUrl: "https://evil.example.net/a.mp3", From: CLIENT_PHONE })).status, 404);
      assert.equal(fake.calls.length, 1);
      assert.equal((await phoneMeetings()).length, 0);
    });

    await t.test("a client's call becomes a Phone call meeting linked to the client, once", async () => {
      calls.set("zzcall-000001", { From: "09000000001", To: "08000000000", Direction: "inbound", StartTime: nowText(60_000) });
      fake.calls.length = 0;
      const res = await hook({ CallSid: "zzcall-000001", RecordingUrl: "https://evil.example.net/a.mp3" });
      assert.equal(res.status, 200);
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
      assert.equal((await hook({ CallSid: "zzcall-000001" })).status, 200);
      assert.equal((await phoneMeetings()).length, 1);
      assert.ok(!JSON.stringify(await lines(phoneConn)).includes("9000000001"));
    });

    await t.test("recording hosts and redirects: every hop is checked", async () => {
      for (const bad of ["https://evil.example.net/a.mp3", "http://recordings.exotel.com/a.mp3", "https://s3-ap-southeast-1.amazonaws.com/otherbucket/a.mp3", "https://exotel.com.evil.example.net/a.mp3", "https://recordings.exotel.com:8443/a.mp3"]) assert.equal(P.recordingAllowed("exotel", new URL(bad)), false, bad);
      assert.equal(P.recordingAllowed("knowlarity", new URL("https://knowlarity.com.evil.example.net/a.mp3")), false);
      calls.set("zzcall-000002", { From: "09000000001", To: "08000000000", Direction: "inbound", StartTime: nowText() });
      redirect = "https://169.254.169.254/latest/meta-data";
      fake.calls.length = 0;
      await hook({ CallSid: "zzcall-000002" });
      assert.equal(fake.calls.length, 2, "the call lookup and the first hop only");
      assert.equal((await phoneMeetings()).length, 1);
      // A redirect to an allowed host is followed.
      redirect = "https://recordings.exotel.com/moved/call.wav";
      assert.equal((await hook({ CallSid: "zzcall-000002" })).status, 200);
      assert.equal((await phoneMeetings()).length, 2);
      redirect = null;
    });

    await t.test("not audio: the claim is given back and the retry works", async () => {
      calls.set("zzcall-000003", { From: "09000000009", To: "08000000000", Direction: "inbound", StartTime: nowText() });
      audio = Buffer.from("<html>sign in</html>");
      assert.equal((await hook({ CallSid: "zzcall-000003" })).status, 500);
      audio = WAV;
      assert.equal((await hook({ CallSid: "zzcall-000003" })).status, 200);
      const unlinked = (await phoneMeetings()).find((m) => m.title === "Phone call");
      assert.equal(unlinked?.m.linkedPageId, null, "no client has that number");
    });

    await t.test("an old call, and a person who is no longer an admin, add nothing", async () => {
      calls.set("zzcall-000004", { From: "09000000001", To: "08000000000", Direction: "inbound", StartTime: nowText(9 * 86_400_000) });
      assert.equal((await hook({ CallSid: "zzcall-000004" })).status, 200);
      calls.set("zzcall-000005", { From: "09000000001", To: "08000000000", Direction: "inbound", StartTime: nowText() });
      await db.update(users).set({ role: "member" }).where(eq(users.id, w.owner.id));
      assert.equal((await hook({ CallSid: "zzcall-000005" })).status, 409);
      await db.update(users).set({ role: "owner" }).where(eq(users.id, w.owner.id));
      assert.equal((await phoneMeetings()).length, 3);
    });

    await t.test("Knowlarity: the webhook's recording, only from knowlarity.com", async () => {
      as(w.owner);
      const made = await PA.connectKnowlarity({ tableId: table.id, phonePropId: pPhone.id, announcementConfirmed: true, apiKey: "zz-k", authKey: "zz-auth" });
      const token = made.url.split("/").pop()!;
      const get = (params: Record<string, string>) => P.receiveCall(token, new Request(`https://pbs.example.com/api/connectors/phone/${token}?${new URLSearchParams(params)}`), uploads);
      await get({ caller_id: "+919000000001", resource_url: "https://evil.example.net/a.wav", start_time: nowText() });
      assert.equal((await phoneMeetings()).length, 3);
      assert.equal((await get({ caller_id: "+919000000001", resource_url: "https://sr.knowlarity.com/r/1.wav", start_time: nowText() })).status, 200);
      assert.equal((await phoneMeetings()).length, 4);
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
    });

    await t.test("a wrong signature or address stores nothing", async () => {
      assert.equal((await send(payload([message("wamid.zz1", "919000000001", "ZZ hello")]), "wrong")).status, 401);
      assert.equal((await send(payload([message("wamid.zz1", "919000000001", "ZZ hello")]), APP_SECRET_META, "y".repeat(43))).status, 401);
      assert.equal(docs.size, 0);
    });

    await t.test("only an opted-in client's messages are stored; nothing of the others, not even in the log", async () => {
      const body = payload([message("wamid.zz1", "919000000001", "ZZ hello"), message("wamid.zz2", "919000000002", "ZZ not opted in"), message("wamid.zz3", "919000000077", "ZZ stranger")]);
      assert.equal((await send(body)).status, 200);
      assert.match(textOf(client.id), /<heading[^>]*>WhatsApp<\/heading>.*ZZ hello/);
      assert.equal(docs.has(silent.id), false);
      const log = JSON.stringify(await lines(waConn));
      for (const secret of ["ZZ hello", "ZZ not opted in", "ZZ stranger", "919000000002", "919000000077"]) assert.ok(!log.includes(secret), secret);
      // Sent again: stored once.
      assert.equal((await send(body)).status, 200);
      assert.equal(textOf(client.id).split("ZZ hello").length, 2);
      // Another business number's messages are not ours.
      await send(payload([message("wamid.zz4", "919000000001", "ZZ other number")], "200000000000002"));
      assert.ok(!textOf(client.id).includes("ZZ other number"));
    });

    await t.test("later messages join the section, above what comes after it", async () => {
      load<typeof import("./collab-append")>("collab-append").appendToDoc(docs.get(client.id)!, [{ type: "heading", text: "ZZ Later", level: 2 }]);
      await send(payload([message("wamid.zz5", "919000000001", "ZZ second")]));
      assert.match(textOf(client.id), /ZZ hello.*ZZ second.*ZZ Later/);
    });

    await t.test("the page can't be reached: Meta is asked to send again, and it then lands once", async () => {
      collabDown = true;
      const body = payload([message("wamid.zz6", "919000000001", "ZZ retry")]);
      assert.equal((await send(body)).status, 500);
      collabDown = false;
      assert.equal((await send(body)).status, 200);
      assert.equal(textOf(client.id).split("ZZ retry").length, 2);
    });

    await t.test("two rows with one number: neither gets the message", async () => {
      const twin = await row("ZZ Client Twin", "9000000001", true);
      await send(payload([message("wamid.zz7", "919000000001", "ZZ which one")]));
      assert.ok(!textOf(client.id).includes("ZZ which one") && !docs.has(twin.id));
    });
  } finally {
    await fake.close();
    await db.delete(connections).where(eq(connections.workspaceId, w.A.id));
    await w.cleanup().catch(() => undefined);
    await rm(tmp, { recursive: true, force: true });
  }
});

test("7.9 a client's number matches however the cell is typed", { skip }, () => {
  const { samePhone } = load<typeof import("./connectors/inbound")>("connectors/inbound");
  for (const cell of ["+91 98765 43210", "098765 43210", "9876543210", "+91-98765-43210", "(0) 98765 43210"]) assert.ok(samePhone(cell, "+919876543210") && samePhone(cell, "09876543210"), cell);
  assert.ok(!samePhone("+91 98765 43210", "+449876543210"), "another country's number");
  assert.ok(!samePhone("43210", "+919876543210"), "too short to mean anyone");
});
