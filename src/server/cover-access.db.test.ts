/*
 * R38-4, R38-7: a cover, icon, photo or logo takes a file of ours only from someone who may open it, because whoever sees
 * that place then sees the file.
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { eq } from "drizzle-orm";
import { files, pages, teamspaces, users, workspaces } from "./db/schema";
import { as, load, makeWorld } from "./search/test-world";

after(() => (globalThis as unknown as { sql?: { end: () => Promise<void> } }).sql?.end());

test("R38: a cover, icon, photo or logo only takes a file its setter may open", async (t) => {
  const req = createRequire(`${process.cwd()}/src/server/x.ts`);
  const session = `${process.cwd()}/src/server/session.ts`;
  const w = await makeWorld();
  t.after(() => w.cleanup());
  req.cache[session]!.exports.getBaseUser = async () => null; // no "View as": the signed-in person
  const { db, owner, admin, member2 } = w;
  const file = async (pageId: string | null, by: string) =>
    (await db.insert(files).values({ workspaceId: w.A.id, pageId, createdBy: by, name: "zz.png", mime: "image/png", size: 10, storageKey: `zz/${Math.random()}` }).returning())[0]!;
  const url = (f: { id: string }) => `/api/files/${f.id}`;
  const priv = await w.mk({ ownerId: member2.id, teamspaceId: null, createdBy: member2.id });
  const theirs = url(await file(priv.id, member2.id));
  const loose = url(await file(null, member2.id)); // no page: only its uploader

  const C = load<typeof import("./covers")>("covers");
  const PT = load<typeof import("./page-tools")>("page-tools");
  const A = load<typeof import("./actions")>("actions");
  const S = load<typeof import("./settings-actions")>("settings-actions");
  const O = load<typeof import("./org-details-actions")>("org-details-actions");

  const mine = await w.mk({ ownerId: admin.id, teamspaceId: null, createdBy: admin.id });
  const refused = async (p: Promise<{ ok: boolean; error?: string }>, what: string) => assert.equal((await p).ok, false, what);
  const ok = async (p: Promise<{ ok: boolean; error?: string }>, what: string) => {
    const r = await p;
    assert.ok(r.ok, `${what}: ${r.error}`);
  };
  const setters = (as_: typeof owner, value: string, page: string) => [
    ["a page cover", () => PT.setPageCover(page, { coverUrl: value })],
    ["a teamspace cover", () => C.setTeamspaceCover(w.home.id, { coverUrl: value })],
    ["a teamspace icon", () => A.updateTeamspace(w.home.id, { iconUrl: value })],
    ["a new teamspace's icon", () => A.createTeamspace({ name: `ZZ new ${Math.random()}`, iconUrl: value })],
    ["a profile photo", () => S.setAvatar(value)],
    ["the organisation's logo", () => O.saveOrgGeneral({ details: { logoUrl: value } })],
  ] as const;

  for (const value of [theirs, loose]) {
    as(admin);
    for (const [what, set] of setters(admin, value, mine.id)) {
      if (what.startsWith("a teamspace")) as(owner);
      else as(admin);
      await refused(set(), what);
    }
  }
  assert.equal((await db.select().from(pages).where(eq(pages.id, mine.id)))[0]!.coverUrl, null);
  assert.equal((await db.select().from(teamspaces).where(eq(teamspaces.id, w.home.id)))[0]!.iconUrl, null);

  // A fresh upload is its uploader's to use.
  as(owner);
  const ownPage = await w.mk({ ownerId: owner.id, teamspaceId: null });
  const fresh = url(await file(null, owner.id));
  for (const [what, set] of setters(owner, fresh, ownPage.id)) await ok(set(), what);

  // What is already set stays, though the person saving can't open it: the forms send the old value along.
  await db.update(workspaces).set({ settings: { org: { logoUrl: theirs } } }).where(eq(workspaces.id, w.A.id));
  await db.update(teamspaces).set({ iconUrl: theirs, coverUrl: theirs }).where(eq(teamspaces.id, w.home.id));
  await db.update(pages).set({ coverUrl: theirs }).where(eq(pages.id, mine.id));
  await db.update(users).set({ settings: { avatarUrl: theirs } }).where(eq(users.id, admin.id));
  as(admin);
  const [admins] = await db.select().from(users).where(eq(users.id, admin.id));
  as(admins!);
  await ok(PT.setPageCover(mine.id, { coverUrl: theirs, coverPosition: 20 }), "the old page cover");
  await ok(S.setAvatar(theirs), "the old photo");
  await ok(O.saveOrgGeneral({ name: "ZZ search A", details: { logoUrl: theirs } }), "the old logo");
  as(owner);
  await ok(C.setTeamspaceCover(w.home.id, { coverUrl: theirs, coverPosition: 20 }), "the old teamspace cover");
  await ok(A.updateTeamspace(w.home.id, { iconUrl: theirs }), "the old teamspace icon");
});
