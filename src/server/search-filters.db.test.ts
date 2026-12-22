/*
 * 7.7 SN-4 audit gaps (F12): the /search filters. Several teamspaces, a custom edited range, and meetings following the date filter
 * and the sort. Run alone: pnpm exec tsx --env-file=.env --test src/server/search-filters.db.test.ts
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { eq, sql } from "drizzle-orm";
import { meetings, pages } from "./db/schema";
import { as, bodyState, load, makeWorld } from "./search/test-world";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;

test("search filters: teamspaces, custom range, meetings by edited date", { skip, timeout: 120_000 }, async () => {
  const w = await makeWorld();
  const A = load<typeof import("./search-actions")>("search-actions");
  const I = load<typeof import("./search/index")>("search/index");
  try {
    const day = (d: string) => new Date(`${d}T12:00:00Z`);
    const page = await w.mk({ title: "ZZ tamarind home", body: bodyState(["tamarind"]) });
    const vault = await w.mk({ title: "ZZ tamarind vault", teamspaceId: w.secret.id, body: bodyState(["tamarind"]) });
    const [third] = [await w.mk({ title: "ZZ tamarind mine", teamspaceId: null, ownerId: w.member.id, body: bodyState(["tamarind"]) })];
    const meet = async (title: string, edited: string) => {
      const p = await w.mk({ title, lastEditedAt: day(edited), updatedAt: day(edited) });
      await w.db.insert(meetings).values({ id: p.id, workspaceId: w.A.id, mode: "notes_only", language: "en", ownerUserId: w.member.id, heldAt: day("2026-06-01") });
      return p;
    };
    const old = await meet("ZZ tamarind old meeting", "2026-01-10");
    const recent = await meet("ZZ tamarind new meeting", "2026-03-10");
    await I.sweepWorkspace(w.A.id, { force: true });
    // A meeting is found through meeting search only (plan Q9), so this fixture's page documents for them go.
    await w.db.execute(sql`delete from search_documents where page_id in (${old.id}, ${recent.id})`);
    await w.db.update(pages).set({ lastEditedAt: day("2026-02-10") }).where(eq(pages.id, page.id));
    await w.db.execute(sql`update search_documents set source_updated_at = ${day("2026-02-10").toISOString()}::timestamptz where workspace_id = ${w.A.id} and entity_type = 'page'`);

    as(w.member);
    const ids = async (o: object, types = ["page", "meeting"]) => {
      const r = await A.searchAll("tamarind", { types, ...o });
      assert.ok(r.ok, r.ok ? "" : r.error);
      return r.data.items.map((i) => i.id);
    };
    const has = (list: string[], p: { id: string }) => list.includes(p.id);

    let got = await ids({ teamspaceIds: [w.home.id, w.secret.id] });
    assert.ok(has(got, page) && has(got, vault) && !has(got, third) && !has(got, old), "results from the chosen teamspaces only");
    got = await ids({ teamspaceIds: [w.secret.id] });
    assert.deepEqual(got.filter((x) => [page.id, vault.id].includes(x)), [vault.id]);

    got = await ids({ editedFrom: "2026-03-01T00:00:00Z", editedTo: "2026-03-31T23:59:59Z" });
    assert.deepEqual(got, [recent.id], "meetings follow the edited range");
    got = await ids({ editedFrom: "2026-01-01T00:00:00Z", editedTo: "2026-02-28T23:59:59Z" });
    assert.ok(has(got, old) && has(got, page) && !has(got, recent));

    got = await ids({ sort: "edited", editedTo: "2026-12-01T00:00:00Z" });
    const order = got.filter((x) => [old.id, recent.id, page.id].includes(x));
    assert.deepEqual(order, [recent.id, page.id, old.id], "one date order across pages and meetings");
    const r = await A.searchAll("tamarind", { types: ["meeting"] });
    assert.ok(r.ok && r.data.items.every((i) => i.editedAt), "meetings carry their edited date");
  } finally {
    await w.db.delete(meetings).where(eq(meetings.workspaceId, w.A.id));
    await w.cleanup();
  }
});
