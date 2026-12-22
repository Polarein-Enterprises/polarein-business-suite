/*
 * 7.9 AU-10 Exotel and Knowlarity: a call-end webhook becomes a "Phone call" meeting through the 7.3 upload pipeline, linked
 * to the client whose phone number it is. Neither provider signs its calls, so the address is a 256-bit token stored hashed.
 * Exotel also has a Call Details API: the webhook only names the call (CallSid) and everything used comes from Exotel itself,
 * fetched with the firm's key. Knowlarity has no such check: its recording is taken only from a knowlarity.com host.
 * The audio is deleted by the 7.3 pipeline once transcribed. No "server-only" import.
 */
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { translator } from "../../i18n/translator";
import { cappedBytes, isTooLarge } from "../../lib/capped-body";
import { db, schema } from "../db";
import { MeetingError } from "../meetings/core";
import type * as Meetings from "../meetings/service";
import { OutboundError, pinnedRequest } from "../net/pinned-request";
import { hit } from "../rate-count";
import { logEvent, markFailed, markOk, readSecrets, type Connection } from "./connections";
import { answer, atAddress, claim, clientByPhone, finishClaim, outbound, releaseClaim, runsAs } from "./inbound";

const say = translator(undefined, "connectors");

const MAX_BODY = 64 * 1024;
const PER_MINUTE = 120;
export const MAX_RECORDING = 100 * 1024 * 1024;
const CHUNK = 8 * 1024 * 1024;
const MAX_AGE_MS = 7 * 86_400_000;
const MAX_HOPS = 3;
const MAX_WAITING = 4;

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

/** A plain sentence for the log, and the answer: 200 stops the provider's retries, 500 asks for one. */
class Stop extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

async function download(provider: "exotel" | "knowlarity", from: string, secrets: Record<string, string>): Promise<Buffer> {
  let next = from;
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    let url: URL;
    try {
      url = new URL(next);
    } catch {
      throw new Stop(say("log.recordingFailed"), 200);
    }
    if (!recordingAllowed(provider, url)) throw new Stop(say("log.recordingHost", { host: url.hostname.slice(0, 100) }), 200);
    try {
      const res = await pinnedRequest(url.href, { headers: keyFor(provider, url, secrets), maxBytes: MAX_RECORDING, timeoutMs: 120_000 }, outbound);
      if (res.status !== 200) throw new Stop(say("log.recordingFailed"), 500);
      return res.body;
    } catch (e) {
      if (e instanceof OutboundError && e.code === "REDIRECT" && e.location) next = new URL(e.location, url).href;
      else if (e instanceof OutboundError) throw new Stop(say("log.recordingFailed"), e.code === "TOO_LARGE" ? 200 : 500);
      else throw e;
    }
  }
  throw new Stop(say("log.recordingFailed"), 200);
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

type Call = { id: string; recordingUrl: string; startedAt: Date; numbers: string[] };

/** A time without a zone is India's: both providers are Indian. Unreadable or in the future: now. */
export function callTime(raw: string | undefined, now = new Date()): Date {
  const s = (raw ?? "").trim().replace(" ", "T");
  const d = new Date(/(Z|[+-]\d\d:?\d\d)$/.test(s) ? s : `${s}+05:30`);
  return Number.isNaN(d.getTime()) || d > now ? now : d;
}

