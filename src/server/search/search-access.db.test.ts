/*
 * 7.7 phase 3: who may find what. Run alone: pnpm exec tsx --env-file=.env --test src/server/search/search-access.db.test.ts
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { sql } from "drizzle-orm";
import { bodyState, load, makeWorld } from "./test-world";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;

test("search access: members, restricted pages, private teamspaces, guests, comments, two organisations, limit after access", { skip, timeout: 120_000 }, async () => {
  const w = await makeWorld();
  try {
    const I = load<typeof import("./index")>("search/index");
    const S = load<typeof import("./workspace-search")>("search/workspace-search");
    const { db } = w;
    const find = async (u: typeof w.owner, q: string, o = {}) => (await S.searchWorkspace(u, q, { meetings: false, ...o })).items.map((i) => i.id);

    const open = await w.mk({ title: "ZZ open plan", body: bodyState(["saffron shipment"]) });
    const lockedPage = await w.mk({ title: "ZZ locked plan", accessRestricted: true, body: bodyState(["saffron secret"]) });
    const child = await w.mk({ title: "ZZ locked child", parentId: lockedPage.id, body: bodyState(["saffron child"]) });
    const inSecret = await w.mk({ title: "ZZ secret teamspace plan", teamspaceId: w.secret.id, body: bodyState(["saffron vault"]) });
    const guestFileId = randomUUID(); // the guest's copy of the page shows this file; the internal one is on the same page but shown nowhere
    const shared = await w.mk({ title: "ZZ shared with guest", body: bodyState(["saffron guest copy", `/api/files/${guestFileId}`], { comment: "internalcommentxyz" }) });
    const sharedParent = await w.mk({ title: "ZZ shared parent", body: bodyState(["saffron parent"]) });
    const sharedKid = await w.mk({ title: "ZZ kid of shared parent", parentId: sharedParent.id, body: bodyState(["saffron kid"]) });
    const table = await w.mk({ title: "ZZ saffron table", kind: "database" });
    const row = await w.mk({ title: "ZZ saffron row", parentId: table.id });
    const mine = await w.mk({ title: "ZZ my own saffron", teamspaceId: null, ownerId: w.member.id, body: bodyState(["saffron private notes"]) });
    await db.execute(sql`insert into files (id, workspace_id, page_id, name, mime, size, storage_key, created_by) values (${guestFileId}, ${w.A.id}, ${shared.id}, 'ZZ saffron-guest.pdf', 'application/pdf', 1, 'k1', ${w.owner.id}), (${randomUUID()}, ${w.A.id}, ${shared.id}, 'ZZ saffron-internal.pdf', 'application/pdf', 1, 'k4', ${w.owner.id}), (${randomUUID()}, ${w.A.id}, ${open.id}, 'ZZ saffron-open.pdf', 'application/pdf', 1, 'k2', ${w.owner.id}), (${randomUUID()}, ${w.A.id}, null, 'ZZ saffron-loose.pdf', 'application/pdf', 1, 'k3', ${w.admin.id})`);
    await w.share(shared.id, w.guest.id, "view");
    await w.share(sharedParent.id, w.guest.id, "view");
    const bPage = await w.mk({ title: "ZZ B saffron", workspaceId: w.B.id, teamspaceId: w.bHome.id, createdBy: w.bOwner.id, body: bodyState(["saffron elsewhere"]) });
    await I.sweepWorkspace(w.A.id, { force: true });
    await I.sweepWorkspace(w.B.id, { force: true });

    // a member: open pages, own page, not the restricted page or its child, not the private teamspace
    const m = await find(w.member, "saffron", { limit: 50 });
    for (const id of [open.id, shared.id, sharedParent.id, sharedKid.id, table.id, row.id, mine.id, inSecret.id]) assert.ok(m.includes(id), `member finds ${id}`);
    assert.ok(!m.includes(lockedPage.id) && !m.includes(child.id), "restricted page and its child hidden from a member");
    // member2 is not in the private teamspace and cannot see member's own page
    const m2 = await find(w.member2, "saffron", { limit: 50 });
    assert.ok(!m2.includes(inSecret.id), "private teamspace page hidden from a non-member");
    assert.ok(!m2.includes(mine.id), "another person's My pages page is hidden");
    assert.ok(m2.includes(open.id));
    // sharing the restricted page to member2 makes it findable (the same access as opening it)
    await w.share(lockedPage.id, w.member2.id, "view");
    assert.ok((await find(w.member2, "saffron", { limit: 50 })).includes(lockedPage.id));

    // a guest (client): exact shares only
    const g = await find(w.guest, "saffron", { limit: 50 });
    assert.deepEqual(new Set(g.filter((x) => [open.id, lockedPage.id, child.id, inSecret.id, shared.id, sharedParent.id, sharedKid.id, table.id, row.id, mine.id].includes(x))), new Set([shared.id, sharedParent.id]));
    assert.ok(!g.includes(sharedKid.id), "a guest does not get children of a shared page");
    assert.ok(!g.includes(row.id) && !g.includes(table.id), "no tables or rows for a guest");
    const gFiles = (await S.searchWorkspace(w.guest, "saffron", { meetings: false, types: ["file"] })).items;
    assert.deepEqual(gFiles.map((f) => f.title), ["ZZ saffron-guest.pdf"], "a guest finds only files their copy of a shared page shows");

    // a file with no page belongs to its uploader alone
    const looseTitles = async (u: typeof w.owner) => (await S.searchWorkspace(u, "saffron", { meetings: false, types: ["file"], limit: 50 })).items.map((f) => f.title);
    assert.ok((await looseTitles(w.admin)).includes("ZZ saffron-loose.pdf"));
    assert.ok(!(await looseTitles(w.member)).includes("ZZ saffron-loose.pdf"));

    // internal comment text never matches (guest, member, or owner)
    for (const u of [w.guest, w.member, w.owner]) assert.deepEqual(await find(u, "internalcommentxyz"), [], "comment text is not indexed");

    // two organisations never mix
    assert.ok(!(await find(w.owner, "saffron", { limit: 50 })).includes(bPage.id));
    assert.ok(!(await find(w.owner, "elsewhere")).length);
    assert.deepEqual(await find(w.bOwner, "elsewhere"), [bPage.id]);
    assert.ok(!(await find(w.bOwner, "saffron", { limit: 50 })).includes(open.id));
    // filters can't cross organisations either
    assert.deepEqual(await find(w.bOwner, "saffron", { teamspaceId: w.home.id }), []);

    // trashed: gone for everyone on the next search
    await db.execute(sql`update pages set deleted_at = now() where id = ${open.id}`);
    assert.ok(!(await find(w.member, "saffron", { limit: 50 })).includes(open.id));

    // the limit applies after access: 60 hidden strong matches do not starve a member of 3 visible weaker ones
    for (let i = 0; i < 60; i++) await w.mk({ title: `ZZ needle needle ${i}`, teamspaceId: w.secret.id, body: bodyState(["needle needle needle needle needle"]) });
    for (let i = 0; i < 3; i++) await w.mk({ title: `ZZ plain ${i}`, body: bodyState(["a needle somewhere"]) });
    await I.sweepWorkspace(w.A.id);
    const r = await S.searchWorkspace(w.member2, "needle", { meetings: false, limit: 3 });
    assert.equal(r.items.length, 3);
    assert.equal(r.nextCursor, null, "nothing more for this person; no hint of the 60 they can't open");
    assert.ok(r.items.every((i) => i.title.startsWith("ZZ plain")));
    assert.equal(Object.keys(r).includes("total"), false);
  } finally {
    await w.cleanup();
  }
});
