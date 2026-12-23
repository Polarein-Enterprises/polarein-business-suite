import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { copyText } from "./copy";

/* A browser as small as the helper needs: execCommand fires the copy listener, like a real one. */
function fakeBrowser({ clipboard, exec }: { clipboard?: (v: string) => Promise<void>; exec?: boolean }) {
  const got = { written: "", prompted: "", selected: false };
  let listener: ((e: unknown) => void) | undefined;
  const area = { value: "", style: {}, setAttribute() {}, focus() {}, select: () => (got.selected = true), remove() {} };
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: clipboard ? { clipboard: { writeText: clipboard } } : {} });
  Object.assign(globalThis, {
    window: { prompt: (message: string, value: string) => (got.prompted = `${message}|${value}`) },
    document: {
      activeElement: null,
      body: { appendChild() {} },
      createElement: () => area,
      addEventListener: (_: string, f: (e: unknown) => void) => (listener = f),
      removeEventListener: () => (listener = undefined),
      execCommand: () => {
        if (!exec) return false;
        listener?.({ preventDefault() {}, stopImmediatePropagation() {}, clipboardData: { setData: (_: string, v: string) => (got.written = v) } });
        return true;
      },
    },
  });
  return got;
}
afterEach(() => {
  delete (globalThis as { window?: unknown }).window;
  delete (globalThis as { document?: unknown }).document;
});

test("uses the clipboard when there is one", async () => {
  let written = "";
  const got = fakeBrowser({ clipboard: async (v) => void (written = v) });
  assert.equal(await copyText("abc", "by hand"), true);
  assert.equal(written, "abc");
  assert.equal(got.prompted, "");
});

test("over plain http (no clipboard) copies the old way", async () => {
  const got = fakeBrowser({ exec: true });
  assert.equal(await copyText("abc", "by hand"), true);
  assert.equal(got.written, "abc");
  assert.equal(got.prompted, "");
});

test("a refused clipboard falls back to the old way", async () => {
  const got = fakeBrowser({ clipboard: () => Promise.reject(new Error("no")), exec: true });
  assert.equal(await copyText("abc", "by hand"), true);
  assert.equal(got.written, "abc");
});

test("when nothing works it says so, shows the text selected and returns false", async () => {
  const got = fakeBrowser({ exec: false });
  assert.equal(await copyText("abc", "by hand"), false);
  assert.equal(got.prompted, "by hand|abc");
});

test("no code reaches for navigator.clipboard except lib/copy.ts", () => {
  const src = join(process.cwd(), "src");
  const bad = (readdirSync(src, { recursive: true }) as string[])
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && f !== join("lib", "copy.ts"))
    .filter((f) => /navigator\??\.clipboard/.test(readFileSync(join(src, f), "utf8")));
  assert.deepEqual(bad, []);
});
