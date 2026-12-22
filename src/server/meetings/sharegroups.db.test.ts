/*
 * 7.3 Share a meeting with a group (team) or a teamspace, against Postgres: members get the share's level and scope,
 * non-members and guests don't, removal from the group or teamspace revokes, an end date is respected, the list agrees
 * with meetingAccess, and another organisation's team or teamspace is refused. Skipped without DATABASE_URL; run with
 * pnpm exec tsx --env-file=.env --test src/server/meetings/sharegroups.db.test.ts.
 */
import { purgeAuditLog } from "../test-support/purge-audit";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { and, eq, inArray, sql } from "drizzle-orm";

const skip = !process.env.DATABASE_URL;
const tmp = mkdtempSync(path.join(process.cwd(), "data-test-"));
process.env.MEETINGS_DATA_DIR = tmp;
process.env.PBS_STT_FAKE = "1";

after(async () => {
  rmSync(tmp, { recursive: true, force: true });
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
});

test("meeting shared with a team and a teamspace", { skip, timeout: 90_000 }, async () => {
  const { db, schema } = await import("../db");
  const svc = await import("./service");
  const core = await import("./core");
  const sharing = await import("./sharing");
  const { workspaces, users, teams, teamMembers, teamspaces, teamspaceMembers, pageShares, meetingShareScopes } = schema;
  const tag = `zz-grp-${Date.now()}`;
  const [ws] = await db.insert(workspaces).values({ name: `ZZ ${tag}` }).returning();
  const [ws2] = await db.insert(workspaces).values({ name: `ZZ2 ${tag}` }).returning();
  try {
    const person = async (name: string, role: "member" | "guest", w = ws) => (await db.insert(users).values({ workspaceId: w.id, email: `${name}-${tag}@example.com`.toLowerCase(), name, role }).returning())[0];
    const owner = await person("owner", "member");
    const inTeam = await person("inteam", "member");
    const inSpace = await person("inspace", "member");
    const outsider = await person("outsider", "member");
    const guestInTeam = await person("guestteam", "guest");
    const guestDirect = await person("guestdirect", "guest");
    const foreignOwner = await person("foreign", "member", ws2);
    const [team] = await db.insert(teams).values({ workspaceId: ws.id, name: `Design ${tag}` }).returning();
    const [foreignTeam] = await db.insert(teams).values({ workspaceId: ws2.id, name: `Other ${tag}` }).returning();
    const [space] = await db.insert(teamspaces).values({ workspaceId: ws.id, name: `Space ${tag}`, createdBy: owner.id }).returning();
    const [foreignSpace] = await db.insert(teamspaces).values({ workspaceId: ws2.id, name: `FSpace ${tag}`, createdBy: foreignOwner.id }).returning();
    await db.insert(teamMembers).values([inTeam, guestInTeam].map((u) => ({ teamId: team.id, userId: u.id })));
    await db.insert(teamspaceMembers).values([owner, inSpace].map((u) => ({ teamspaceId: space.id, userId: u.id, role: "member" as const, sidebarPosition: "a0" })));
    await db.update(workspaces).set({ settings: sql`${workspaces.settings} || ${JSON.stringify({ "org.security": { allowGuests: true, membersShareWithClients: true, clientMaxLevel: "comment" } })}::jsonb` }).where(eq(workspaces.id, ws.id));

    const { meetingId: id } = await svc.startMeeting(owner, { mode: "notes_only", language: "en", attendees: [], consent: true, title: "ZZ group share", agenda: "Budget" });
    const level = async (u: typeof owner) => (await core.meetingAccess(u, id))?.level ?? null;
    const listed = async (u: typeof owner) => (await core.filterVisibleMeetings(u, [id])).length === 1;
    assert.equal(await level(inTeam), null);

    // Share with the team: its members get the level and scope; others don't. Both paths (access and list) agree.
    await sharing.shareMeeting(owner, id, { principals: [{ kind: "team", id: team.id }, { kind: "teamspace", id: space.id }], level: "comment", scope: { transcript: true } });
    for (const u of [inTeam, inSpace]) {
      const a = (await core.meetingAccess(u, id))!;
      assert.equal(a.level, "comment");
      assert.equal(a.scope.transcript, true);
      assert.equal(a.scope.notes, false);
      assert.equal(await listed(u), true);
    }
    assert.equal(await level(outsider), null);
    assert.equal(await listed(outsider), false);
    // A guest in the team is not reached by a group share (clients are shared with by name).
    assert.equal(await level(guestInTeam), null);
    assert.equal(await listed(guestInTeam), false);

    // getSharing names the kinds and counts the people who actually receive it (the guest is not one).
    const rows = (await sharing.getSharing(owner, id)).shares;
    const t = rows.find((r) => r.kind === "team")!;
    assert.deepEqual([t.name, t.members, t.guest], [team.name, 1, false]);
    assert.equal(rows.find((r) => r.kind === "teamspace")!.members, 2);
    const targets = await sharing.shareTargets(owner);
    assert.deepEqual(targets.groups.map((g) => [g.id, g.members]), [[team.id, 1]]);
    assert.equal(targets.teamspaces.some((s) => s.id === space.id), true);

    // The list's show_attendees follows the team share's scope, same as a share made to a person.
    const attendeeCount = async (u: typeof owner) => (await svc.listMeetings(u, {})).items.find((x) => x.id === id)?.attendeeCount ?? -1;
    await sharing.updateShare(owner, id, t.shareId, { scope: { attendees: true } });
    assert.ok((await attendeeCount(inTeam)) >= 1, "a team member sees the attendees the share allows");
    await sharing.updateShare(owner, id, t.shareId, { scope: { attendees: false } });
    assert.equal(await attendeeCount(inTeam), 0);
    await sharing.updateShare(owner, id, t.shareId, { scope: { attendees: true } });

    // Changing the share's level or scope reaches members; an end date in the past stops it.
    const teamShare = t.shareId;
    await sharing.updateShare(owner, id, teamShare, { level: "edit", scope: { notes: true } });
    const a2 = (await core.meetingAccess(inTeam, id))!;
    assert.deepEqual([a2.level, a2.scope.notes], ["edit", true]);
    await db.update(meetingShareScopes).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(meetingShareScopes.shareId, teamShare));
    assert.equal(await level(inTeam), null);
    assert.equal(await listed(inTeam), false);
    assert.equal(await level(inSpace), "comment"); // the teamspace share has no end date
    await db.update(meetingShareScopes).set({ expiresAt: null }).where(eq(meetingShareScopes.shareId, teamShare));
    assert.equal(await level(inTeam), "edit");
    await assert.rejects(sharing.shareMeeting(owner, id, { principals: [{ kind: "team", id: team.id }], expiresOn: "2000-01-01" }), /from today on/);

    // Leaving the team or teamspace removes access; so does removing the share.
    await db.delete(teamMembers).where(and(eq(teamMembers.teamId, team.id), eq(teamMembers.userId, inTeam.id)));
    assert.equal(await level(inTeam), null);
    assert.equal(await listed(inTeam), false);
    await db.delete(teamspaceMembers).where(and(eq(teamspaceMembers.teamspaceId, space.id), eq(teamspaceMembers.userId, inSpace.id)));
    assert.equal(await level(inSpace), null);
    await db.insert(teamMembers).values({ teamId: team.id, userId: inTeam.id });
    assert.equal(await level(inTeam), "edit");
    await sharing.removeShare(owner, id, teamShare);
    assert.equal(await level(inTeam), null);

    // A guest shared directly stays capped by the organisation; the group rows never carry the guest flag.
    await sharing.shareMeeting(owner, id, { principals: [{ kind: "user", id: guestDirect.id }], level: "comment" });
    await assert.rejects(sharing.shareMeeting(owner, id, { principals: [{ kind: "user", id: guestDirect.id }], level: "edit" }), /at most/);
    assert.equal(await level(guestDirect), "comment");
    await db.update(workspaces).set({ settings: sql`${workspaces.settings} || ${JSON.stringify({ "org.security": { clientMaxLevel: "view" } })}::jsonb` }).where(eq(workspaces.id, ws.id));
    assert.equal(await level(guestDirect), "view"); // capped when read, even for a share made earlier

    // Another organisation's team or teamspace is refused, and nothing is written.
    for (const p of [{ kind: "team", id: foreignTeam.id }, { kind: "teamspace", id: foreignSpace.id }]) await assert.rejects(sharing.shareMeeting(owner, id, { principals: [p] }), /isn't in this organisation/);
    assert.equal((await db.select().from(pageShares).where(and(eq(pageShares.pageId, id), inArray(sql`coalesce(${pageShares.teamId}, ${pageShares.teamspaceId})`, [foreignTeam.id, foreignSpace.id])))).length, 0);
    // Only the owner shares.
    await assert.rejects(sharing.shareMeeting(outsider, id, { principals: [{ kind: "team", id: team.id }] }), /doesn't exist|owner/);
  } finally {
    for (const w of [ws, ws2]) {
      await db.execute(sql`delete from meeting_jobs where payload->>'meetingId' in (select id::text from meetings where workspace_id = ${w.id})`);
      await db.execute(sql`delete from notifications where workspace_id = ${w.id}`);
      await purgeAuditLog(db, [w.id]);
      await db.execute(sql`delete from pages where workspace_id = ${w.id} and parent_id is not null`);
      await db.execute(sql`delete from pages where workspace_id = ${w.id}`);
      await db.execute(sql`delete from meeting_templates where workspace_id = ${w.id}`);
      await db.execute(sql`delete from teamspaces where workspace_id = ${w.id}`);
      await db.execute(sql`delete from teams where workspace_id = ${w.id}`);
      const ids = (await db.select({ id: users.id }).from(users).where(eq(users.workspaceId, w.id))).map((u) => u.id);
      if (ids.length) await db.delete(users).where(inArray(users.id, ids));
      await db.delete(workspaces).where(eq(workspaces.id, w.id));
    }
  }
});
