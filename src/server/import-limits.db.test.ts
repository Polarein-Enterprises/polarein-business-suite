/*
 * Markdown import limits (src/lib/md-limits.ts) through POST /api/pages/import, and the import worker's time stop.
 * Own workspaces "ZZ search A/B". Run alone: pnpm exec tsx --env-file=.env --test src/server/import-limits.db.test.ts
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { eq } from "drizzle-orm";
import { makeZip } from "../lib/zip";
import { pageDocs, pages } from "./db/schema";
import { as, makeWorld } from "./search/test-world";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const req = createRequire(`${process.cwd()}/src/server/x.ts`);

test("an import over a limit is refused before parsing; one under it goes in", { skip: !process.env.DATABASE_URL, timeout: 180_000 }, async () => {
  const w = await makeWorld();
  const route = req(`${process.cwd()}/src/app/api/pages/import/route.ts`) as typeof import("../app/api/pages/import/route");
  const { importMarkdownState } = req(`${process.cwd()}/src/server/blocknote.ts`) as typeof import("./blocknote");
  try {
    as(w.member);
    const send = async (name: string, data: string | Uint8Array) => {
      const form = new FormData();
      form.set("file", new File([data as BlobPart], name));
      const res = await route.POST(new Request("http://localhost/api/pages/import", { method: "POST", body: form }));
      return { status: res.status, json: (await res.json()) as { error?: string; id?: string; count?: number } };
    };
    const mine = () => w.db.select({ id: pages.id }).from(pages).where(eq(pages.createdBy, w.member.id));
    const before = (await mine()).length;

    let r = await send("ZZ big.md", "- item\n".repeat(6001));
    assert.equal(r.status, 400);
    assert.match(r.json.error!, /6,000 lines/);
    const zip = makeZip([{ name: "ZZ ok.md", data: new TextEncoder().encode("fine") }, { name: "ZZ deep.md", data: new TextEncoder().encode(`${">".repeat(40)} x`) }]);
    r = await send("ZZ.zip", zip);
    assert.equal(r.status, 400);
    assert.match(r.json.error!, /ZZ deep.*32 levels/);
    assert.equal((await mine()).length, before, "nothing from a refused import is kept");

    r = await send("ZZ fine.md", "# ZZ fine\n\n- one\n- two\n\nSome **words**.");
    assert.equal(r.status, 201);
    const [doc] = await w.db.select().from(pageDocs).where(eq(pageDocs.pageId, r.json.id!));
    assert.ok(doc.state.length > 0);

    // Z1: nothing in a .zip goes missing without a word: a table that can't be read, or too many of them, imports nothing.
    const at = (await mine()).length;
    const entry = (name: string, text: string) => ({ name, data: new TextEncoder().encode(text) });
    r = await send("ZZ t.zip", makeZip([entry("ZZ page.md", "x"), entry("ZZ long.csv", `a\n${Array.from({ length: 50_001 }, (_, i) => (i * 7919).toString(36)).join("\n")}`)]));
    assert.equal(r.status, 400);
    assert.match(r.json.error!, /ZZ long.*more than 50,000 rows/);
    r = await send("ZZ many.zip", makeZip(Array.from({ length: 21 }, (_, i) => entry(`ZZ t${i}.csv`, "a\n1\n"))));
    assert.equal(r.status, 400);
    assert.match(r.json.error!, /20 tables/);
    const { parseInWorker, PARSE_LIMITS } = req(`${process.cwd()}/src/server/parse-worker.ts`) as typeof import("./parse-worker");
    const task = { kind: "csv" as const, bytes: new TextEncoder().encode("a\n1\n"), maxRows: 10, maxColumns: 10 };
    const hold = () => [1, 2, 3].map(() => parseInWorker(task, PARSE_LIMITS, { org: w.A.id }));
    let held = hold();
    r = await send("ZZ busy.zip", makeZip([entry("ZZ page.md", "x"), entry("ZZ one.csv", "a\n1\n")]));
    await Promise.all(held);
    assert.equal(r.status, 503);
    assert.match(r.json.error!, /Try again in a minute/);
    assert.equal((await mine()).length, at, "no page or table from any of the three");
    // Z1: a HEIC upload that finds no place is told so, not that the photo is broken.
    const files = req(`${process.cwd()}/src/app/api/files/route.ts`) as typeof import("../app/api/files/route");
    const box = (type: string, body: Buffer) => Buffer.concat([Buffer.from([0, 0, 0, body.length + 8]), Buffer.from(type), body]);
    const ispe = box("ispe", Buffer.from([0, 0, 0, 0, 0, 0, 0, 10, 0, 0, 0, 10]));
    const heic = Buffer.concat([box("ftyp", Buffer.from("heic\0\0\0\0heic")), box("meta", Buffer.concat([Buffer.alloc(4), box("iprp", box("ipco", ispe))]))]);
    held = hold();
    const form = new FormData();
    form.set("file", new File([heic], "ZZ.heic", { type: "image/heic" }));
    const res = await files.POST(new Request("http://localhost/api/files", { method: "POST", body: form }));
    await Promise.all(held);
    assert.equal(res.status, 503);
    assert.match(((await res.json()) as { error: string }).error, /Try again in a minute/);

    // The stop behind the limits: the import worker is ended, and the next file still imports.
    await assert.rejects(importMarkdownState("- x\n".repeat(3000), { org: w.A.id }, 1), /took too long/);
    assert.ok((await importMarkdownState("after", { org: w.A.id }))!.length > 0);
  } finally {
    await w.cleanup();
  }
});
