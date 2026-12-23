/*
 * 7.9 AU-10 Exotel and Knowlarity: a call-end webhook becomes a "Phone call" meeting through the 7.3 upload pipeline, linked
 * to the client whose phone number it is. Neither provider signs its calls, so the address is a 256-bit token stored hashed.
 * Exotel also has a Call Details API: the webhook only names the call (CallSid) and everything used comes from Exotel itself,
 * fetched with the firm's key. Knowlarity has no such check: its recording is taken only from a knowlarity.com host.
 * The audio is deleted by the 7.3 pipeline once transcribed. No "server-only" import.
 */
import { createHash } from "node:crypto";
import { mkdir, open as openFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import { and, desc, eq, gt, isNotNull, like, ne, sql } from "drizzle-orm";
import { translator } from "../../i18n/translator";
import { cappedBytes, isTooLarge } from "../../lib/capped-body";
import { db, schema } from "../db";
import { removeAudioFiles } from "../meetings/admin";
import { dataRoot, MeetingError } from "../meetings/core";
import type * as Meetings from "../meetings/service";
import { OutboundError, pinnedRequest } from "../net/pinned-request";
import { hit } from "../rate-count";
import { logEvent, markFailed, markOk, readSecrets, type Connection, tellAdmins } from "./connections";
import { answer, atAddress, clientByPhone, outbound, runsAs } from "./inbound";
import { enqueue, failTry, finish, noteRows, Stop, type Line } from "./inbox";

const say = translator(undefined, "connectors");

const MAX_BODY = 64 * 1024;
const PER_MINUTE = 120;
export const MAX_RECORDING = 100 * 1024 * 1024;
const CHUNK = 8 * 1024 * 1024;
const MAX_AGE_MS = 7 * 86_400_000;
const MAX_HOPS = 3;

export type PhoneConfig = { tableId: string; phonePropId: string; accountSid?: string; region?: "singapore" | "mumbai" };
export const exotelApi = (config: PhoneConfig, apiPath: string) =>
  `https://${config.region === "mumbai" ? "api.in.exotel.com" : "api.exotel.com"}/v1/Accounts/${encodeURIComponent(config.accountSid ?? "")}/${apiPath}`;
export const basic = (key: string, token: string) => `Basic ${Buffer.from(`${key}:${token}`).toString("base64")}`;

/* Hosts ------------------------------------------------------------------------------------------------------------ */

const under = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);
/** Exotel stores recordings on its own domain or, as its documentation shows, in its S3 bucket (path-style). */
const S3 = new Set(["s3-ap-southeast-1.amazonaws.com", "s3.ap-southeast-1.amazonaws.com", "s3-ap-south-1.amazonaws.com", "s3.ap-south-1.amazonaws.com"]);
export function recordingAllowed(provider: "exotel" | "knowlarity", url: URL): boolean {
  if (url.protocol !== "https:" || url.username || url.password || url.port) return false;
  if (provider === "knowlarity") return under(url.hostname, "knowlarity.com");
  return under(url.hostname, "exotel.com") || (S3.has(url.hostname) && /^\/exotel-?recordings\//.test(url.pathname));
}
/** The firm's key goes only to the provider's own domain, never to a storage host or a redirect elsewhere. */
function keyFor(provider: "exotel" | "knowlarity", url: URL, secrets: Record<string, string>): Record<string, string> {
  if (provider === "exotel") return under(url.hostname, "exotel.com") ? { authorization: basic(secrets.apiKey!, secrets.apiToken!) } : {};
  return under(url.hostname, "knowlarity.com") ? { "x-api-key": secrets.apiKey ?? "", authorization: secrets.authKey ?? "" } : {};
}

export const incomingDir = () => path.join(dataRoot(), "incoming-calls");

/** Streams the recording into `file`, checking the host of every hop. */
async function download(provider: "exotel" | "knowlarity", from: string, secrets: Record<string, string>, file: string, attempts: number): Promise<void> {
  let next = from;
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    let url: URL;
    try {
      url = new URL(next);
    } catch {
      throw new Stop(say("log.recordingFailed"), { final: true });
    }
    if (!recordingAllowed(provider, url)) throw new Stop(say("log.recordingHost", { host: url.hostname.slice(0, 100) }), { final: true });
    try {
      const res = await pinnedRequest(url.href, { headers: keyFor(provider, url, secrets), maxBytes: MAX_RECORDING, timeoutMs: 120_000, toFile: file }, outbound);
      // Knowlarity has no record to ask: an address it doesn't have is given up at the second try.
      if (res.status !== 200) throw new Stop(say("log.recordingFailed"), { final: provider === "knowlarity" && res.status === 404 && attempts >= 2 });
      return;
    } catch (e) {
      if (e instanceof OutboundError && e.code === "REDIRECT" && e.location) next = new URL(e.location, url).href;
      else if (e instanceof OutboundError) throw new Stop(say("log.recordingFailed"), { final: e.code === "TOO_LARGE" });
      else throw e;
    }
  }
  throw new Stop(say("log.recordingFailed"), { final: true });
}

