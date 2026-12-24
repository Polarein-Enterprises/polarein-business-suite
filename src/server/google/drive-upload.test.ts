/* 7.5: the resumable upload against a fake Drive (no network, no database). */
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { test } from "node:test";
import { fakeUploadDrive, upDeps } from "./_fake-upload";
import { DriveUploadMismatch, uploadToDrive } from "./drive-upload";

const ctx = { workspaceId: "w", userId: "u", email: "u@example.com" };
const data = randomBytes(35);
const md5 = createHash("md5").update(data).digest("hex");
async function* slices(b: Buffer, n = 7) {
  for (let i = 0; i < b.length; i += n) yield new Uint8Array(b.subarray(i, i + n));
}
const input = (source: Parameters<typeof uploadToDrive>[1]["source"]) => ({ name: "a.bin", mime: "application/octet-stream", size: data.length, folderId: "folder1", source, chunk: 10 });

test("streams in fixed chunks, checks size and md5", async () => {
  const d = fakeUploadDrive();
  const seen: number[] = [];
  const r = await uploadToDrive(ctx, { ...input(slices(data)), onProgress: (n) => void seen.push(n) }, upDeps(d));
  assert.equal(r.md5, md5);
  assert.deepEqual(d.files.get(r.id)!.bytes, data);
  assert.deepEqual(seen, [10, 20, 30]); // the last chunk finishes the file
  const puts = d.calls.filter((c) => c.range).map((c) => c.range);
  assert.deepEqual(puts, ["bytes 0-9/35", "bytes 10-19/35", "bytes 20-29/35", "bytes 30-34/35"]);
  assert.ok(d.calls.every((c) => !/permissions/.test(c.url)));
});

test("a dropped chunk resumes from what Google got, without a second file", async () => {
  const d = fakeUploadDrive({ dropPut: 4 }); // the first chunk's PUT fails through every retry, after half of it arrived
  const r = await uploadToDrive(ctx, input(slices(data)), upDeps(d));
  assert.deepEqual(d.files.get(r.id)!.bytes, data);
  assert.equal(d.uploads(), 1);
  assert.ok(d.calls.some((c) => c.range === "bytes */35"), "asked Google how much it had");
  assert.ok(d.calls.some((c) => c.range === "bytes 5-9/35"), "resent only the missing part of the chunk");
});

test("a chunk with no answer is not sent again blindly: the next call asks Google how much arrived", async () => {
  const d = fakeUploadDrive({ dropPut: 1 });
  const r = await uploadToDrive(ctx, input(slices(data)), upDeps(d));
  assert.deepEqual(d.files.get(r.id)!.bytes, data);
  assert.deepEqual(d.calls.filter((c) => c.range).map((c) => c.range).slice(0, 3), ["bytes 0-9/35", "bytes */35", "bytes 5-9/35"]);
});

test("a saved session address continues where Google stopped", async () => {
  const d = fakeUploadDrive();
  const stop = new Error("stop");
  let uri = "";
  await assert.rejects(uploadToDrive(ctx, { ...input(slices(data)), onSession: (u) => void (uri = u), onProgress: (n) => { if (n >= 20) throw stop; } }, upDeps(d)), stop);
  const r = await uploadToDrive(ctx, { ...input(slices(data)), resumeUri: uri }, upDeps(d));
  assert.equal(d.uploads(), 1, "no second session");
  assert.deepEqual(d.files.get(r.id)!.bytes, data);
});

test("a source given as a stream function works, and a wrong checksum throws with the new id", async () => {
  const d = fakeUploadDrive({ badMd5: true });
  const stream = () => new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array(data)); c.close(); } });
  await assert.rejects(uploadToDrive(ctx, input(stream), upDeps(d)), (e: unknown) => e instanceof DriveUploadMismatch && e.id === "up-1");
});
