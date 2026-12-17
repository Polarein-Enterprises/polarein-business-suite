"use client";
/*
 * 7.3 MT-16 the safety copy on this device: every 10-second piece is written to IndexedDB before it is sent and
 * deleted once the server confirms it (same sha256). What is left after a closed tab is what "Recover recording" sends.
 * Never logs audio. No IndexedDB (private window, old browser): every call is a quiet no-op and the live upload still runs.
 */
const DB = "pbs-meeting-pieces";
export type StoredPiece = { recordingId: string; channel: "mic" | "tab"; seq: number; startMs: number; durationMs: number; blob: Blob };

let opened: Promise<IDBDatabase | null> | null = null;
const open = () =>
  (opened ??= new Promise((resolve) => {
    if (typeof indexedDB === "undefined") return resolve(null);
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => {
      const s = r.result.createObjectStore("pieces", { keyPath: ["recordingId", "channel", "seq"] });
      s.createIndex("rec", "recordingId");
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => resolve(null);
  }));

const run = async <T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | null> => {
  const db = await open();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const req = f(db.transaction("pieces", mode).objectStore("pieces"));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null); // quota or a closed database: the piece is simply not kept locally
    }
  });
};

/** True when the piece is now stored on this device. */
export const putPiece = async (p: StoredPiece) => (await run("readwrite", (s) => s.put(p))) !== null;
export const deletePiece = (p: Pick<StoredPiece, "recordingId" | "channel" | "seq">) => run("readwrite", (s) => s.delete([p.recordingId, p.channel, p.seq]));
export const listPieces = async (recordingId: string): Promise<StoredPiece[]> => (await run("readonly", (s) => s.index("rec").getAll(recordingId))) ?? [];
/** Bytes held for every recording on this device, for the 500 MB cap. */
export const usedBytes = async () => ((await run("readonly", (s) => s.getAll())) ?? []).reduce((n: number, p) => n + (p as StoredPiece).blob.size, 0);