/** The format by the file's first bytes: the name and the headers are the sender's. */
export function audioType(b: Buffer): { ext: string; mime: string } | null {
  if (b.length < 12) return null;
  const at = (from: number, to: number) => b.toString("latin1", from, to);
  if (at(0, 4) === "RIFF" && at(8, 12) === "WAVE") return { ext: "wav", mime: "audio/wav" };
  if (at(0, 4) === "OggS") return { ext: "ogg", mime: "audio/ogg" };
  if (at(4, 8) === "ftyp") return { ext: "m4a", mime: "audio/mp4" };
  if (at(0, 3) === "ID3" || (b[0] === 0xff && (b[1]! & 0xe0) === 0xe0)) return { ext: "mp3", mime: "audio/mpeg" };
  return null;
}

/* The call --------------------------------------------------------------------------------------------------------- */

/** `number`: the other side's, never our own person's or the firm's (by the call's direction); "" when that can't be told. */
type Call = { id: string; recordingUrl: string; startedAt: Date; number: string; us?: 0 | 1 };

/** A time without a zone is India's: both providers are Indian. Unreadable or in the future: now. */
export function callTime(raw: string | undefined, now = new Date()): Date {
  const s = (raw ?? "").trim().replace(" ", "T");
  const d = new Date(/(Z|[+-]\d\d:?\d\d)$/.test(s) ? s : `${s}+05:30`);
  return Number.isNaN(d.getTime()) || d > now ? now : d;
}

async function exotelCall(connection: Connection, sid: string, attempts: number, secrets: Record<string, string>): Promise<Call | null> {
  let res;
  try {
    res = await pinnedRequest(exotelApi(connection.config as PhoneConfig, `Calls/${sid}.json`), { headers: { authorization: basic(secrets.apiKey!, secrets.apiToken!) } }, outbound);
  } catch (e) {
    if (e instanceof OutboundError) throw new Stop(say("error.providerDown", { name: "Exotel" }));
    throw e;
  }
  if (res.status === 401 || res.status === 403) {
    await markFailed(connection.id, say("error.keysRefused", { name: "Exotel" }), { revoked: true });
    throw new Stop(say("error.keysRefused", { name: "Exotel" }));
  }
  if (res.status === 404) throw new Stop(say("log.callNotFound"), { final: attempts >= 2 }); // once more: Exotel may list a call late
  if (res.status !== 200) throw new Stop(say("error.providerDown", { name: "Exotel" }));
  let call: Record<string, unknown>;
  try {
    call = (JSON.parse(res.body.toString("utf8")) as { Call: Record<string, unknown> }).Call;
    if (call.Sid !== sid) throw new Error("other call");
  } catch {
    throw new Stop(say("error.providerDown", { name: "Exotel" }));
  }
  const text = (k: string) => (typeof call[k] === "string" ? (call[k] as string) : "");
  if (!text("RecordingUrl")) return null;
  const us = ourChannel(text("Direction"));
  // Inbound: the caller. Outbound (our person is called first, then the client): the one called.
  const number = us === 1 ? text("From") : us === 0 ? text("To") : "";
  return { id: sid, recordingUrl: text("RecordingUrl"), startedAt: callTime(text("StartTime")), number, us };
}

/**
 * Which channel of a two-channel recording is our side. Both providers are taken to put the leg that started the call on the
 * left: the caller on an inbound call, our person on an outbound one. To be proven with a real account. Unknown direction: none.
 */
export function ourChannel(direction: string): 0 | 1 | undefined {
  const d = direction.toLowerCase();
  return d.startsWith("in") ? 1 : d.startsWith("out") ? 0 : undefined;
}

/** The recording's address without the signing parts, which change each time the same recording is sent. */
function unsigned(address: string): string {
  try {
    const url = new URL(address);
    for (const name of [...url.searchParams.keys()]) if (/^(x-amz-|x-goog-)|^(signature|sig|expires|token|policy|key-pair-id|awsaccesskeyid|googleaccessid|hash)$/i.test(name)) url.searchParams.delete(name);
    return url.href;
  } catch {
    return address;
  }
}

