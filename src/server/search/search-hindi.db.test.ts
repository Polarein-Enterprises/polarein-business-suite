/*
 * 7.7 phase 3 (SN-2): Hindi and English through the real index, spelling fallback, and hostile query strings.
 * Run alone: pnpm exec tsx --env-file=.env --test src/server/search/search-hindi.db.test.ts
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { sql } from "drizzle-orm";
import { bodyState, load, makeWorld } from "./test-world";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;

test("search Hindi and English: variants, phrases, prefixes, spelling, hostile strings", { skip, timeout: 120_000 }, async () => {
  const w = await makeWorld();
  try {
    const I = load<typeof import("./index")>("search/index");
    const S = load<typeof import("./workspace-search")>("search/workspace-search");
    const { db } = w;
    const ids = async (q: string, o = {}) => (await S.searchWorkspace(w.owner, q, { meetings: false, ...o })).items.map((i) => i.id);

    const sweet = await w.mk({ title: "ZZ मिठाई की दुकान", body: bodyState(["दीवाली पर मिठाई और क़िला देखा। हँसी बहुत थी।"]) });
    const phrase = await w.mk({ title: "ZZ phrase page", body: bodyState(["the quick brown fox jumps"]) });
    const apart = await w.mk({ title: "ZZ apart page", body: bodyState(["quick red fox brown"]) });
    const english = await w.mk({ title: "ZZ Invoice schedule", body: bodyState(["Quarterly invoices for the O'Brien account"]) });
    await I.sweepWorkspace(w.A.id, { force: true });

    // Hindi
    assert.ok((await ids("मिठाई")).includes(sweet.id));
    assert.ok((await ids("मिठ")).includes(sweet.id), "prefix");
    assert.ok((await ids("किला")).includes(sweet.id), "nukta variant: क़िला matches किला");
    assert.ok((await ids("क़िला")).includes(sweet.id));
    assert.ok((await ids("हंसी")).includes(sweet.id), "anusvara matches the chandrabindu in हँसी");
    assert.ok((await ids("हँसी")).includes(sweet.id));
    assert.ok((await ids("बहुत थी।")).includes(sweet.id), "danda is dropped");
    assert.ok((await ids("दीवाली मिठाई")).includes(sweet.id), "two words");
    assert.ok(!(await ids("मिठाई समोसा")).includes(sweet.id), "every word must match");
    // mixed script query
    assert.ok((await ids("दुकान shop")).length === 0);

    // English, phrases and prefixes
    assert.deepEqual((await ids("\"quick brown\"")).sort(), [phrase.id]);
    assert.deepEqual((await ids("quick brown")).sort(), [phrase.id, apart.id].sort());
    assert.ok((await ids("QUART inv")).includes(english.id), "case and prefix");
    assert.ok((await ids("o'brien")).includes(english.id), "apostrophe splits into words");
    assert.ok((await ids("invoice")).includes(english.id));

    // 8 words, 200 characters
    const long = await S.searchWorkspace(w.owner, "a b c d e f g h i j k l", { meetings: false });
    assert.equal(long.truncated, true);
    assert.equal(long.words.length, 8);
    assert.equal((await S.searchWorkspace(w.owner, "x".repeat(500), { meetings: false })).truncated, true);

    // spelling: a typo in a 4+ letter word with few hits shows "Similar spelling"
    const typo = await S.searchWorkspace(w.owner, "Invoise", { meetings: false });
    assert.equal(typo.items.length, 0);
    assert.ok(typo.similar.some((i) => i.id === english.id), "Invoise suggests Invoice schedule");
    const exact = await S.searchWorkspace(w.owner, "invoice", { meetings: false });
    assert.equal(exact.similar.length, 0, "no suggestion when the word matched");
    assert.equal((await S.searchWorkspace(w.owner, "मिठाइ", { meetings: false })).similar.length, 0, "no spelling fallback for Hindi");

    // hostile strings: never an error, never extra results
    const hostile = [
      "'; drop table pages; --", "\" or 1=1 --", "a:* & b | !c", "(((", ")))", "'", "\\", "\\\\'", "<->", "&", "!", ":*", "%", "_", "*", "{}", "\u0000", "a\u0000b",
      "foo') or ('1'='1", "select * from users", "'; select pg_sleep(5); --", "\"\"", "\" \"", "$1", "${1}", "/**/", "ts:*", "-", "(a & b)",
    ];
    const before = await db.execute<{ c: number }>(sql`select count(*)::int as c from pages where workspace_id = ${w.A.id}`);
    for (const h of hostile) {
      const started = Date.now();
      const r = await S.searchWorkspace(w.owner, h, { meetings: false }).catch((e: Error) => assert.fail(`${JSON.stringify(h)} threw ${e.message}`));
      assert.ok(Date.now() - started < 2000, `${JSON.stringify(h)} was slow`);
      assert.ok(r.items.length <= 4, `${JSON.stringify(h)} matched too much`); // only 4 pages exist; short words prefix-match
    }
    const after_ = await db.execute<{ c: number }>(sql`select count(*)::int as c from pages where workspace_id = ${w.A.id}`);
    assert.equal([...after_][0].c, [...before][0].c, "no statement ran from a query string");
    // hostile filter values are parameters too; a malformed uuid matches nothing
    assert.deepEqual(await ids("invoice", { editedBy: "x' or '1'='1" }), []);
    assert.deepEqual(await ids("invoice", { teamspaceId: "1; drop table pages" }), []);
    // hostile cursor: ignored
    assert.ok((await S.searchWorkspace(w.owner, "invoice", { meetings: false, cursor: "'; drop table pages" })).items.length >= 1);

    // a title full of SQL is stored and found as plain words
    const evil = await w.mk({ title: "ZZ '); drop table pages; -- \" O'Hara", body: bodyState(["\\ ' \" ; --"]) });
    await I.indexEntity("page", evil.id);
    assert.ok((await ids("drop table")).includes(evil.id));
  } finally {
    await w.cleanup();
  }
});
