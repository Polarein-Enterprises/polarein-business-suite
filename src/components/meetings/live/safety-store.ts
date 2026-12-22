"use client";
/*
 * 7.3 MT-16 the safety copy on this device: every 10-second piece is written to IndexedDB before it is sent and
 * deleted once the server confirms it (same sha256). What is left after a closed tab is what "Recover recording" sends.
 * A piece belongs to the person who recorded it: nobody else is offered it, it goes after 7 days, and signing out
 * removes what the server already has. Never logs audio. No IndexedDB (private window, old browser): every call is a quiet no-op and the live upload still runs.
 */
const DB = "pbs-meeting-pieces";
export type StoredPiece = { recordingId: string; channel: "mic" | "tab"; seq: number; startMs: number; durationMs: number; blob: Blob; session?: number; sent?: boolean; user?: string; at?: number };

const KEEP_MS = 7 * 86_400_000;
let owner: string | undefined;
/** Who is signed in in this tab; set by the app shell (DeviceAudio). */
export const setPieceOwner = (userId: string) => void (owner = userId);
/** A recorder holds this lock while it records, so another tab does not clear the first pieces it may still need. */
export const recordingLock = (recordingId: string) => `pbs-recording-${recordingId}`;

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
      const tx = db.transaction("pieces", mode);
      const req = f(tx.objectStore("pieces"));
      // Done only when the transaction is: a full disk can still undo a request that reported success.
      tx.oncomplete = () => resolve(req.result);
      tx.onabort = () => resolve(null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null); // quota or a closed database: the piece is simply not kept locally
    }
  });
};

const all = async () => ((await run("readonly", (s) => s.getAll())) ?? []) as StoredPiece[];
const mine = (p: StoredPiece) => !p.user || !owner || p.user === owner;
const recordingNow = async (): Promise<Set<string>> => new Set(((await globalThis.navigator?.locks?.query())?.held ?? []).map((l) => l.name ?? ""));

/** Sent pieces go once their recording has nothing left to send (they are only there for what may still be refused). */
async function dropSent(pieces: StoredPiece[]) {
  const live = await recordingNow();
  const unsent = new Set(pieces.filter((p) => !p.sent).map((p) => p.recordingId));
  for (const p of pieces) if (p.sent && !unsent.has(p.recordingId) && !live.has(recordingLock(p.recordingId))) await deletePiece(p);
}

/** On start: audio older than 7 days goes, whoever's it is, and so does what the server already has. */
export async function sweepPieces(now = Date.now()) {
  const kept: StoredPiece[] = [];
  for (const p of await all()) {
    if (p.at === undefined) await run("readwrite", (s) => s.put({ ...p, at: now }));
    if (now - (p.at ?? now) > KEEP_MS) await deletePiece(p);
    else kept.push(p);
  }
  await dropSent(kept);
}

/** At sign-out: this person's sent pieces go. Returns how many pieces have not reached the server (they are kept). */
export async function clearForSignOut() {
  const own = (await all()).filter(mine);
  for (const p of own) if (p.sent) await deletePiece(p);
  return own.filter((p) => !p.sent).length;
}

/** Everything held for a recording, once nothing of it is left to send (the recorder starts' first pieces). */
export const dropIfAllSent = async (recordingId: string) => dropSent(await listPieces(recordingId));
/** True when the piece is now stored on this device. */
export const putPiece = async (p: StoredPiece) => (await run("readwrite", (s) => s.put({ ...p, user: p.user ?? owner, at: p.at ?? Date.now() }))) !== null;
export const deletePiece = (p: Pick<StoredPiece, "recordingId" | "channel" | "seq">) => run("readwrite", (s) => s.delete([p.recordingId, p.channel, p.seq]));
export const listPieces = async (recordingId: string): Promise<StoredPiece[]> => (((await run("readonly", (s) => s.index("rec").getAll(recordingId))) ?? []) as StoredPiece[]).filter(mine);
/** Bytes held for every recording on this device, for the 500 MB cap. */
export const usedBytes = async () => (await all()).reduce((n, p) => n + p.blob.size, 0);