/** Field names of Knowlarity's end-of-call webhook (their integration guide) and of their newer samples. */
function knowlarityCall(params: Record<string, string>): Call | null {
  const first = (...names: string[]) => names.map((n) => params[n]?.trim()).find((v) => v && v !== "None") ?? "";
  const recordingUrl = first("resource_url", "call_recording", "recording_url");
  if (!recordingUrl) return null;
  const us = ourChannel(first("call_direction", "direction"));
  const number = first("customer_number") || (us === 1 ? first("caller_id") : us === 0 ? first("destination") : "");
  // Without an id of its own a call is its recording, start time and number: addresses may differ only in a token.
  const id = first("uuid", "callid", "call_id") || createHash("sha256").update([unsigned(recordingUrl), first("start_time"), number].join("\n")).digest("hex");
  return { id: id.slice(0, 150), recordingUrl, startedAt: callTime(first("start_time")), number, us };
}

type Owner = NonNullable<Awaited<ReturnType<typeof runsAs>>>;
/** The 7.3 upload pipeline, handed in by the loop: nothing here may import it, for the collab process's sake. */
export type Uploads = Pick<typeof Meetings, "startRecordingUpload" | "uploadRecordingChunk" | "completeRecordingUpload">;

/** A meeting an earlier try left half made (the process died): its pieces are removed and it goes to the Trash. */
export async function alreadyMade(meetingId: string): Promise<boolean> {
  const [rec] = await db.select({ id: schema.recordings.id, status: schema.recordings.status }).from(schema.recordings).where(eq(schema.recordings.meetingId, meetingId));
  if (rec && rec.status !== "open") return true;
  if (rec) await removeAudioFiles(rec.id);
  await db.update(schema.pages).set({ deletedAt: new Date() }).where(eq(schema.pages.id, meetingId));
  return false;
}

/** Uploads of this person for a call at this very time that were never completed: recordings run one at a time, so these are stray. */
async function dropLeftovers(userId: string, startedAt: Date) {
  const { meetings, recordings } = schema;
  const open = await db
    .select({ id: meetings.id })
    .from(meetings)
    .innerJoin(recordings, eq(recordings.meetingId, meetings.id))
    .where(and(eq(meetings.ownerUserId, userId), eq(meetings.mode, "phone_call"), eq(meetings.heldAt, startedAt), eq(recordings.status, "open")));
  for (const m of open) await alreadyMade(m.id);
}

/** The recording as a meeting, exactly as an uploaded one: start, pieces (read from the file one at a time), complete. */
async function toMeeting(uploads: Uploads, user: Owner, line: Line, call: Call, file: string, client: { id: string; title: string } | null, number: string | null) {
  const handle = await openFile(file, "r");
  try {
    const head = Buffer.alloc(12);
    await handle.read(head, 0, 12, 0);
    const type = audioType(head);
    if (!type) throw new Stop(say("log.notAudio"));
    const { size } = await stat(file);
    const { meetingId, recordingId } = await uploads.startRecordingUpload(user, {
      title: (client?.title ? say("phone.title", { name: client.title }) : say("phone.titleUnknown")).slice(0, 200),
      sourceName: `call.${type.ext}`,
      sizeBytes: size,
      heldAt: call.startedAt,
      kind: "phone_call",
      phoneNumber: number?.slice(0, 40) ?? null,
      context: client ? { type: "client", id: client.id } : undefined,
      consent: true,
    });
    await noteRows(line.id, [meetingId]);
    // Before the upload is completed: the transcription job reads it (meetings/phone-sides.ts).
    if (call.us !== undefined) await db.update(schema.meetings).set({ options: sql`${schema.meetings.options} || ${JSON.stringify({ phoneUs: call.us })}::jsonb` }).where(eq(schema.meetings.id, meetingId));
    try {
      const piece = Buffer.alloc(Math.min(CHUNK, size));
      for (let seq = 0; seq * CHUNK < size; seq++) {
        const { bytesRead } = await handle.read(piece, 0, piece.length, seq * CHUNK);
        const bytes = piece.subarray(0, bytesRead);
        await uploads.uploadRecordingChunk(user, recordingId!, { channel: "upload", seq, startMs: 0, durationMs: 0, mime: type.mime, sha256: createHash("sha256").update(bytes).digest("hex"), bytes });
      }
      await uploads.completeRecordingUpload(user, recordingId!);
    } catch (e) {
      await alreadyMade(meetingId); // half made: its pieces removed, to the Trash
      throw e;
    }
    return meetingId;
  } finally {
    await handle.close();
  }
}

