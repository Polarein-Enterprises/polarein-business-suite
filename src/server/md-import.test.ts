/*
 * Round 13, D1 and D2: Markdown imports take turns like Excel files do. One organisation's slow file costs only itself: each
 * running place has its own worker, the clock starts when parsing starts, only that worker is ended, and the others read "busy"
 * or go on. One request has a total time as well.
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { AppError } from "./app-error";
import { inTurn, ParseBusy } from "./parse-worker";

const req = createRequire(import.meta.url);
const so = req.resolve("server-only");
req.cache[so] = { id: so, filename: so, loaded: true, exports: {} } as never;

const g = globalThis as unknown as Record<string, { worker: { terminate: () => unknown } } | undefined> & { pbsImportTurns?: { running: unknown[]; queue: unknown[] } };
const slots = () => Object.keys(g).filter((k) => k.startsWith("pbsBlocknoteImport"));
after(() => slots().forEach((k) => void g[k]?.worker.terminate()));
const lib = () => import("./blocknote");
const SLOW = "A line of **ordinary** text with [a link](https://example.com).\n\n".repeat(2500);
const late = (e: unknown) => e instanceof AppError && e.code === "LIMIT" && /too long/.test(e.message);

test("one organisation's slow files end only its own worker; the others' pages are read", { timeout: 120_000 }, async () => {
  const { importMarkdownState } = await lib();
  const a = [1, 2, 3].map(() => importMarkdownState(SLOW, { org: "A" }, 100));
  const fourth = importMarkdownState("x", { org: "A" });
  const others = ["B", "C"].map((org) => importMarkdownState("Hello", { org }));
  await assert.rejects(fourth, ParseBusy);
  const slow = await Promise.allSettled(a);
  assert.ok(slow.every((r) => r.status === "rejected" && late(r.reason)), "A's own files are refused");
  for (const state of await Promise.all(others)) assert.ok(state && state.length > 0);
});

test("the clock starts when parsing starts, not while waiting for a place", { timeout: 60_000 }, async () => {
  const { importMarkdownState } = await lib();
  await importMarkdownState("warm", { org: "W" });
  const turns = () => g.pbsImportTurns!;
  let free!: () => void;
  const hold = new Promise<void>((r) => (free = r));
  const held = ["H1", "H2"].map((org) => inTurn(turns() as never, { org }, () => hold));
  const waiting = importMarkdownState("Hello", { org: "B" }, 1500);
  await new Promise((r) => setTimeout(r, 2500));
  free();
  assert.ok(await waiting);
  await Promise.all(held);
  assert.deepEqual([turns().running.length, turns().queue.length], [0, 0]);
});

test("a worker that dies reads as a plain refusal, never a raw error", { timeout: 60_000 }, async () => {
  const { importMarkdownState } = await lib();
  const reading = importMarkdownState(SLOW, { org: "D" });
  const killed = reading.catch((e: unknown) => e);
  await new Promise((r) => setTimeout(r, 400));
  for (const k of slots()) void g[k]?.worker.terminate();
  assert.ok((await killed) instanceof AppError);
  assert.ok(await importMarkdownState("after", { org: "D" }));
});

test("one request has a total time on top of the time per file", { timeout: 120_000 }, async () => {
  const { importMarkdownPages } = await lib();
  const pages = Array.from({ length: 50 }, () => SLOW.slice(0, 20_000));
  await assert.rejects(importMarkdownPages(pages, { org: "E" }, { fileMs: 8000, totalMs: 1500 }), (e) => e instanceof AppError && /in parts/.test(e.message));
  assert.equal((await importMarkdownPages(["a", "b"], { org: "E" })).length, 2);
});
