import "server-only";
/*
 * Page bodies on the server: Yjs state <-> Markdown, HTML and BlockNote blocks (export, import, print,
 * history preview, built-in templates). The work runs in server/blocknote-worker.mjs, a worker thread,
 * because ServerBlockNoteEditor sets DOM globals and loads React's client build, which must not reach
 * the Next server itself.
 */
import type { PartialBlock } from "@blocknote/core";
import { statSync } from "node:fs";
import path from "node:path";
import type { Worker } from "node:worker_threads";
import { cleanHtml } from "@/lib/html-export";
import { AppError } from "@/server/app-error";
import { inTurn, type Turns, type Who } from "@/server/parse-worker";

type Pending = Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>;
type State = { worker: Worker; pending: Pending; next: number; mtime: number };
// Imports get workers of their own (one for each running place), so a slow file never holds up exports, print or public pages.
type Slot = "pbsBlocknote" | `pbsBlocknoteImport${number}`;
const g = globalThis as unknown as Partial<Record<Slot, State>>;
const FILE = path.join(process.cwd(), "server", "blocknote-worker.mjs");

function worker(slot: Slot) {
  const mtime = statSync(FILE).mtimeMs; // an edited worker file gets a fresh worker (dev keeps globalThis)
  const old = g[slot];
  if (old?.mtime === mtime) return old;
  void old?.worker.terminate();
  // Through getBuiltinModule so the bundler leaves the worker alone: Node loads the plain .mjs file itself.
  const { Worker: NodeWorker } = process.getBuiltinModule("node:worker_threads") as typeof import("node:worker_threads");
  const w = new NodeWorker(FILE);
  const pending: Pending = new Map();
  const state = { worker: w, pending, next: 1, mtime };
  w.on("message", ({ id, result, error }: { id: number; result?: unknown; error?: string }) => {
    const p = pending.get(id);
    pending.delete(id);
    if (error !== undefined) p?.reject(new Error(error));
    else p?.resolve(result);
  });
  const fail = (e: unknown) => {
    for (const p of pending.values()) p.reject(e instanceof Error ? e : new Error("The page converter stopped."));
    pending.clear();
    if (g[slot] === state) g[slot] = undefined;
  };
  w.on("error", fail);
  w.on("exit", fail);
  w.unref(); // after the listeners: adding a "message" listener refs the port again
  return (g[slot] = state);
}

function call<T>(op: string, arg: unknown, slot: Slot = "pbsBlocknote"): Promise<T> {
  const s = worker(slot);
  const id = s.next++;
  return new Promise<T>((resolve, reject) => {
    s.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
    s.worker.postMessage({ id, op, arg });
  });
}

const bytes = (v: Uint8Array | null) => (v ? new Uint8Array(v) : null);
export const stateToMarkdown = (state: Uint8Array | null | undefined) => call<string>("stateToMarkdown", state ?? null);
// Page content is co-editor controlled and BlockNote's exporters copy file/image/link URLs as they are, so every
// HTML that leaves here (public page, present, print, exports, templates) is cleaned once: no scripts, no on*
// handlers, no javascript:/data: URLs (see cleanHtml in src/lib/html-export.ts).
export const stateToHTML = async (state: Uint8Array | null | undefined) => cleanHtml(await call<string>("stateToHTML", state ?? null));
export const stateToBlocksHTML = async (state: Uint8Array | null | undefined) =>
  (await call<{ id: string; type: string; html: string }[]>("stateToBlocksHTML", state ?? null)).map((b) => ({ ...b, html: cleanHtml(b.html) }));
export const markdownToState = async (md: string) => bytes(await call<Uint8Array | null>("markdownToState", md));
const FILE_MS = 8_000;
const TOTAL_MS = 60_000;
const START_MS = 30_000; // loading a fresh worker, which is not the file's time
const TOO_SLOW = "This file took too long to read. Split it and import the parts.";
// On globalThis for the same reason as parse-worker.ts: each bundle has its own copy of this module.
const turns = globalThis as unknown as { pbsImportTurns?: Turns; pbsImportBusy?: Set<number> };
const importTurns = (turns.pbsImportTurns ??= { running: [], queue: [] });
const taken = (turns.pbsImportBusy ??= new Set());

/** The worker's answer within `ms`, or that worker is ended. Nothing else runs in it, so nothing else is lost. */
async function within<T>(slot: Slot, md: string, ms: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const done = call<T>("markdownToState", md, slot);
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new AppError("LIMIT", TOO_SLOW));
      void g[slot]?.worker.terminate();
      g[slot] = undefined;
    }, ms);
  });
  try {
    return await Promise.race([done, late]);
  } catch (e) {
    if (e instanceof AppError) throw e;
    throw new AppError("LIMIT", "This file couldn't be read. Split it and import the parts."); // the worker stopped
  } finally {
    clearTimeout(timer);
  }
}

/**
 * markdownToState for a file a person imports. The caller checks src/lib/md-limits.ts first; the time limit is the real guard.
 * Takes turns by organisation (ParseBusy when its places are full) and the clock starts when parsing starts.
 */
export function importMarkdownState(md: string, who: Who, ms = FILE_MS) {
  return inTurn(importTurns, who, async () => {
    let n = 0;
    while (taken.has(n)) n++;
    taken.add(n);
    try {
      const slot: Slot = `pbsBlocknoteImport${n}`;
      await within(slot, "", START_MS);
      return bytes(await within<Uint8Array | null>(slot, md, ms));
    } finally {
      taken.delete(n);
    }
  });
}

/** Every page of one import request, one after another, within a total time (waiting for places included). */
export async function importMarkdownPages(pages: string[], who: Who, { fileMs = FILE_MS, totalMs = TOTAL_MS } = {}) {
  const end = Date.now() + totalMs;
  const out: (Uint8Array | null)[] = [];
  const tooLong = () => new AppError("LIMIT", "This import is taking too long. Nothing was imported; import it in parts.");
  for (const md of pages) {
    const left = end - Date.now();
    if (left <= 0) throw tooLong();
    try {
      out.push(await importMarkdownState(md, who, Math.min(fileMs, left)));
    } catch (e) {
      throw left < fileMs && Date.now() >= end ? tooLong() : e;
    }
  }
  return out;
}
export const blocksToState = async (blocks: PartialBlock[]) => bytes(await call<Uint8Array | null>("blocksToState", blocks));