async function exotelCall(connection: Connection, params: Record<string, string>, secrets: Record<string, string>): Promise<Call | null> {
  const sid = params.CallSid ?? "";
  if (!/^[A-Za-z0-9_-]{8,100}$/.test(sid)) throw new Stop(say("log.callNotFound"), 400);
  let res;
  try {
    res = await pinnedRequest(exotelApi(connection.config as PhoneConfig, `Calls/${sid}.json`), { headers: { authorization: basic(secrets.apiKey!, secrets.apiToken!) } }, outbound);
  } catch (e) {
    if (e instanceof OutboundError) throw new Stop(say("error.providerDown", { name: "Exotel" }), 500);
    throw e;
  }
  if (res.status === 401 || res.status === 403) {
    await markFailed(connection.id, say("error.keysRefused", { name: "Exotel" }), { revoked: true });
    throw new Stop(say("error.keysRefused", { name: "Exotel" }), 500);
  }
  if (res.status === 404) throw new Stop(say("log.callNotFound"), 404);
  if (res.status !== 200) throw new Stop(say("error.providerDown", { name: "Exotel" }), 500);
  let call: Record<string, unknown>;
  try {
    call = (JSON.parse(res.body.toString("utf8")) as { Call: Record<string, unknown> }).Call;
    if (call.Sid !== sid) throw new Error("other call");
  } catch {
    throw new Stop(say("error.providerDown", { name: "Exotel" }), 500);
  }
  const text = (k: string) => (typeof call[k] === "string" ? (call[k] as string) : "");
  if (!text("RecordingUrl")) return null;
  const inbound = text("Direction") === "inbound";
  return { id: sid, recordingUrl: text("RecordingUrl"), startedAt: callTime(text("StartTime")), numbers: inbound ? [text("From")] : [text("To"), text("From")] };
}

/** Field names of Knowlarity's end-of-call webhook (their integration guide) and of their newer samples. */
function knowlarityCall(params: Record<string, string>): Call | null {
  const first = (...names: string[]) => names.map((n) => params[n]?.trim()).find((v) => v && v !== "None") ?? "";
  const recordingUrl = first("resource_url", "call_recording", "recording_url");
  if (!recordingUrl) return null;
  const id = first("uuid", "callid", "call_id") || createHash("sha256").update(recordingUrl).digest("hex");
  return { id: id.slice(0, 150), recordingUrl, startedAt: callTime(first("start_time")), numbers: [first("customer_number"), first("caller_id"), first("destination")].filter(Boolean) };
}

/** Recordings of one organisation are fetched one at a time, a few may wait: one busy firm does not take the memory of all. */
const turns = new Map<string, { tail: Promise<unknown>; size: number }>();
async function inTurn<T>(workspaceId: string, fn: () => Promise<T>): Promise<T> {
  const q = turns.get(workspaceId) ?? { tail: Promise.resolve(), size: 0 };
  if (q.size >= MAX_WAITING) throw new Stop(say("error.tooMany"), 503);
  turns.set(workspaceId, q);
  q.size++;
  const run = q.tail.then(fn);
  q.tail = run.catch(() => undefined);
  try {
    return await run;
  } finally {
    if (--q.size === 0) turns.delete(workspaceId);
  }
}

type Owner = NonNullable<Awaited<ReturnType<typeof runsAs>>>;
/** The 7.3 upload pipeline, handed in by the route: it reaches web-only files, and nothing here may for the collab process. */
export type Uploads = Pick<typeof Meetings, "startRecordingUpload" | "uploadRecordingChunk" | "completeRecordingUpload">;

/** The recording as a meeting, exactly as an uploaded one: start, pieces, complete. */
async function toMeeting(uploads: Uploads, user: Owner, call: Call, audio: Buffer, client: { id: string; title: string } | null, number: string | null) {
  const type = audioType(audio);
  if (!type) throw new Stop(say("log.notAudio"), 500);
  const { meetingId, recordingId } = await uploads.startRecordingUpload(user, {
    title: (client?.title ? say("phone.title", { name: client.title }) : say("phone.titleUnknown")).slice(0, 200),
    sourceName: `call.${type.ext}`,
    sizeBytes: audio.length,
    heldAt: call.startedAt,
    kind: "phone_call",
    phoneNumber: number?.slice(0, 40) ?? null,
    context: client ? { type: "client", id: client.id } : undefined,
    consent: true,
  });
  try {
    for (let seq = 0; seq * CHUNK < audio.length; seq++) {
      const bytes = audio.subarray(seq * CHUNK, (seq + 1) * CHUNK);
      await uploads.uploadRecordingChunk(user, recordingId!, { channel: "upload", seq, startMs: 0, durationMs: 0, mime: type.mime, sha256: createHash("sha256").update(bytes).digest("hex"), bytes });
    }
    await uploads.completeRecordingUpload(user, recordingId!);
  } catch (e) {
    await db.update(schema.pages).set({ deletedAt: new Date() }).where(eq(schema.pages.id, meetingId)); // half made: to the Trash
    throw e;
  }
  return meetingId;
}

