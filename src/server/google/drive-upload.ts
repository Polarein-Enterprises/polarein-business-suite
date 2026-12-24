/*
 * 7.5: one resumable upload to Google Drive, shared by "Move to Drive" (GW-13) and the upload paths of later phases (GW-5, GW-8).
 * The bytes stream in fixed 8 MiB chunks, so a file is never held whole in memory (only the chunk being sent is). md5 is computed
 * on the way. A dropped chunk asks Google how much it got and resends the rest of that chunk; a whole run can resume from a saved
 * session address (`resumeUri`) by re-reading the source from the start (the skipped bytes are still hashed). The finished file's
 * size and md5 are compared with Google's; a mismatch throws DriveUploadMismatch carrying the new file's id so the caller can trash
 * it. Every call goes through driveRequest (viewer's token, supportsAllDrives, no permissions endpoint). No "server-only".
 */
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { driveFailure, driveRequest, DriveError, type DriveDeps } from "./drive-client";
import type { PlatformCtx } from "../meetings/platforms";

export const UPLOAD_CHUNK = 8 * 1024 * 1024; // a multiple of 256 KiB, as Google requires
const UPLOAD_URL = "https://www.googleapis.com/upload/drive/v3/files";
const MAX_RESENDS = 4;

export type UploadSource = AsyncIterable<Uint8Array> | (() => ReadableStream<Uint8Array>);
export type UploadInput = {
  name: string;
  mime: string;
  size: number;
  folderId: string;
  /** Private to PBS's Google client; lets a retry find a file whose answer was lost. */
  appProperties?: Record<string, string>;
  source: UploadSource;
  /** A session address saved from an earlier run (onSession); the upload continues where Google stopped. */
  resumeUri?: string;
  /** Called once with the session address, so a crashed run can resume. */
  onSession?: (uri: string) => void | Promise<void>;
  /** Called with the bytes Google has confirmed, after each chunk. Throw to stop (cancel). */
  onProgress?: (done: number) => void | Promise<void>;
  /** Called with the new file's id the moment Google returns it, before the checks, so a retry never uploads twice. */
  onCreated?: (id: string) => void | Promise<void>;
  /** Test seam; default UPLOAD_CHUNK. */
  chunk?: number;
};
export type Uploaded = { id: string; md5: string; size: number };

export class DriveUploadMismatch extends Error {
  constructor(readonly id: string, message: string) {
    super(message);
  }
}

type Done = { id: string; md5Checksum?: string; size?: string };

async function* pieces(source: UploadSource): AsyncGenerator<Uint8Array> {
  const it = typeof source === "function" ? Readable.fromWeb(source() as never) : source;
  for await (const p of it) yield p;
}

const confirmedFrom = (res: Response) => {
  const m = /bytes=0-(\d+)/.exec(res.headers.get("range") ?? "");
  return m ? Number(m[1]) + 1 : 0;
};