/** One stored call, run by the inbox loop. */
export async function processCall(connection: Connection, line: Line, uploads: Uploads): Promise<void> {
  const provider = connection.connectorKey as "exotel" | "knowlarity";
  const config = connection.config as PhoneConfig;
  const stored = line.work as { sid: string } | { call: Call };
  const file = path.join(incomingDir(), line.id);
  try {
    const secrets = await readSecrets(connection.id);
    if (!secrets) throw new Stop(say("error.secretsUnreadable"));
    const user = await runsAs(connection, config.tableId);
    if (!user) {
      await markFailed(connection.id, say("log.noAccess"), { revoked: true });
      throw new Stop(say("log.noAccess"));
    }
    if (line.rowIds[0] && (await alreadyMade(line.rowIds[0]))) return void (await finish(line.id, say("log.callAdded")));
    const call = "sid" in stored ? await exotelCall(connection, stored.sid, line.attempts, secrets) : { ...stored.call, startedAt: new Date(stored.call.startedAt) };
    // Exotel fills the recording in a little after the call ends.
    if (!call) throw new Stop(say("log.noRecording"), { quiet: true });
    if (Date.now() - call.startedAt.getTime() > MAX_AGE_MS) return void (await finish(line.id, say("log.callTooOld"), undefined, "refused"));

    const hit = call.number ? await clientByPhone(connection.workspaceId, config.tableId, config.phonePropId, call.number) : null;
    const several = hit === "several";
    const client = hit && hit !== "several" ? hit : null;
    const number = call.number || null;
    // A try that died before the meeting was noted on the line.
    if (!line.rowIds[0] && line.attempts > 1) await dropLeftovers(user.id, call.startedAt);
    if (await waitsForRoom(connection, line)) return;
    await mkdir(incomingDir(), { recursive: true });
    await download(provider, call.recordingUrl, secrets, file, line.attempts);
    const meetingId = await toMeeting(uploads, user, line, call, file, client, number);
    await finish(line.id, say(client ? "log.callAdded" : several ? "log.callManyRows" : "log.callAddedUnlinked"), [meetingId]);
    await db.update(schema.connectorEvents).set({ at: new Date() }).where(eq(schema.connectorEvents.id, line.id)); // counts from when it was added
    await markOk(connection.id);
  } catch (e) {
    // A meeting rule's message (size limit, no speech service) is a plain sentence; anything else is not shown or logged.
    const known = e instanceof Stop || e instanceof MeetingError;
    if (!known) console.error("[phone] process", (e as Error).name);
    const stop = e instanceof Stop ? e : new Stop(known ? (e as Error).message : say("log.failed"));
    if (!stop.how.quiet) await markFailed(connection.id, stop.message);
    await failTry(connection, line, stop);
    if (stop.how.final && stop.message === say("log.callNotFound")) await trimUnknown(connection.id);
  } finally {
    await rm(file, { force: true });
  }
}

/**
 * A test lowers these. Each call becomes a meeting that is transcribed and summarised, so a flood costs money: at most
 * `callsADay` calls are added in 24 hours, and the rest wait. Anyone with the address can name calls that don't exist, so
 * calls not yet checked have a small limit of their own, and only the newest few unknown ones stay in the log.
 */
export const limits = { callsADay: 300, unconfirmed: 100, unknownKept: 20 };

const HOUR = 3_600_000;
const callsOf = (connectionId: string) => and(eq(schema.connectorEvents.connectionId, connectionId), eq(schema.connectorEvents.direction, "in"), like(schema.connectorEvents.externalEventId, "call:%"));

