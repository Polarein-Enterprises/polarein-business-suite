/*
 * Round 10, Z1 to Z4: one organisation can't take every parsing place, strangers' form uploads have their own share, "busy" is
 * never a broken file, and a CSV is held to TB-12 (10 MB, 50,000 rows, 100 columns) inside the parsing process.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeImage } from "./heic";
import { ParseBusy, parseInWorker, PARSE_LIMITS, type Who } from "./parse-worker";
import { parseSpreadsheetBuffer } from "./spreadsheet";

const csv = { kind: "csv" as const, bytes: new TextEncoder().encode("a\n1\n"), header: true, maxRows: 10, maxColumns: 10 };
const state = () => (globalThis as { pbsParse?: { running: unknown[]; queue: unknown[] } }).pbsParse!;
const ask = (who: Who) => parseInWorker(csv, PARSE_LIMITS, who);
const busy = (r: PromiseSettledResult<unknown>) => r.status === "rejected" && r.reason instanceof ParseBusy;

test("one organisation holds one running and two waiting; another organisation and its forms have their own", { timeout: 90_000 }, async () => {
  const a = [1, 2, 3, 4].map(() => ask({ org: "A" }));
  assert.deepEqual([state().running.length, state().queue.length], [1, 2]);
  const forms = [1, 2, 3, 4].map(() => ask({ org: "A", form: true }));
  assert.deepEqual([state().running.length, state().queue.length], [2, 4], "forms don't use up the members' places");
  const b = [1, 2].map(() => ask({ org: "B" }));
  const got = await Promise.allSettled([...a, ...forms, ...b]);
  assert.deepEqual(got.map(busy), [false, false, false, true, false, false, false, true, false, false]);
  assert.equal(got.filter((r) => r.status === "fulfilled").length, 8);
  assert.deepEqual([state().running.length, state().queue.length], [0, 0]);
});

test("form uploads of every organisation together take one place, so members always find the other", { timeout: 90_000 }, async () => {
  const forms = ["A", "B", "C"].map((org) => ask({ org, form: true }));
  assert.equal(state().running.length, 1);
  const member = ask({ org: "D" });
  assert.equal(state().running.length, 2);
  await Promise.all([...forms, member]);
});

test("a HEIC that finds no place says busy, not broken", { timeout: 90_000 }, async () => {
  const held = [1, 2, 3].map(() => ask({ org: "H" }));
  // Any readable size passes the check before the queue.
  const box = (type: string, body: Buffer) => Buffer.concat([Buffer.from([0, 0, 0, body.length + 8]), Buffer.from(type), body]);
  const ispe = box("ispe", Buffer.from([0, 0, 0, 0, 0, 0, 0, 10, 0, 0, 0, 10]));
  const file = Buffer.concat([box("meta", Buffer.concat([Buffer.alloc(4), box("iprp", box("ipco", ispe))]))]);
  await assert.rejects(normalizeImage({ bytes: file, name: "x.heic", mime: "image/heic" }, { org: "H" }), /Try again in a minute/);
  await Promise.all(held);
});

const parse = (text: string) => parseSpreadsheetBuffer("a.csv", Buffer.from(text));

test("CSV: CR line ends, very long files and very wide text are stopped at the PRD's limits", { timeout: 90_000 }, async () => {
  for (const [what, text] of [["CR ends", "a\r".repeat(5_000_000)], ["130,000 rows", "a\n".repeat(130_000)], ["2 million rows", "a\n".repeat(2_000_000)]]) {
    await assert.rejects(parse(text), /more than 50,000 rows/, what);
  }
  await assert.rejects(parse(`${"h,".repeat(100)}h\n1`), /more than 100 columns/);
  await assert.rejects(parse("a\n".repeat(5 * 1024 * 1024 + 1)), /up to 10 MB/);
});

test("CSV: a file inside the limits is read, commas in quoted text and all", { timeout: 90_000 }, async () => {
  const header = Array.from({ length: 40 }, (_, i) => `c${i}`).join(",");
  const [wide] = await parse(`${header}\n${`${"x,".repeat(39)}x\n`.repeat(45_000)}`);
  assert.deepEqual([wide.rows.length, wide.headers.length], [45_000, 40]);
  const [quoted] = await parse(`a\n${`"${",".repeat(200)}"\n`.repeat(9000)}`);
  assert.equal(quoted.rows.length, 9000);
});

test("round 13 D3: one bad byte doesn't turn a UTF-8 file into mojibake; a Windows-1252 file is still read", { timeout: 60_000 }, async () => {
  const bad = (...parts: (string | number)[]) => Buffer.concat(parts.map((p) => (typeof p === "string" ? Buffer.from(p) : Buffer.from([p]))));
  const names = async (b: Buffer) => (await parseSpreadsheetBuffer("a.csv", b))[0].rows.map((r) => r.name);
  assert.deepEqual(await names(bad("﻿name\nZoë\nx", 0xff, "\n")), ["Zoë", "x�"]);
  assert.deepEqual(await names(bad("﻿name\nx", 0xff, "\n")), ["x�"]);
  assert.deepEqual(await names(bad("name\nZoë\nx", 0xff, "\n")), ["Zoë", "x�"]);
  assert.deepEqual(await names(bad("name\nZo", 0xeb, "\n")), ["Zoë"]);
});

test("round 13 D4: the separator is the one the first lines agree on, and a sep= line says it", { timeout: 60_000 }, async () => {
  const read = async (t: string) => (await parse(t))[0];
  const odd = await read("Name (first; last; other),Qty\nbolt,1\nnut,2\n");
  assert.deepEqual(odd.headers, ["Name (first; last; other)", "Qty"]);
  const semi = await read("a;b;c\n1,5;2,0;3\n4;5;6\n");
  assert.deepEqual([semi.headers, semi.rows[0].a], [["a", "b", "c"], "1,5"]);
  const said = await read("sep=;\nx, y, z;n\n1;2\n");
  assert.deepEqual([said.headers, said.rows.length, said.lines], [["x, y, z", "n"], 1, [3]]);
});
