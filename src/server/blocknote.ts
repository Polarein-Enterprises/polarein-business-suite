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

type Pending = Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>;
type State = { worker: Worker; pending: Pending; next: number; mtime: number };
// Imports get a worker of their own, so a slow file never holds up exports, print or public pages.
type Slot = "pbsBlocknote" | "pbsBlocknoteImport";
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
const IMPORT_MS = 15_000;
/**
 * markdownToState for a file a person imports. The caller checks src/lib/md-limits.ts first; this stops a shape
 * the limits missed: the import worker is ended after 15 s and the file refused.
 */
export async function importMarkdownState(md: string, ms = IMPORT_MS) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const done = call<Uint8Array | null>("markdownToState", md, "pbsBlocknoteImport");
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new AppError("LIMIT", "This file took too long to read. Split it and import the parts."));
      void g.pbsBlocknoteImport?.worker.terminate();
      g.pbsBlocknoteImport = undefined;
    }, ms);
  });
  try {
    return bytes(await Promise.race([done, late]));
  } finally {
    clearTimeout(timer);
  }
}
export const blocksToState = async (blocks: PartialBlock[]) => bytes(await call<Uint8Array | null>("blocksToState", blocks));
