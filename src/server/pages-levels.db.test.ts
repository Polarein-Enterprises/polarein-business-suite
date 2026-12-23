/*
 * The many-pages rule (pageLevels, openPageIds, what the sidebar lists) held against the one-page rule (pageAccess) for
 * every person and every page of a mixed workspace: teamspace roles and caps, My pages, table rows, restricted pages,
 * meetings, trash, shares to people, teamspaces, teams and the whole workspace, ended shares, guests and viewers.
 * Run alone: pnpm exec tsx --env-file=.env --test src/server/pages-levels.db.test.ts
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, test } from "node:test";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;
const req = createRequire(`${process.cwd()}/src/server/x.ts`);
const stub = (id: string, exports: object) => {
  const f = id.startsWith(".") ? `${process.cwd()}/src/server/${id.slice(2)}.ts` : req.resolve(id);
  req.cache[f] = { id: f, filename: f, loaded: true, exports } as never;
};
stub("server-only", {});
const load = <T,>(p: string) => req(`${process.cwd()}/${p}`) as T;

test("levels of many pages at once match the one-page rule", { skip, timeout: 600_000 }, async () => {
  const { db, schema } = load<typeof import("./db")>("src/server/db/index.ts");
  const P = load<typeof import("./pages")>("src/server/pages.ts");
  const { pages, users, workspaces, teamspaces, teamspaceMembers, teams, teamMembers, pageShares, meetings } = schema;
  const tag = `zz-levels-${Date.now()}`;
  const [ws] = await db.insert(workspaces).values({ name: `ZZ ${tag}` }).returning();
  let seed = 7;
  const rand = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2147483648), Math.floor((seed / 2147483648) * n));
  const pick = <T,>(list: readonly T[]) => list[rand(list.length)];

  const roles = ["owner", "member", "member", "member", "member", "member", "guest", "guest"] as const;
  const people = await db.insert(users).values(roles.map((role, i) => ({ workspaceId: ws.id, email: `u${i}-${tag}@example.com`, name: `ZZ u${i}`, role }))).returning();
  const spaces = await db.insert(teamspaces).values([0, 1, 2].map((i) => ({ workspaceId: ws.id, name: `ZZ ts${i} ${tag}`, createdBy: people[0].id, memberLevel: i === 1 ? ("view" as const) : null }))).returning();
  const memberships = spaces.flatMap((ts) => people.flatMap((u) => (rand(3) ? [{ teamspaceId: ts.id, userId: u.id, role: pick(["owner", "member", "viewer", "guest"] as const), sidebarPosition: "a0" }] : [])));
  await db.insert(teamspaceMembers).values(memberships);
  const groups = await db.insert(teams).values([0, 1].map((i) => ({ workspaceId: ws.id, name: `ZZ team${i} ${tag}`, kind: i ? ("clients" as const) : ("members" as const) }))).returning();
  await db.insert(teamMembers).values(people.flatMap((u) => (rand(2) ? [{ teamId: groups[u.role === "guest" ? 1 : 0].id, userId: u.id }] : [])));

  // 160 pages, parents always earlier ones: trees several deep, with tables, rows, restricted, trashed and meetings.
  const made: (typeof pages.$inferSelect)[] = [];
  for (let i = 0; i < 160; i++) {
    const parent = made.length > 6 && rand(3) ? pick(made) : undefined;
    const ts = parent ? parent.teamspaceId : rand(4) ? pick(spaces).id : null;
    const kind = i % 17 === 3 ? "meeting" : i % 7 === 2 && parent?.kind !== "database" ? "database" : "page";
    const [page] = await db
      .insert(pages)
      .values({ workspaceId: ws.id, teamspaceId: ts, ownerId: parent ? parent.ownerId : ts ? null : pick(people).id, parentId: parent?.id ?? null, kind, title: `ZZ p${i}`, position: "a0", createdBy: people[0].id, accessRestricted: !rand(6), deletedAt: rand(12) ? null : new Date() })
      .returning();
    made.push(page);
  }
  for (const page of made.filter((p) => p.kind === "meeting"))
    await db.insert(meetings).values({ id: page.id, workspaceId: ws.id, ownerUserId: pick(people).id, mode: "online", language: "en", heldAt: new Date(), status: "scheduled" });
  const levels = ["view", "comment", "edit", "full"] as const;
  const shares: (typeof pageShares.$inferInsert)[] = [];
  const shared = new Set<string>();
  for (let i = 0; i < 260; i++) {
    const page = i % 4 ? pick(made) : pick(made.filter((p) => p.kind === "meeting"));
    const to = pick(["user", "user", "teamspace", "team", "ws"] as const);
    const who = to === "user" ? { userId: pick(people).id } : to === "teamspace" ? { teamspaceId: pick(spaces).id } : to === "team" ? { teamId: pick(groups).id } : { workspaceWide: true };
    const key = `${page.id}:${JSON.stringify(who)}`;
    if (shared.has(key)) continue;
    shared.add(key);
    shares.push({ pageId: page.id, ...who, level: pick(levels), createdBy: people[0].id, expiresAt: rand(8) ? null : new Date(Date.now() - 60_000), clientActions: rand(3) ? [] : ["comment"] });
  }
  await db.insert(pageShares).values(shares);

  const rows = made.map((p) => ({ id: p.id, parentId: p.parentId, teamspaceId: p.teamspaceId, ownerId: p.ownerId, kind: p.kind, accessRestricted: p.accessRestricted, deletedAt: p.deletedAt }));
  const byId = new Map(made.map((p) => [p.id, p]));
  const label = (id: string) => byId.get(id)!.title;
  let checked = 0;
  let opened = 0;
  for (const u of people) {
    const all = await P.pageLevels(u, rows);
    const one = new Map<string, string | null>();
    for (const p of made) one.set(p.id, (await P.pageAccess(u, p.id))?.level ?? null);
    for (const p of made) {
      assert.equal(all.get(p.id) ?? null, one.get(p.id), `${u.name} (${u.role}) on ${label(p.id)} (${p.kind})`);
      checked++;
      if (one.get(p.id)) opened++;
    }
    // Some pages alone, loaded with their ancestors only.
    const ids = made.filter((_, i) => i % 9 === 4).map((p) => p.id);
    const open = await P.openPageIds(u, ids);
    assert.deepEqual([...open].map(label).sort(), ids.filter((id) => one.get(id)).map(label).sort(), `openPageIds for ${u.name}`);
    const part = await P.pageLevels(u, rows, { only: new Set(ids) });
    assert.deepEqual(ids.map((id) => part.get(id) ?? null), ids.map((id) => all.get(id) ?? null), `only, for ${u.name}`);
    // The sidebar lists exactly the live pages of my teamspaces and My pages that I can open (rows and meetings excluded).
    const side = await P.getSidebar(u);
    const mine = new Set(await P.myTeamspaceIds(u));
    // Only pages whose whole chain the sidebar loads: it leaves out table rows, meetings and trash, so for a page
    // filed under one of those it walks a shorter chain than pageAccess does (as before this test; not decided here).
    const loaded = (p: (typeof made)[number]) => !p.deletedAt && p.kind !== "meeting" && byId.get(p.parentId ?? "")?.kind !== "database";
    const whole = (p: (typeof made)[number]): boolean => loaded(p) && (!p.parentId || whole(byId.get(p.parentId)!));
    const home = (p: (typeof made)[number]) => (p.teamspaceId ? mine.has(p.teamspaceId) : p.ownerId === u.id);
    const wholeIds = new Set(made.filter(whole).map((p) => p.id));
    assert.deepEqual(side.pages.filter((p) => wholeIds.has(p.id)).map((p) => label(p.id)).sort(), made.filter((p) => whole(p) && home(p) && one.get(p.id)).map((p) => label(p.id)).sort(), `sidebar pages for ${u.name}`);
    for (const s of side.shared.filter((x) => wholeIds.has(x.id))) assert.ok(one.get(s.id) && !home(byId.get(s.id)!), `shared list for ${u.name}: ${label(s.id)}`);
  }
  assert.ok(checked === people.length * made.length && opened > 100 && opened < checked, `${opened} of ${checked} open`);
});