/** True when the day's number is reached: this call stays waiting, without using up a try, and the admins are told once a day. */
async function waitsForRoom(connection: Connection, line: Line): Promise<boolean> {
  const ev = schema.connectorEvents;
  const [{ n }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(ev)
    .where(and(callsOf(connection.id), sql`cardinality(${ev.rowIds}) > 0`, gt(ev.at, new Date(Date.now() - 24 * HOUR)), ne(ev.id, line.id)));
  if (n < limits.callsADay) return false;
  const message = say("log.callLimit", { max: limits.callsADay });
  await db.update(ev).set({ summary: message, nextAt: new Date(Date.now() + HOUR), attempts: line.attempts - 1 }).where(eq(ev.id, line.id));
  const day = new Date().toISOString().slice(0, 10);
  if ((await hit(`phone-limit:${connection.id}`, new Date(`${day}T00:00:00Z`))) === 1)
    await db.transaction((tx) => tellAdmins(tx, connection.workspaceId, `connector:${connection.id}:limit:${day}`, { subject: say("notice.connectorSubject", { name: connection.name }), message, label: say("notice.connectorLabel") }));
  return true;
}

/** True for a new call while too many are still waiting to be checked. */
async function tooManyUnchecked(connection: Connection, key: string): Promise<boolean> {
  const ev = schema.connectorEvents;
  // Never tried: once looked at, a call (invented, or missed with no recording yet) holds no place while it waits.
  const waiting = and(callsOf(connection.id), eq(ev.status, "ok"), isNotNull(ev.work), eq(ev.attempts, 0));
  // Calls waiting only for room under the day's limit are checked ones.
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(ev).where(and(waiting, ne(ev.summary, say("log.callLimit", { max: limits.callsADay }))));
  if (n < limits.unconfirmed) return false;
  const [known] = await db.select({ id: ev.id }).from(ev).where(and(eq(ev.connectionId, connection.id), eq(ev.externalEventId, key), eq(ev.status, "ok"))).limit(1);
  return !known;
}

/** Calls the provider does not know: only the newest few lines are kept. */
async function trimUnknown(connectionId: string): Promise<void> {
  const ev = schema.connectorEvents;
  const unknown = and(callsOf(connectionId), eq(ev.status, "failed"), eq(ev.summary, say("log.callNotFound")));
  const old = db.select({ id: ev.id }).from(ev).where(unknown).orderBy(desc(ev.at), desc(ev.id)).offset(limits.unknownKept);
  await db.delete(ev).where(sql`${ev.id} in ${old}`);
}

/** Stores what is needed of the webhook and answers: the fetching happens later, so a slow or failing service loses nothing. */
async function store(connection: Connection, params: Record<string, string>): Promise<Response> {
  const refused = async (message: string, status: number) => {
    await logEvent({ connectionId: connection.id, direction: "in", status: "refused", summary: message });
    return answer(status, status === 200 ? { ok: true, skipped: true } : { ok: false, error: message });
  };
  let id: string;
  let work: object;
  if (connection.connectorKey === "exotel") {
    const sid = params.CallSid ?? "";
    if (!/^[A-Za-z0-9_-]{8,100}$/.test(sid)) return refused(say("log.callNotFound"), 400);
    [id, work] = [sid, { sid }];
  } else {
    const call = knowlarityCall(params);
    if (!call) return refused(say("log.noRecording"), 200);
    // Knowlarity has no record to check a call against: an address on another host is refused before anything is stored.
    const at = URL.canParse(call.recordingUrl) ? new URL(call.recordingUrl) : null;
    if (!at || !recordingAllowed("knowlarity", at)) return refused(say("log.recordingHost", { host: at?.hostname.slice(0, 100) ?? "" }), 200);
    [id, work] = [call.id, { call }];
  }
  if (await tooManyUnchecked(connection, `call:${id}`)) return answer(429, { ok: false, error: say("error.tooMany") });
  const added = await enqueue(connection, `call:${id}`, say("log.receivingCall"), work);
  return answer(200, added === "new" ? { ok: true } : { ok: true, duplicate: true });
}

/** Query string, then the body: form, multipart or JSON, whichever the provider sends. */
async function readParams(request: Request): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const put = (k: string, v: unknown) => {
    if ((typeof v === "string" || typeof v === "number") && k.length <= 100) out[k] = String(v).slice(0, 2000);
  };
  for (const [k, v] of new URL(request.url).searchParams) put(k, v);
  if (request.method === "GET") return out;
  const bytes = await cappedBytes(request, MAX_BODY);
  if (!bytes.length) return out;
  const type = request.headers.get("content-type") ?? "";
  if (type.includes("json")) for (const [k, v] of Object.entries((JSON.parse(new TextDecoder().decode(bytes)) ?? {}) as object)) put(k, v);
  else if (type.includes("multipart/")) for (const [k, v] of await new Response(new Uint8Array(bytes), { headers: { "content-type": type } }).formData()) put(k, v);
  else for (const [k, v] of new URLSearchParams(new TextDecoder().decode(bytes))) put(k, v);
  return out;
}

/** GET or POST /api/connectors/phone/[token]. */
export async function receiveCall(token: string, request: Request): Promise<Response> {
  const res = await atAddress(token, ["exotel", "knowlarity"], async (connection) => {
    if ((await hit(`phone-in:${connection.id}`, new Date(Math.floor(Date.now() / 60_000) * 60_000))) > PER_MINUTE) return answer(429, { ok: false, error: say("error.tooMany") });
    let params: Record<string, string>;
    try {
      params = await readParams(request);
    } catch (e) {
      return answer(isTooLarge(e) ? 413 : 400, { ok: false, error: say("error.unreadable") });
    }
    return store(connection, params);
  });
  return res ?? answer(401, { ok: false, error: say("error.notAccepted") });
}