async function handle(uploads: Uploads, connection: Connection, params: Record<string, string>): Promise<Response> {
  const provider = connection.connectorKey as "exotel" | "knowlarity";
  const config = connection.config as PhoneConfig;
  let key: string | null = null;
  const refused = async (message: string, status: number) => {
    await logEvent({ connectionId: connection.id, direction: "in", status: status < 500 ? "refused" : "failed", summary: message });
    return answer(status, status === 200 ? { ok: true, skipped: true } : { ok: false, error: message });
  };
  try {
    const secrets = await readSecrets(connection.id);
    if (!secrets) return refused(say("error.secretsUnreadable"), 409);
    const user = await runsAs(connection, config.tableId);
    if (!user) {
      await markFailed(connection.id, say("log.noAccess"), { revoked: true });
      return refused(say("log.noAccess"), 409);
    }
    const call = provider === "exotel" ? await exotelCall(connection, params, secrets) : knowlarityCall(params);
    if (!call) return refused(say("log.noRecording"), 200);
    if (Date.now() - call.startedAt.getTime() > MAX_AGE_MS) return refused(say("log.callTooOld"), 200);

    const id = `call:${call.id}`;
    const state = await claim(connection.id, id, say("log.receivingCall"));
    if (state === "done") return answer(200, { ok: true, duplicate: true });
    if (state === "busy") return answer(503, { ok: false, error: say("error.tooMany") });
    key = id;

    let client: Awaited<ReturnType<typeof clientByPhone>> = null;
    let number: string | null = call.numbers[0] ?? null;
    for (const n of call.numbers) {
      client = await clientByPhone(connection.workspaceId, config.tableId, config.phonePropId, n);
      if (client) {
        number = n;
        break;
      }
    }
    const meetingId = await inTurn(connection.workspaceId, async () => toMeeting(uploads, user, call, await download(provider, call.recordingUrl, secrets), client, number));
    await finishClaim(connection.id, id, say(client ? "log.callAdded" : "log.callAddedUnlinked"), [meetingId]);
    await markOk(connection.id);
    return answer(200, { ok: true });
  } catch (e) {
    // A meeting rule's message (size limit, no speech service) is a plain sentence; anything else is not shown or logged.
    const known = e instanceof Stop || e instanceof MeetingError;
    if (!known) console.error("[phone] receive", (e as Error).name);
    const message = known ? e.message : say("log.failed");
    const status = e instanceof Stop ? e.status : e instanceof MeetingError && e.code === "LIMIT" ? 503 : 500;
    if (key) await releaseClaim(connection.id, key);
    if (status !== 404 && status !== 400) await markFailed(connection.id, message);
    return refused(message, status);
  }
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
export async function receiveCall(token: string, request: Request, uploads: Uploads): Promise<Response> {
  const res = await atAddress(token, ["exotel", "knowlarity"], async (connection) => {
    if ((await hit(`phone-in:${connection.id}`, new Date(Math.floor(Date.now() / 60_000) * 60_000))) > PER_MINUTE) return answer(429, { ok: false, error: say("error.tooMany") });
    let params: Record<string, string>;
    try {
      params = await readParams(request);
    } catch (e) {
      return answer(isTooLarge(e) ? 413 : 400, { ok: false, error: say("error.unreadable") });
    }
    return handle(uploads, connection, params);
  });
  return res ?? answer(401, { ok: false, error: say("error.notAccepted") });
}
