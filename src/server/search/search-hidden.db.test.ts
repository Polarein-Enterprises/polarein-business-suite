/*
 * 7.7 phase 3 (Q12): text of a property hidden from any audience is searchable only by owners and admins, and a formula that
 * reads a hidden property is hidden too. Run alone: pnpm exec tsx --env-file=.env --test src/server/search/search-hidden.db.test.ts
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { eq, sql } from "drizzle-orm";
import { databaseProps } from "../db/schema";
import { as, load, makeWorld } from "./test-world";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;

test("search hidden fields: owners and admins only, formulas follow, snippets never leak, un-hiding reindexes", { skip, timeout: 120_000 }, async () => {
  const w = await makeWorld();
  try {
    const I = load<typeof import("./index")>("search/index");
    const S = load<typeof import("./workspace-search")>("search/workspace-search");
    const { db } = w;
    const search = (u: typeof w.owner, q: string) => S.searchWorkspace(u, q, { meetings: false });
    const ids = async (u: typeof w.owner, q: string) => (await search(u, q)).items.map((i) => i.id);

    const table = await w.mk({ title: "ZZ Staff", kind: "database" });
    const notes = await w.prop(table.id, "Notes", "text");
    const secret = await w.prop(table.id, "Rate", "text", { hiddenFrom: ["member", "guest"] });
    const guestOnly = await w.prop(table.id, "Contract", "text", { hiddenFrom: ["guest"] });
    const calc = await w.prop(table.id, "Calc", "formula", { config: { formula: { text: "prop('Rate')", deps: [secret.id] } } as never });
    const row = await w.mk({
      title: "ZZ Row one", parentId: table.id,
      props: { [notes.id]: "visible marigold", [secret.id]: "salaryxyz", [guestOnly.id]: "clauseabc" },
      computed: { [calc.id]: "derivedqrs" },
    });
    await I.sweepWorkspace(w.A.id, { force: true });

    // visible text: everyone who can open the row (guests can't open tables)
    for (const u of [w.owner, w.admin, w.member]) assert.deepEqual(await ids(u, "marigold"), [row.id]);
    assert.deepEqual(await ids(w.guest, "marigold"), []);

    // hidden text: owners and admins only
    for (const q of ["salaryxyz", "derivedqrs", "clauseabc"]) {
      assert.deepEqual(await ids(w.owner, q), [row.id], `owner finds ${q}`);
      assert.deepEqual(await ids(w.admin, q), [row.id], `admin finds ${q}`);
      assert.deepEqual(await ids(w.member, q), [], `member does not find ${q}`);
      assert.deepEqual(await ids(w.guest, q), [], `guest does not find ${q}`);
    }
    // a phrase and a prefix on hidden text behave the same way
    assert.deepEqual(await ids(w.member, "salary"), []);
    assert.deepEqual(await ids(w.admin, "salary"), [row.id]);

    // snippets: the member's never carries hidden text; an admin who matched only on hidden text sees it
    const mSnip = (await search(w.member, "marigold")).items[0].snippet.text;
    assert.ok(!/salaryxyz|clauseabc|derivedqrs/.test(mSnip));
    const aSnip = (await search(w.admin, "salaryxyz")).items[0].snippet;
    assert.match(aSnip.text, /salaryxyz/);
    assert.ok(aSnip.bold.length > 0);
    // the member's stored copy is not what an admin reads: the member's query row never selects hidden text
    const stored = await db.execute<{ t: string }>(sql`select tsv::text as t from search_documents where entity_id = ${row.id}`);
    assert.ok(![...stored][0].t.includes("salaryxyz"), "hidden words are not in the shared tsv");

    // un-hide "Rate" and "Calc": after reindexTable a member finds them
    await db.update(databaseProps).set({ hiddenFrom: [] }).where(eq(databaseProps.id, secret.id));
    await I.reindexTable(table.id);
    assert.deepEqual(await ids(w.member, "salaryxyz"), [row.id]);
    assert.deepEqual(await ids(w.member, "derivedqrs"), [row.id]);
    assert.deepEqual(await ids(w.member, "clauseabc"), [], "Contract is still hidden from guests, so still admin-only");
    assert.deepEqual(await ids(w.guest, "salaryxyz"), []);
    // hide it again: gone for the member on the next reindex
    await db.update(databaseProps).set({ hiddenFrom: ["member"] }).where(eq(databaseProps.id, secret.id));
    await I.reindexTable(table.id);
    assert.deepEqual(await ids(w.member, "salaryxyz"), []);
  } finally {
    await w.cleanup();
  }
});

test("hiding a field after indexing makes it admin-only at once, and the sweep catches a change made by any other path", { skip, timeout: 120_000 }, async () => {
  const w = await makeWorld();
  try {
    const I = load<typeof import("./index")>("search/index");
    const S = load<typeof import("./workspace-search")>("search/workspace-search");
    const H = load<typeof import("../hidden-field-actions")>("hidden-field-actions");
    const { db } = w;
    const ids = async (u: typeof w.owner, q: string) => (await S.searchWorkspace(u, q, { meetings: false })).items.map((i) => i.id);
    const table = await w.mk({ title: "ZZ Late", kind: "database" });
    const rate = await w.prop(table.id, "Rate", "text");
    const other = await w.prop(table.id, "Other", "text");
    const row = await w.mk({ title: "ZZ Late row", parentId: table.id, props: { [rate.id]: "latewordxyz", [other.id]: "sweepwordabc" } });
    await I.sweepWorkspace(w.A.id, { force: true });
    assert.deepEqual(await ids(w.member, "latewordxyz"), [row.id]);

    // through the action: no reindexTable call by hand
    as(w.admin);
    const r = await H.setFieldVisibility(rate.id, ["member"]);
    assert.ok(r.ok, "the action succeeds");
    assert.deepEqual(await ids(w.member, "latewordxyz"), [], "a member no longer finds it");
    assert.deepEqual(await ids(w.admin, "latewordxyz"), [row.id]);
    assert.ok(!(await S.searchWorkspace(w.member, "late", { meetings: false })).items.some((i) => /latewordxyz/.test(i.snippet.text)), "no snippet");

    // another path (a direct write) leaves the row stale: the normal pass rebuilds it, nobody calls reindexTable
    await db.update(databaseProps).set({ hiddenFrom: ["member"] }).where(eq(databaseProps.id, other.id));
    assert.deepEqual(await ids(w.member, "sweepwordabc"), [row.id], "still the old copy");
    assert.ok((await I.stalePageIds({ workspaceId: w.A.id })).includes(row.id), "the version changed, so the row is stale");
    await I.sweepWorkspace(w.A.id);
    assert.deepEqual(await ids(w.member, "sweepwordabc"), []);
    assert.deepEqual(await ids(w.admin, "sweepwordabc"), [row.id]);
  } finally {
    await w.cleanup();
  }
});

test("a file in a hidden Files column is findable by owners and admins only, and follows a later change", { skip, timeout: 120_000 }, async () => {
  const w = await makeWorld();
  try {
    const I = load<typeof import("./index")>("search/index");
    const S = load<typeof import("./workspace-search")>("search/workspace-search");
    const { db } = w;
    const fileId = randomUUID();
    const find = async (u: typeof w.owner, q: string) => (await S.searchWorkspace(u, q, { meetings: false, types: ["file"] })).items.map((i) => i.id);
    const table = await w.mk({ title: "ZZ Files table", kind: "database" });
    const fcol = await w.prop(table.id, "Docs", "files");
    const row = await w.mk({ title: "ZZ Files row", parentId: table.id, props: { [fcol.id]: [{ name: "ZZ payslipxyz.pdf", url: `/api/files/${fileId}` }] } });
    await db.execute(sql`insert into files (id, workspace_id, page_id, name, mime, size, storage_key, created_by) values (${fileId}, ${w.A.id}, ${row.id}, 'ZZ payslipxyz.pdf', 'application/pdf', 1, 'k', ${w.owner.id})`);
    await I.sweepWorkspace(w.A.id, { force: true });
    assert.deepEqual(await find(w.member, "payslipxyz"), [fileId], "open column: a member finds it");

    // hidden from members after indexing: the normal pass (no reindexTable) moves the name to the hidden half
    await db.update(databaseProps).set({ hiddenFrom: ["member"] }).where(eq(databaseProps.id, fcol.id));
    await I.sweepWorkspace(w.A.id);
    assert.deepEqual(await find(w.member, "payslipxyz"), []);
    assert.deepEqual(await find(w.member, "payslipxy"), [], "no prefix or spelling match either");
    assert.deepEqual(await find(w.admin, "payslipxyz"), [fileId]);
    assert.deepEqual(await find(w.owner, "payslipxyz"), [fileId]);

    // shown again
    await db.update(databaseProps).set({ hiddenFrom: [] }).where(eq(databaseProps.id, fcol.id));
    await I.sweepWorkspace(w.A.id);
    assert.deepEqual(await find(w.member, "payslipxyz"), [fileId]);
  } finally {
    await w.cleanup();
  }
});