export async function uploadToDrive(ctx: PlatformCtx, input: UploadInput, deps: DriveDeps = {}): Promise<Uploaded> {
  const { size } = input;
  const chunkSize = input.chunk ?? UPLOAD_CHUNK;
  // One time limit per request (a big file takes longer than any one of them). 308 is Google's "send more", not a redirect.
  // A chunk that got no answer is never sent again blindly: flush() first asks Google how much it holds (`lost: "fail"`).
  const slow = () => ({ timeoutMs: 120_000, redirect: "manual" as const, lost: "fail" as const });
  let uri = input.resumeUri;
  if (!uri) {
    const init = await driveRequest(ctx, UPLOAD_URL, { method: "POST", need: "save", query: { uploadType: "resumable", fields: "id,md5Checksum,size" }, headers: { "x-upload-content-type": input.mime, "x-upload-content-length": String(size) }, json: { name: input.name, mimeType: input.mime, parents: [input.folderId], appProperties: input.appProperties } }, deps);
    if (!init.ok) throw driveFailure(init.status, await init.json().catch(() => ({})));
    uri = init.headers.get("location") ?? "";
    if (!uri) throw new DriveError("GOOGLE_UNAVAILABLE", "Google didn't start the upload. Try again.");
    await input.onSession?.(uri);
  }
  const put = (headers: Record<string, string>, body?: Uint8Array) => driveRequest(ctx, uri!, { method: "PUT", need: "save", headers, body: body as BodyInit | undefined, ...slow() }, deps);
  const status = async () => {
    // The question itself changes nothing, so it keeps the usual retries and the short time limit.
    const r = await driveRequest(ctx, uri!, { method: "PUT", need: "save", headers: { "content-range": `bytes */${size}` }, redirect: "manual" }, deps);
    if (r.status === 308) return { confirmed: confirmedFrom(r) };
    if (!r.ok) throw driveFailure(r.status, await r.json().catch(() => ({}))); // a dead session (404/410) fails; the job starts over
    return { done: r };
  };

  let finished: Response | null = null;
  const md5 = createHash("md5");
  let sent = 0; // bytes Google has confirmed
  if (input.resumeUri && size > 0) {
    const s = await status();
    if (s.done) finished = s.done;
    else sent = s.confirmed;
  }
  let pos = 0; // bytes read from the source
  let buf: Buffer[] = [];
  let have = 0;

  async function flush() {
    const bytes = Buffer.concat(buf);
    const start = pos - bytes.length;
    buf = [];
    have = 0;
    if (start + bytes.length <= sent) return; // Google already has it (resumed run): hashed, not sent
    for (let tries = 0; ; tries++) {
      if (tries > MAX_RESENDS) throw new DriveError("GOOGLE_UNAVAILABLE", "Google is busy. Try again in a moment.");
      const from = Math.max(sent, start);
      const part = bytes.subarray(from - start);
      let res: Response | null = null;
      try {
        res = await put({ "content-range": `bytes ${from}-${from + part.length - 1}/${size}` }, part);
      } catch (e) {
        if (!(e instanceof DriveError && e.code === "GOOGLE_UNAVAILABLE") && !(e instanceof TypeError)) throw e;
      }
      if (res && (res.status === 200 || res.status === 201)) return void (finished = res);
      if (res && res.status === 308) sent = confirmedFrom(res);
      else if (res && res.status >= 400 && res.status < 500) throw driveFailure(res.status, await res.json().catch(() => ({})));
      else {
        // dropped chunk (network error, 5xx after the retries, or the session went stale): ask Google what it has
        const s = await status();
        if (s.done) return void (finished = s.done);
        sent = s.confirmed;
        if (sent < start) throw new DriveError("GOOGLE_UNAVAILABLE", "The upload lost its place. Try again.");
      }
      if (sent >= start + bytes.length) break;
    }
    await input.onProgress?.(sent);
  }

  if (size === 0) {
    const r = await put({ "content-length": "0" }, new Uint8Array(0));
    if (!r.ok) throw driveFailure(r.status, await r.json().catch(() => ({})));
    finished = r;
  } else if (!finished) {
    for await (const p of pieces(input.source)) {
      md5.update(p);
      buf.push(Buffer.from(p.buffer, p.byteOffset, p.byteLength));
      have += p.byteLength;
      pos += p.byteLength;
      while (have >= chunkSize && !finished) {
        // cut exactly one chunk off the front; the rest stays for the next
        const all = Buffer.concat(buf);
        const head = all.subarray(0, chunkSize);
        const rest = all.subarray(chunkSize);
        buf = [head];
        have = head.length;
        pos -= rest.length;
        await flush();
        pos += rest.length;
        buf = rest.length ? [rest] : [];
        have = rest.length;
      }
      if (finished) break;
    }
    if (!finished) {
      if (pos !== size) throw new DriveUploadMismatch("", `Read ${pos} bytes but expected ${size}.`);
      if (have) await flush();
    }
  }
  if (!finished) throw new DriveError("GOOGLE_UNAVAILABLE", "Google didn't confirm the upload. Try again.");
  const body = (await finished.json().catch(() => ({}))) as Done;
  if (!body.id) throw new DriveError("GOOGLE_UNAVAILABLE", "Google didn't confirm the upload. Try again.");
  await input.onCreated?.(body.id);
  let { md5Checksum, size: remoteSize } = body;
  if (!md5Checksum || remoteSize === undefined) {
    const g = await driveRequest(ctx, `/files/${encodeURIComponent(body.id)}`, { query: { fields: "md5Checksum,size" } }, deps);
    const j = (await g.json().catch(() => ({}))) as Done;
    md5Checksum = j.md5Checksum;
    remoteSize = j.size;
  }
  const local = md5.digest("hex");
  // A resumed run that skipped hashing nothing still hashed every byte; a finished-early session (done at status) hashed none.
  if (Number(remoteSize) !== size) throw new DriveUploadMismatch(body.id, `Google stored ${remoteSize} bytes, expected ${size}.`);
  if (size > 0 && pos === size && md5Checksum !== local) throw new DriveUploadMismatch(body.id, "Google's copy doesn't match the original.");
  return { id: body.id, md5: md5Checksum ?? local, size };
}
