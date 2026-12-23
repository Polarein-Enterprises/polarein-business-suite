/*
 * A list's meetings judged together (meetingPageLevels, meetingAccessMany) held against the same meetings judged one at a
 * time, on random meetings: every role, a client, removed and inactive people, shares to people, teamspaces, groups and the
 * whole organisation, what each share shows, end dates, attendees, the four kinds of context, archived teamspaces,
 * restricted pages, Trash and pages under meetings. OLD=<path> also holds both against an earlier copy of meetings/core.ts.
 * With PBS_RLS=1 the judging runs as pbs_app, limited to the organisation, as a request does.
 * Run alone: pnpm exec tsx --env-file=.env --test src/server/meeting-levels-batch.db.test.ts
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
stub("./session", {});
const load = <T,>(p: string) => req(`${process.cwd()}/${p}`) as T;

test("meetings judged together answer as judged one at a time", { skip, timeout: 900_000 }, async () => {
  const { db, schema } = load<typeof import("./db")>("src/server/db/index.ts");
  const M = load<typeof import("./meetings/core")>("src/server/meetings/core.ts");
  const { withWorkspace } = load<typeof import("./db/tenant")>("src/server/db/tenant.ts");
  const Old = process.env.OLD ? load<typeof import("./meetings/core")>(process.env.OLD) : null;
  const { pages, users, workspaces, teamspaces, teamspaceMembers, teams, teamMembers, pageShares, meetings, meetingAttendees, meetingShareScopes } = schema;
  const tally = { pages: 0, none: 0, closed: 0, level: 0, access: 0 };

  for (const first of (process.env.SEEDS ?? "3,5,7,11,13,17").split(",").map(Number)) {
    let seed = first;
    const rand = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2147483648), Math.floor((seed / 2147483648) * n));
    const pick = <T,>(list: readonly T[]) => list[rand(list.length)];
    const flip = () => Boolean(rand(2));
    const tag = `zz-meet-${first}-${Date.now()}`;
    const [ws] = await db.insert(workspaces).values({ name: `ZZ ${tag}`, settings: { "org.security": { clientMaxLevel: pick(["view", "comment", "edit"]) } } }).returning();
    const roles = ["owner", "admin", "member", "member", "member", "member", "guest", "guest"] as const;
    const people = await db.insert(users).values(roles.map((role, i) => ({ workspaceId: ws.id, email: `u${i}-${tag}@example.com`, name: `ZZ u${i}`, role, active: i !== 5 || flip(), removedAt: i === 4 && !rand(3) ? new Date() : null }))).returning();
    const spaces = await db.insert(teamspaces).values([0, 1, 2, 3].map((i) => ({ workspaceId: ws.id, name: `ZZ ts${i} ${tag}`, createdBy: people[0].id, memberLevel: i === 1 ? ("view" as const) : null, archivedAt: i === 3 ? new Date() : null }))).returning();
    await db.insert(teamspaceMembers).values(spaces.flatMap((ts) => people.flatMap((u) => (rand(3) ? [{ teamspaceId: ts.id, userId: u.id, role: pick(["owner", "member", "viewer", "guest"] as const), sidebarPosition: "a0" }] : []))));
    const groups = await db.insert(teams).values([0, 1].map((i) => ({ workspaceId: ws.id, name: `ZZ team${i} ${tag}`, kind: i ? ("clients" as const) : ("members" as const) }))).returning();
    const memberships = people.flatMap((u) => groups.filter(flip).map((g) => ({ teamId: g.id, userId: u.id })));
    if (memberships.length) await db.insert(teamMembers).values(memberships);

    const made: (typeof pages.$inferSelect)[] = [];
    for (let i = 0; i < 90; i++) {
      const parent = made.length > 5 && rand(3) ? pick(made) : undefined;
      const ts = parent ? parent.teamspaceId : rand(4) ? pick(spaces).id : null;
      const [page] = await db
        .insert(pages)
        .values({ workspaceId: ws.id, teamspaceId: ts, ownerId: parent ? parent.ownerId : ts ? null : pick(people).id, parentId: parent?.id ?? null, kind: i % 3 === 1 ? "meeting" : "page", title: `ZZ p${i}`, position: "a0", createdBy: people[0].id, accessRestricted: !rand(5), deletedAt: rand(8) ? null : new Date() })
        .returning();
      made.push(page);
    }
    // A meeting page with no `meetings` row (early data) keeps the ordinary rule: every ninth is left without one.
    const pageOf = made.filter((p) => p.kind === "meeting").filter((_, i) => i % 9 !== 4);
    for (const page of pageOf) {
      const type = pick(["teamspace", "page", "client", "personal"] as const);
      // A page context is sometimes the meeting's own subpage, or another meeting.
      const under = made.filter((p) => p.parentId === page.id);
      const context = type === "teamspace" ? pick(spaces).id : type === "personal" ? null : under.length && flip() ? pick(under).id : pick(made).id;
      await db.insert(meetings).values({ id: page.id, workspaceId: ws.id, ownerUserId: pick(people).id, mode: "online", language: "en", heldAt: new Date(), status: "scheduled", contextType: type, contextId: context, contextAccess: rand(3) ? "follow" : "invitees_only", teamspaceId: type === "teamspace" ? context : null });
      const attending = people.filter(() => !rand(5));
      if (attending.length) await db.insert(meetingAttendees).values(attending.map((u) => ({ meetingId: page.id, userId: u.id, displayName: u.name, role: pick(["host", "attendee", "optional", "viewer"] as const), addedBy: people[0].id })));
    }
    const shared = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const page = i % 4 ? pick(pageOf) : pick(made);
      const to = pick(["user", "user", "user", "teamspace", "team", "ws"] as const);
      const who = to === "user" ? { userId: pick(people).id } : to === "teamspace" ? { teamspaceId: pick(spaces).id } : to === "team" ? { teamId: pick(groups).id } : { workspaceWide: true };
      const key = `${page.id}:${JSON.stringify(who)}`;
      if (shared.has(key)) continue;
      shared.add(key);
      const date = () => pick([null, null, null, new Date(Date.now() - 60_000), new Date(Date.now() + 3_600_000)]);
      const [s] = await db.insert(pageShares).values({ pageId: page.id, ...who, level: pick(["view", "comment", "edit", "full"] as const), createdBy: people[0].id, expiresAt: date() }).returning();
      if (pageOf.includes(page) && flip())
        await db.insert(meetingShareScopes).values({ meetingId: page.id, shareId: s.id, includeActionItems: rand(4) > 0, includeNotes: flip(), includeTranscript: flip(), includeAudio: flip(), includeAgenda: flip(), includeJoinLink: flip(), includeAttendees: flip(), isGuest: flip(), expiresAt: date(), createdBy: people[0].id });
    }

    const ids = [...made.map((p) => p.id), crypto.randomUUID(), "not-an-id"];
    const judge = async () => { for (const u of people) {
      const who = `seed ${first}, ${u.name} (${u.role})`;
      const together = await M.meetingPageLevels(u.id, ids);
      for (const id of ids) {
        const one = await M.meetingPageLevel(u.id, id);
        assert.equal(together.get(id), one, `${who}, page ${id}: together and alone`);
        if (Old) assert.equal(one, await Old.meetingPageLevel(u.id, id), `${who}, page ${id}: now and before`);
        tally.pages++;
        if (one === null) tally.closed++;
        else if (one === undefined) tally.none++;
        else tally.level++;
      }
      const before = await M.closedMeetingPages(u.id, ids.slice(0, -2));
      const alone = [];
      for (const p of made) if (pageOf.includes(p) && (await M.meetingPageLevel(u.id, p.id)) === null) alone.push(p.id);
      assert.deepEqual([...before].sort(), alone.sort(), `${who}: closed meeting pages`);
      if (Old) assert.deepEqual([...before].sort(), [...(await Old.closedMeetingPages(u.id, ids.slice(0, -2)))].sort(), `${who}: closed, now and before`);
      for (const trashed of [false, true]) {
        const many = await M.meetingAccessMany(u, pageOf.map((p) => p.id), { trashed });
        for (const p of pageOf) {
          const one = await M.meetingAccess(u, p.id, { trashed });
          assert.deepEqual(many.get(p.id) ?? null, one, `${who}, meeting ${p.id}, trashed ${trashed}`);
          if (Old) assert.deepEqual(one, await Old.meetingAccess(u, p.id, { trashed }), `${who}, meeting ${p.id}: now and before`);
          if (one) tally.access++;
        }
      }
    } };
    await withWorkspace(ws.id, async () => {
      // Truly limited when separation is on: the rule must hold under it, not only beside it.
      const [me] = await db.$client<{ user: string }[]>`select current_user as user`;
      assert.equal(me.user === "pbs_app", process.env.PBS_RLS === "1", "the role in use");
      await judge();
    });
  }
  console.log(tally);
});
