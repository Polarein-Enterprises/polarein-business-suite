import assert from "node:assert/strict";
import meetingsText from "../../../messages/en/meetings.json" with { type: "json" };
import { test } from "node:test";
import { fitsLocalCap, inSendOrder, LOCAL_CAP_BYTES, mayDeleteLocal, needsStopConfirm, pieceHoles, sendVerdict, silenceGap } from "./capture-rules";

test("stop asks only under 30 seconds", () => {
  assert.equal(needsStopConfirm(0), true);
  assert.equal(needsStopConfirm(29_999), true);
  assert.equal(needsStopConfirm(30_000), false);
});

test("silence gap starts after 5 s without frames and spans the quiet time", () => {
  assert.equal(silenceGap(1_000, 60_000, 5_999), null);
  assert.deepEqual(silenceGap(1_000, 60_000, 6_000), { startMs: 60_000, endMs: 65_000 });
  assert.deepEqual(silenceGap(1_000, 60_000, 9_000), { startMs: 60_000, endMs: 68_000 });
});

test("local safety copy: the 500 MB cap", () => {
  assert.equal(fitsLocalCap(0, LOCAL_CAP_BYTES), true);
  assert.equal(fitsLocalCap(LOCAL_CAP_BYTES - 10, 11), false);
});

test("local safety copy: send order, acknowledgement, holes", () => {
  const p = (channel: string, seq: number, startMs = seq * 10_000) => ({ channel, seq, startMs, durationMs: 10_000 });
  assert.deepEqual(inSendOrder([p("tab", 1), p("mic", 1), p("mic", 0)]).map((x) => `${x.channel}${x.seq}`), ["mic0", "mic1", "tab1"]);
  assert.equal(sendVerdict(200, true), "ack"); // the only case that deletes the local copy as stored
  assert.equal(sendVerdict(200, false), "retry"); // hash mismatch: keep it
  assert.equal(sendVerdict(500, false), "retry");
  assert.equal(sendVerdict(409, false), "drop"); // recording closed: retrying can't help
  assert.deepEqual(pieceHoles([p("mic", 0), p("mic", 1), p("mic", 3)]), [{ channel: "mic", startMs: 20_000, endMs: 30_000 }]);
  assert.deepEqual(pieceHoles([p("mic", 0), p("mic", 1)]), []);
});

test("a refused piece stays on the device, and the recovery message says so", () => {
  assert.equal(mayDeleteLocal(sendVerdict(409, false)), false);
  assert.equal(mayDeleteLocal(sendVerdict(404, false)), false);
  assert.equal(mayDeleteLocal(sendVerdict(200, true)), true);
  assert.match(meetingsText.recover.late, /still saved on this device/);
});

test("M5: refused pieces become one file per recording and channel, in order", async () => {
  const { pieceFiles } = await import("./capture-rules");
  const p = (channel: string, seq: number, text: string) => ({ recordingId: "abcdefgh-1", channel, seq, startMs: seq * 1000, durationMs: 1000, blob: new Blob([text], { type: "audio/webm" }) });
  const files = pieceFiles([p("tab", 0, "t"), p("mic", 1, "B"), p("mic", 0, "A")]);
  assert.deepEqual(files.map((f) => f.name).sort(), ["recording-abcdefgh-mic-0.webm", "recording-abcdefgh-tab-0.webm"]);
  assert.equal(await files.find((f) => f.name.includes("mic"))!.blob.text(), "AB");
});

// The fixtures are MediaRecorder output of Chromium (fake microphone, 10 s pieces): the first piece and a later one.
for (const type of ["webm", "mp4"]) {
  test(`N4: refused ${type} pieces download as a file that opens, with the recorder's first piece in front`, async () => {
    const { readFileSync, mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
    const { execFileSync } = await import("node:child_process");
    const { tmpdir } = await import("node:os");
    const path = await import("node:path");
    const { pieceFiles } = await import("./capture-rules");
    const blob = (name: string) => new Blob([new Uint8Array(readFileSync(path.join(import.meta.dirname, "fixtures", name)))], { type: `audio/${type}` });
    const base = { recordingId: "abcdefgh-1", channel: "mic", durationMs: 10_000, session: 0 };
    // The first piece reached the server long ago; only the late one did not.
    const files = pieceFiles([{ ...base, seq: 0, startMs: 0, sent: true, blob: blob(`recorder-first.${type}`) }, { ...base, seq: 6, startMs: 60_000, blob: blob(`recorder-late.${type}`) }]);
    assert.equal(files.length, 1);
    const dir = mkdtempSync(path.join(tmpdir(), "pbs-n4-"));
    try {
      const file = path.join(dir, files[0].name);
      writeFileSync(file, new Uint8Array(await files[0].blob.arrayBuffer()));
      const wav = path.join(dir, "out.wav");
      execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-xerror", "-i", file, "-ac", "1", "-ar", "16000", wav]);
      assert.ok(readFileSync(wav).length > 4 * 32_000, "seconds of audio");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test("N4: nothing unsent, nothing to download; each recorder start is its own file", async () => {
  const { pieceFiles } = await import("./capture-rules");
  const p = (seq: number, session: number, sent: boolean, text: string) => ({ recordingId: "abcdefgh-1", channel: "mic", seq, session, sent, startMs: seq * 1000, durationMs: 1000, blob: new Blob([text], { type: "audio/webm" }) });
  assert.deepEqual(pieceFiles([p(0, 0, true, "A"), p(3, 3, true, "B")]), []);
  const files = pieceFiles([p(0, 0, true, "H"), p(2, 0, false, "a"), p(3, 3, true, "J"), p(4, 3, false, "b")]);
  assert.deepEqual(await Promise.all(files.map((f) => f.blob.text())), ["Ha", "Jb"]);
  assert.equal(new Set(files.map((f) => f.name)).size, 2);
});
