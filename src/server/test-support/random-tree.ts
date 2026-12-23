/*
 * A random small organisation for comparing old and new ways of listing pages (sidebar-tree, move-targets): every role and
 * a client, trees several deep with rows, synced and inline pages, dashboards, meetings, restricted pages and Trash, open,
 * closed, private and archived teamspaces, shares to people, teamspaces, groups and the whole organisation, ended ones too.
 */
import { createRequire } from "node:module";

export async function randomTree(db: typeof import("../db")["db"], schema: typeof import("../db")["schema"], tag: string, first: number) {
  const req = createRequire(`${process.cwd()}/src/server/x.ts`);
  const { pages, users, workspaces, teamspaces, teamspaceMembers, teams, teamMembers, pageShares, meetings, meetingAttendees, meetingShareScopes } = schema;
  const [ws] = await db.insert(workspaces).values({ name: `ZZ ${tag}` }).returning();
  let seed = first;
  const rand = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2147483648), Math.floor((seed / 2147483648) * n));
  const pick = <T,>(list: readonly T[]) => list[rand(list.length)];

  const roles = ["owner", "admin", "member", "member", "member", "member", "guest", "guest"] as const;
  const people = await db.insert(users).values(roles.map((role, i) => ({ workspaceId: ws.id, email: `u${i}-${tag}@example.com`, name: `ZZ u${i}`, role }))).returning();
  const spaces = await db.insert(teamspaces).values([0, 1, 2, 3].map((i) => ({ workspaceId: ws.id, name: `ZZ ts${i} ${tag}`, createdBy: people[0].id, memberLevel: i === 1 ? ("view" as const) : null, visibility: (["open", "private", "closed", "open"] as const)[i], archivedAt: i === 3 ? new Date() : null }))).returning();
  const memberships = spaces.flatMap((ts) => people.flatMap((u) => (rand(3) ? [{ teamspaceId: ts.id, userId: u.id, role: pick(["owner", "member", "viewer", "guest"] as const), sidebarPosition: "a0" }] : [])));
  await db.insert(teamspaceMembers).values(memberships);
  const groups = await db.insert(teams).values([0, 1].map((i) => ({ workspaceId: ws.id, name: `ZZ team${i} ${tag}`, kind: i ? ("clients" as const) : ("members" as const) }))).returning();
  await db.insert(teamMembers).values(people.flatMap((u) => (rand(2) ? [{ teamId: groups[u.role === "guest" ? 1 : 0].id, userId: u.id }] : [])));

  // 160 pages, parents always earlier ones: trees several deep, with tables, rows, restricted, trashed and meetings.
  const made: (typeof pages.$inferSelect)[] = [];
  for (let i = 0; i < 160; i++) {
    const parent = made.length > 6 && rand(3) ? pick(made) : undefined;
    const ts = parent ? parent.teamspaceId : rand(4) ? pick(spaces).id : null;
    const kind = i % 17 === 3 ? "meeting" : i % 7 === 2 && parent?.kind !== "database" ? "database" : i % 19 === 5 ? "synced" : i % 23 === 7 ? "dashboard" : "page";
    const inline = kind === "database" && !rand(3);
    const [page] = await db
      .insert(pages)
      .values({ workspaceId: ws.id, teamspaceId: ts, ownerId: parent ? parent.ownerId : ts ? null : pick(people).id, parentId: parent?.id ?? null, kind, title: `ZZ p${i}`, position: "a0", createdBy: people[0].id, accessRestricted: !rand(6), props: inline ? { inline: "true" } : null, deletedAt: rand(30) ? null : new Date() })
      .returning();
    made.push(page);
  }
  for (const page of made.filter((p) => p.kind === "meeting")) {
    const type = pick(["teamspace", "page", "personal"] as const);
    const context = type === "teamspace" ? pick(spaces).id : type === "page" ? pick(made).id : null;
    await db.insert(meetings).values({ id: page.id, workspaceId: ws.id, ownerUserId: pick(people).id, mode: "online", language: "en", heldAt: new Date(), status: "scheduled", contextType: type, contextId: context, contextAccess: rand(3) ? "follow" : "invitees_only", teamspaceId: type === "teamspace" ? context : null });
    const attending = people.filter(() => !rand(5));
    if (attending.length) await db.insert(meetingAttendees).values(attending.map((u) => ({ meetingId: page.id, userId: u.id, displayName: u.name, role: pick(["host", "attendee", "viewer"] as const), addedBy: people[0].id })));
  }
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
  const given = await db.insert(pageShares).values(shares).returning();
  const meetingPages = new Set(made.filter((p) => p.kind === "meeting").map((p) => p.id));
  const scoped = given.filter((s) => meetingPages.has(s.pageId) && rand(2));
  if (scoped.length)
    await db.insert(meetingShareScopes).values(scoped.map((s) => ({ meetingId: s.pageId, shareId: s.id, includeActionItems: rand(4) > 0, includeTranscript: !rand(2), includeAttendees: !rand(2), isGuest: !rand(2), expiresAt: rand(6) ? null : new Date(Date.now() - 60_000), createdBy: people[0].id })));


  // The last guest is also a client (their own, narrower rule).
  const [company] = await db.insert(teams).values({ workspaceId: ws.id, name: `ZZ clients ${tag}`, kind: "clients" }).returning();
  await db.insert(teamMembers).values({ teamId: company.id, userId: people[7].id });
  await db.insert(pageShares).values(made.filter(() => !rand(9)).map((p) => ({ pageId: p.id, teamId: company.id, level: pick(["view", "comment"] as const), createdBy: people[0].id })));
  // Deeper chains under each other, so there is something to open step by step.
  const { sql } = req("drizzle-orm") as typeof import("drizzle-orm");
  let tail = made.find((p) => p.kind === "page" && p.teamspaceId && !p.deletedAt)!;
  for (let i = 0; i < 6; i++) {
    const [p] = await db.insert(pages).values({ workspaceId: ws.id, teamspaceId: tail.teamspaceId, parentId: tail.id, title: `ZZ deep ${i}`, position: "a1", createdBy: people[0].id, accessRestricted: i === 2 }).returning();
    if (i === 3) await db.insert(pageShares).values({ pageId: p.id, userId: people[3].id, level: "view", createdBy: people[0].id });
    tail = p;
  }
  // Branches moved to Trash as the app does it: the page and everything under it, marked with the page it went with.
  const under = made.filter((p) => !p.deletedAt && p.kind === "page" && made.some((c) => c.parentId === p.id));
  for (let i = 0; i < 3 && under.length; i++) {
    const root = pick(under);
    await db.execute(sql`with recursive down as (select id from pages where id = ${root.id} union all select p.id from pages p join down on p.parent_id = down.id) update pages set deleted_at = now(), trash_root_id = ${root.id} where id in (select id from down) and deleted_at is null`);
  }
  // position keys that sort, as the app writes them
  await db.execute(sql`update pages set position = 'a' || lpad((abs(hashtext(id::text)) % 100000)::text, 5, '0') where workspace_id = ${ws.id}`);
  return { ws, people, made };
}
