/*
 * 7.7 phase 3: the indexer. Run alone: pnpm exec tsx --env-file=.env --test src/server/search/search-index.db.test.ts
 * Own organisations "ZZ search A/B", removed at the end.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { sql } from "drizzle-orm";
import { bodyState, load, makeWorld } from "./test-world";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;

test("indexer: page, row, file, trash, move, rebuild, orphans, status", { skip, timeout: 120_000 }, async () => {
  const w = await makeWorld();
  try {
    const I = load<typeof import("./index")>("search/index");
    const S = load<typeof import("./workspace-search")>("search/workspace-search");
    const Q = load<typeof import("./quick-search")>("search/quick-search");
    const Admin = load<typeof import("./admin")>("search/admin");
    const { as } = await import("./test-world");
    const { db } = w;
    const find = async (u: typeof w.owner, q: string, o = {}) => (await S.searchWorkspace(u, q, { meetings: false, ...o })).items;

    const page = await w.mk({ title: "ZZ Quarterly plan", body: bodyState(["budget zebrafish rollout"], { heading: "Roadmap" }) });
    const table = await w.mk({ title: "ZZ Clients", kind: "database" });
    const nameProp = await w.prop(table.id, "Notes", "text");
    const row = await w.mk({ title: "ZZ Acme Corp", parentId: table.id, props: { [nameProp.id]: "wholesale pomegranate" } });
    const [file] = await db.execute<{ id: string }>(sql`insert into files (workspace_id, page_id, name, mime, size, storage_key, created_by) values (${w.A.id}, ${page.id}, 'ZZ invoice-march.pdf', 'application/pdf', 10, 'zz-key', ${w.owner.id}) returning id`);

    // nothing yet
    assert.equal((await find(w.owner, "zebrafish")).length, 0);

    // loop pass with no quiet wait: finds everything touched recently
    const pass = await load<typeof import("../../../server/search-index")>("../../server/search-index").searchIndexPass(new Date(Date.now() - 3600_000), 0);
    assert.ok(pass.pages >= 3 && pass.files >= 1, JSON.stringify(pass));
    const [one] = await find(w.owner, "zebrafish");
    assert.equal(one.id, page.id);
    assert.equal(one.type, "page");
    assert.ok(one.snippet.bold.length > 0, "snippet marks the hit");
    assert.equal((await find(w.owner, "pomegranate"))[0].type, "row", "a row cell is found");
    assert.equal((await find(w.owner, "invoice"))[0].type, "file", "a file name is found");
    assert.equal((await find(w.owner, "roadmap"))[0].id, page.id, "a heading is body text");
    const sections = await db.execute<{ sections: unknown }>(sql`select sections from search_documents where entity_id = ${page.id}`);
    assert.deepEqual([...sections][0].sections, [{ text: "Roadmap" }]);

    // filters narrow
    assert.equal((await find(w.owner, "zz", { types: ["file"] })).every((i) => i.type === "file"), true);
    assert.equal((await find(w.owner, "zebrafish", { editedBy: w.member.id })).length, 0);
    assert.equal((await find(w.owner, "zebrafish", { editedBy: w.owner.id })).length, 1);
    assert.equal((await find(w.owner, "zebrafish", { teamspaceId: w.secret.id })).length, 0);
    assert.equal((await find(w.owner, "zebrafish", { editedFrom: new Date(Date.now() + 86_400_000) })).length, 0);

    // an edit is picked up (version changes), a stale doc is rebuilt
    await db.execute(sql`update pages set title = 'ZZ Quarterly plan v2', last_edited_at = now() + interval '1 second' where id = ${page.id}`);
    assert.deepEqual(await I.stalePageIds({ workspaceId: w.A.id }), [page.id]);
    await I.indexEntity("page", page.id);
    assert.equal((await find(w.owner, "v2")).length, 1);
    assert.deepEqual(await I.stalePageIds({ workspaceId: w.A.id }), []);

    // the quiet period: a page edited just now is not taken until it has been quiet
    await db.execute(sql`update pages set title = 'ZZ Quarterly plan v3', last_edited_at = now(), updated_at = now() where id = ${page.id}`);
    assert.deepEqual(await I.stalePageIds({ workspaceId: w.A.id, quietSeconds: 5 }), []);
    assert.deepEqual(await I.stalePageIds({ workspaceId: w.A.id, quietSeconds: 0 }), [page.id]);
    await I.indexEntity("page", page.id);

    // trash: gone from the very next search (query-time guard), then the document goes too
    await db.execute(sql`update pages set deleted_at = now() where id = ${page.id}`);
    assert.equal((await find(w.owner, "zebrafish")).length, 0);
    assert.equal((await find(w.owner, "invoice")).length, 0, "a file on a trashed page is gone too");
    assert.ok((await I.removeOrphans(w.A.id)) >= 1);
    await db.execute(sql`update pages set deleted_at = null where id = ${page.id}`);
    await I.indexEntity("page", page.id);
    assert.equal((await find(w.owner, "zebrafish")).length, 1, "restored page is findable again");

    // a page that becomes a row leaves one document
    await db.execute(sql`update pages set parent_id = ${table.id} where id = ${page.id}`);
    await I.indexEntity("page", page.id);
    const n = await db.execute<{ c: number }>(sql`select count(*)::int as c from search_documents where entity_id = ${page.id}`);
    assert.equal([...n][0].c, 1);
    await db.execute(sql`update pages set parent_id = null where id = ${page.id}`);

    // reindexTable
    await db.execute(sql`update pages set props = ${JSON.stringify({ [nameProp.id]: "kumquat" })}::jsonb where id = ${row.id}`);
    const re = await I.reindexTable(table.id);
    assert.equal(re.indexed, 2);
    assert.equal((await find(w.owner, "kumquat"))[0].id, row.id);
    assert.equal((await find(w.owner, "pomegranate")).length, 0);

    // rebuild: empty the index, press Rebuild, same results
    const before = (await find(w.owner, "zz")).map((i) => i.id).sort();
    await db.execute(sql`delete from search_documents where workspace_id = ${w.A.id}`);
    assert.equal((await find(w.owner, "zz")).length, 0);
    await assert.rejects(Admin.rebuildSearchIndex(w.member), /Only organisation owners and admins/);
    await assert.rejects(Admin.getSearchAdminStatus(w.member), /Only organisation owners and admins/);
    const done = await Admin.rebuildSearchIndex(w.admin);
    assert.ok(done.total >= 4);
    assert.deepEqual((await find(w.owner, "zz")).map((i) => i.id).sort(), before);
    const st = await Admin.getSearchAdminStatus(w.admin);
    assert.equal(st.status, "idle");
    assert.equal(st.documents, done.total);
    const audit = await db.execute<{ c: number }>(sql`select count(*)::int as c from audit_log where workspace_id = ${w.A.id} and action = 'search.rebuilt'`);
    assert.equal([...audit][0].c, 1);

    // a second rebuild while one is running is refused
    await db.execute(sql`update search_index_state set status = 'running', started_at = now() where workspace_id = ${w.A.id}`);
    await assert.rejects(Admin.rebuildSearchIndex(w.admin), /already running/);

    // quick search: top 8, Recent boost
    for (let i = 0; i < 10; i++) await w.mk({ title: `ZZ lantern ${i}`, body: bodyState(["lantern festival"]) });
    await I.sweepWorkspace(w.A.id);
    const quick = await Q.quickSearch(w.owner, "lantern");
    assert.equal(quick.items.length, 8);
    const all = await S.searchWorkspace(w.owner, "lantern", { meetings: false, limit: 50 });
    const last = all.items[all.items.length - 1];
    const boosted = await Q.quickSearch(w.owner, "lantern", { recentIds: [last.id] });
    assert.equal(boosted.items[0].id, last.id);
    assert.equal((await Q.quickSearch(w.owner, "")).items.length, 0);

    // cursor paging walks everything once, no repeats
    const seen = new Set<string>();
    let cursor: string | null = null;
    do {
      const r = await S.searchWorkspace(w.owner, "lantern", { meetings: false, limit: 4, cursor });
      for (const i of r.items) { assert.ok(!seen.has(i.id)); seen.add(i.id); }
      cursor = r.nextCursor;
    } while (cursor);
    assert.equal(seen.size, 10);
    void as;
  } finally {
    await w.cleanup();
  }
});
