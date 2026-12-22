// 7.9 C8, C10: the audio kept on a device belongs to one person, does not stay for ever, and "stored" means committed.
// The real store functions over a small in-memory IndexedDB.
import assert from "node:assert/strict";
import { test } from "node:test";

const rows = new Map<string, Record<string, unknown>>();
let full = false;
const req = (result: unknown, tx: { oncomplete?: () => void; onabort?: () => void }, commit: () => boolean) => {
  const r: { result: unknown; onsuccess?: () => void; onerror?: () => void } = { result };
  setTimeout(() => (r.onsuccess?.(), setTimeout(() => (commit() ? tx.oncomplete?.() : tx.onabort?.()))));
  return r;
};
const db = {
  transaction: () => {
    const tx: { oncomplete?: () => void; onabort?: () => void; objectStore: () => unknown } = { objectStore: () => store };
    const key = (k: unknown[]) => JSON.stringify(k);
    const store = {
      put: (p: Record<string, unknown>) => req(true, tx, () => !full && Boolean(rows.set(key([p.recordingId, p.channel, p.seq]), p))),
      delete: (k: unknown[]) => req(undefined, tx, () => (rows.delete(key(k)), true)),
      getAll: () => req([...rows.values()], tx, () => true),
      index: () => ({ getAll: (id: string) => req([...rows.values()].filter((p) => p.recordingId === id), tx, () => true) }),
    };
    return tx;
  },
};
Object.assign(globalThis, {
  indexedDB: {
    open: () => {
      const r: { result: unknown; onsuccess?: () => void } = { result: db };
      setTimeout(() => r.onsuccess?.());
      return r;
    },
  },
});

const piece = (recordingId: string, seq: number, over: object = {}) => ({ recordingId, channel: "mic" as const, seq, session: 0, startMs: seq * 10_000, durationMs: 10_000, blob: new Blob(["x"]), ...over });
const DAY = 86_400_000;

test("stored means committed: a full disk aborts the transaction after the request succeeded", async () => {
  const s = await import("../../components/meetings/live/safety-store");
  s.setPieceOwner("u1");
  full = true;
  assert.equal(await s.putPiece(piece("r0", 0)), false);
  full = false;
  assert.equal(await s.putPiece(piece("r0", 0)), true);
  rows.clear();
});

test("another person on the same browser is never offered the audio; old audio and sent pieces go", async () => {
  const s = await import("../../components/meetings/live/safety-store");
  s.setPieceOwner("u1");
  await s.putPiece(piece("done", 0, { sent: true }));
  await s.putPiece(piece("left", 0, { sent: true }));
  await s.putPiece(piece("left", 1));
  await s.putPiece(piece("old", 0));
  rows.get(JSON.stringify(["old", "mic", 0]))!.at = Date.now() - 8 * DAY;
  s.setPieceOwner("u2");
  assert.deepEqual(await s.listPieces("left"), []);
  await s.sweepPieces();
  assert.deepEqual([...rows.values()].map((p) => `${p.recordingId}:${p.seq}`), ["left:0", "left:1"], "the first piece stays with the unsent one it is needed for");
  assert.equal(await s.clearForSignOut(), 0, "u2 has nothing unsent");
  s.setPieceOwner("u1");
  assert.equal((await s.listPieces("left")).length, 2);
  assert.equal(await s.clearForSignOut(), 1);
  assert.deepEqual([...rows.values()].map((p) => p.seq), [0, 1], "the first piece stays while the rest of its recording is unsent");
  await s.deletePiece({ recordingId: "left", channel: "mic", seq: 1 });
  await s.putPiece(piece("left", 1, { sent: true }));
  assert.equal(await s.clearForSignOut(), 0);
  assert.equal(rows.size, 0, "nothing unsent: every sent piece goes");
});
