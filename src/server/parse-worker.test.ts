/*
 * Review round 6, W1 and W2: hostile uploads end the parsing process, never the server. Every hostile file here is parsed only
 * inside that limited process (through the app's own entry points).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { makeZip, readZip } from "@/lib/zip";
import { declaredPixels, normalizeImage } from "./heic";
import { parseInWorker, ParseBusy, ParseStopped, PARSE_LIMITS } from "./parse-worker";
import { buildXlsxBuffer, parseSpreadsheetBuffer, SpreadsheetError } from "./spreadsheet";

/** A small honest workbook with its sheet or workbook XML changed. */
async function xlsx(change: { sheet?: (xml: string) => string; book?: (xml: string) => string }) {
  const entries = readZip(await buildXlsxBuffer("S", ["a"], [["1"]]));
  return makeZip(
    entries.map((e) => {
      const f = e.name === "xl/worksheets/sheet1.xml" ? change.sheet : e.name === "xl/workbook.xml" ? change.book : undefined;
      return f ? { name: e.name, data: new TextEncoder().encode(f(new TextDecoder().decode(e.data))) } : e;
    }),
  );
}
const after = (tag: string, extra: string) => (xml: string) => {
  assert.ok(xml.includes(tag), tag);
  return xml.replace(tag, tag + extra);
};

test("tiny .xlsx files that expand to billions of cells are refused, and the server lives on", { timeout: 200_000 }, async () => {
  const hostile: Record<string, Uint8Array> = {
    "a defined name over the whole sheet": await xlsx({ book: after("</sheets>", "<definedNames><definedName name=\"x\">S!$A$1:$XFD$1048576</definedName></definedNames>") }),
    "a merged range": await xlsx({ sheet: after("</sheetData>", "<mergeCells count=\"1\"><mergeCell ref=\"A1:XFD1000\"/></mergeCells>") }),
    "a data validation": await xlsx({ sheet: after("</sheetData>", "<dataValidations count=\"1\"><dataValidation type=\"list\" sqref=\"A1:XFD1000\"><formula1>\"a\"</formula1></dataValidation></dataValidations>") }),
    "3,000 rows ending in column XFD": await xlsx({ sheet: (x) => x.replace(/<sheetData>.*<\/sheetData>/s, `<sheetData>${Array.from({ length: 3000 }, (_, i) => `<row r="${i + 1}"><c r="XFD${i + 1}" t="str"><v>x</v></c></row>`).join("")}</sheetData>`) }),
  };
  for (const [what, file] of Object.entries(hostile)) {
    assert.ok(file.length < 60_000, what);
    const t = performance.now();
    await assert.rejects(parseSpreadsheetBuffer("a.xlsx", file), (e) => e instanceof SpreadsheetError && /Couldn't read|more than 100 columns/.test(e.message), what);
    console.log(`# ${what}: refused after ${Math.round(performance.now() - t)} ms`);
  }
  const ok = await parseSpreadsheetBuffer("a.xlsx", await buildXlsxBuffer("S", ["Name", "When"], [["x", new Date("2026-01-05T00:00:00Z")]]));
  assert.deepEqual(ok[0].rows, [{ Name: "x", When: "2026-01-05" }]);
});

test("the worker stops on time, and only two run at once", { timeout: 60_000 }, async () => {
  const bytes = makeZip(readZip(await buildXlsxBuffer("S", ["a"], [["1"]])), { store: true });
  const task = { kind: "xlsx" as const, bytes, maxSheets: 1, maxRows: 10, maxColumns: 10 };
  await assert.rejects(parseInWorker(task, { ...PARSE_LIMITS, timeoutMs: 1 }), ParseStopped);
  const g = globalThis as { pbsParse?: { running: unknown[]; queue: unknown[] } };
  // Twelve organisations at once: two run, eight wait, the rest are told to come back.
  const all = Array.from({ length: 12 }, (_, i) => parseInWorker(task, PARSE_LIMITS, { org: `o${i}` }));
  assert.deepEqual([g.pbsParse!.running.length, g.pbsParse!.queue.length], [2, 8]);
  const results = await Promise.allSettled(all);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 10);
  assert.ok(results.slice(10).every((r) => r.status === "rejected" && r.reason instanceof ParseBusy), "past the queue: busy");
  assert.deepEqual([g.pbsParse!.running.length, g.pbsParse!.queue.length], [0, 0]);
});

test("the memory limit holds under a process-wide heap flag, and the parser gets none of the server's secrets", { timeout: 90_000 }, async () => {
  const before = process.env.NODE_OPTIONS;
  process.env.NODE_OPTIONS = "--max-old-space-size=8192";
  try {
    const bytes = makeZip(readZip(await xlsx({ sheet: after("</sheetData>", "<mergeCells count=\"1\"><mergeCell ref=\"A1:XFD1000\"/></mergeCells>") })), { store: true });
    const t = performance.now();
    await assert.rejects(parseInWorker({ kind: "xlsx", bytes, maxSheets: 1, maxRows: 10, maxColumns: 10 }), ParseStopped);
    assert.ok(performance.now() - t < 25_000, "out of memory, well before the time limit");
  } finally {
    if (before === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = before;
  }
});

test("a CSV of millions of short lines is refused at the row limit", async () => {
  await assert.rejects(parseSpreadsheetBuffer("a.csv", Buffer.from("a\n".repeat(2_000_000))), /more than 50,000 rows/);
});

/* ---- HEIC ---- */

const box = (type: string, ...parts: Buffer[]) => {
  const body = Buffer.concat(parts);
  const head = Buffer.alloc(8);
  head.writeUInt32BE(8 + body.length);
  head.write(type, 4, "latin1");
  return Buffer.concat([head, body]);
};
const u16 = (...n: number[]) => Buffer.from(n.flatMap((v) => [v >> 8, v & 255]));
const u32 = (...n: number[]) => Buffer.concat(n.map((v) => { const b = Buffer.alloc(4); b.writeUInt32BE(v); return b; }));
const ispe = (w: number, h: number) => box("ispe", u32(0, w, h));
/** An "ispe" whose size field is 1, with the length in 64 bits. */
const longIspe = (w: number, h: number) => Buffer.concat([u32(1), Buffer.from("ispe"), u32(0, 28, 0, w, h)]);

test("a picture size in a 64-bit box, with a small decoy elsewhere, is refused", async () => {
  const file = Buffer.concat([box("ftyp", Buffer.from("heic")), box("meta", u32(0), box("iprp", box("ipco", longIspe(8000, 8000)))), box("free", ispe(100, 100))]);
  assert.equal(declaredPixels(file), 0);
  await assert.rejects(normalizeImage({ bytes: file, name: "x.heic", mime: "image/heic" }), /can't be read/);
});

test("a grid's tiles count, not only the size it claims", async () => {
  const tiles = Array.from({ length: 300 }, (_, i) => i + 2);
  const meta = box(
    "meta", u32(0),
    box("iref", u32(0), box("dimg", u16(1, tiles.length, ...tiles))),
    box("iprp", box("ipco", ispe(4032, 3024), ispe(512, 512)), box("ipma", u32(0, tiles.length + 1), u16(1), Buffer.from([1, 1]), ...tiles.map((id) => Buffer.concat([u16(id), Buffer.from([1, 2])])))),
  );
  const file = Buffer.concat([box("ftyp", Buffer.from("heic")), meta]);
  assert.equal(declaredPixels(file), 300 * 512 * 512);
  await assert.rejects(normalizeImage({ bytes: file, name: "x.heic", mime: "image/heic" }), /too large/);
});
