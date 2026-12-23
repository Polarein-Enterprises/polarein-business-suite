/*
 * 7.3 phase A against Postgres: meeting contexts, the access precedence matrix, scheduling, move, trash and delete.
 * Skipped without DATABASE_URL; run with pnpm tsx --env-file=.env --test src/server/meetings/context.db.test.ts.
 * Makes its own workspace and deletes it after. Notes-only meetings need no speech service; "begin" uses the dev fake.
 */
import { purgeAuditLog } from "../test-support/purge-audit";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";

const skip = !process.env.DATABASE_URL;
const tmp = mkdtempSync(path.join(process.cwd(), "data-test-"));
process.env.MEETINGS_DATA_DIR = tmp;
process.env.PBS_STT_FAKE = "1";

after(async () => {
  rmSync(tmp, { recursive: true, force: true });
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
});

test("meeting contexts: access precedence, scheduling, move, trash and delete", { skip, timeout: 60_000 }, async () => {
  const { db, schema } = await import("../db");
  const svc = await import("./service");
  const core = await import("./core");
  const ctxs = await import("./context");
  const { workspaces, users, pages, meetings, teamspaces, teamspaceMembers, pageShares, auditLog } = schema;
  const tag = `zz-ctx-${Date.now()}`;
  const [ws] = await db.insert(workspaces).values({ name: `ZZ ${tag}` }).returning();
  try {
    const person = async (name: string, role: "owner" | "admin" | "member" | "guest") => (await db.insert(users).values({ workspaceId: ws.id, email: `${name.replace(/\s/g, "")}-${tag}@example.com`, name, role }).returning())[0];
    const creator = await person("Creator", "member");
    const admin = await person("Admin", "admin");
    const tsOwner = await person("Ts Owner", "member");
    const tsMember = await person("Ts Member", "member");
    const tsViewer = await person("Ts Viewer", "member");
    const tsGuestRole = await person("Ts Guest Role", "member");
    const lateJoiner = await person("Late Joiner", "member");
    const outsider = await person("Outsider", "member");
    const attendee = await person("Attendee", "member");
    const client = await person("Client Guest", "guest");
    const guestMember = await person("Guest Member", "guest");

    const [pbs] = await db.insert(teamspaces).values({ workspaceId: ws.id, name: `ZZ PBS ${tag}`, createdBy: creator.id }).returning();
    const join = (u: { id: string }, role: "owner" | "member" | "viewer" | "guest") => db.insert(teamspaceMembers).values({ teamspaceId: pbs.id, userId: u.id, role, sidebarPosition: "a0" });
    await join(creator, "member");
    await join(tsOwner, "owner");
    await join(tsMember, "member");
    await join(tsViewer, "viewer");
    await join(tsGuestRole, "guest");
    await join(guestMember, "member"); // a guest account in a teamspace: still nothing from the context

    const notes = { mode: "notes_only" as const, language: "en" as const, attendees: [], consent: true as const };
    const level = async (u: typeof creator, id: string) => (await core.meetingAccess(u, id))?.level ?? null;
    /** list, filterVisibleMeetings and meetingAccess must agree for this person. */
    const agree = async (u: typeof creator, id: string, expected: boolean) => {
      assert.equal(Boolean(await core.meetingAccess(u, id)), expected, `access ${u.name}`);
      assert.equal((await core.filterVisibleMeetings(u, [id])).length === 1, expected, `filter ${u.name}`);
      assert.equal((await svc.listMeetings(u, {})).items.some((i) => i.id === id), expected, `list ${u.name}`);
      assert.equal((await svc.searchMeetings(u, "ZZ ctx").catch(() => [])).some((h) => h.id === id), expected, `search ${u.name}`);
    };

    // 1. Teamspace context: members follow, including one added later; guests and outsiders never.
    await assert.rejects(svc.startMeeting(outsider, { ...notes, context: { type: "teamspace", id: pbs.id } }), /teamspace/i);
    await assert.rejects(svc.startMeeting(tsViewer, { ...notes, context: { type: "teamspace", id: pbs.id } }), /teamspace/i);
    const { meetingId: tsm } = await svc.startMeeting(creator, { ...notes, title: "ZZ ctx teamspace", context: { type: "teamspace", id: pbs.id } });
    const [row] = await db.select().from(meetings).where(eq(meetings.id, tsm));
    assert.deepEqual([row.contextType, row.contextId, row.teamspaceId, row.contextAccess, row.linkedPageId], ["teamspace", pbs.id, pbs.id, "follow", null]);
    assert.equal((await db.select().from(pages).where(eq(pages.id, tsm)))[0].teamspaceId, pbs.id);
    assert.equal(await level(creator, tsm), "full");
    assert.equal(await level(tsOwner, tsm), "edit"); // full is the meeting owner's
    assert.equal(await level(tsMember, tsm), "edit");
    assert.equal(await level(tsViewer, tsm), "view");
    const scope = (await core.meetingAccess(tsMember, tsm))!.scope;
    assert.deepEqual([scope.summary, scope.action_items, scope.transcript, scope.notes, scope.audio], [true, true, true, false, false]);
    for (const [u, ok] of [[tsMember, true], [tsViewer, true], [tsOwner, true], [tsGuestRole, false], [guestMember, false], [client, false], [outsider, false], [admin, false]] as const) await agree(u, tsm, ok);
    await assert.rejects(svc.updateMeetingDetails(tsViewer, tsm, { title: "x" }), /owner and attendees/);
    await join(lateJoiner, "member");
    await agree(lateJoiner, tsm, true); // added after creation
    await db.delete(teamspaceMembers).where(and(eq(teamspaceMembers.teamspaceId, pbs.id), eq(teamspaceMembers.userId, lateJoiner.id)));
    await agree(lateJoiner, tsm, false); // leaving ends it on the next request
    assert.equal((await svc.listMeetings(tsMember, { teamspaceId: pbs.id })).items.length, 1);
    assert.equal((await svc.listMeetings(tsMember, { contextType: "personal" })).items.length, 0);
    // attendee row and explicit share survive leaving; a guest account with an explicit share gets only that
    await svc.setMeetingAttendees(creator, tsm, [{ userId: attendee.id }]);
    await agree(attendee, tsm, true);
    // A guest counts only a share made for guests (7.9): the share and its guest scope, as the Share dialog writes them.
    const [cs] = await db.insert(pageShares).values({ pageId: tsm, userId: client.id, level: "view", createdBy: creator.id }).returning();
    await db.insert(schema.meetingShareScopes).values({ meetingId: tsm, shareId: cs.id, isGuest: true, includeTranscript: false, createdBy: creator.id });
    await agree(client, tsm, true);
    assert.equal((await core.meetingAccess(client, tsm))!.scope.transcript, false);
    await db.delete(pageShares).where(eq(pageShares.pageId, tsm));

    // 2. "Invitees only" teamspace context: members lose it, the title leaves the teamspace page tree.
    const prev = await ctxs.previewMoveContext(creator, tsm, { context: { type: "teamspace", id: pbs.id }, access: "invitees_only" });
    assert.deepEqual(prev.lose.map((p) => p.name).sort(), ["Ts Member", "Ts Owner", "Ts Viewer"]);
    assert.deepEqual(prev.gain, []);
    await ctxs.moveMeetingContext(creator, tsm, { context: { type: "teamspace", id: pbs.id }, access: "invitees_only" });
    assert.equal((await db.select().from(pages).where(eq(pages.id, tsm)))[0].teamspaceId, null);
    await agree(tsMember, tsm, false);
    await agree(attendee, tsm, true);
    await ctxs.moveMeetingContext(creator, tsm, { context: { type: "teamspace", id: pbs.id }, access: "follow" });
    await agree(tsMember, tsm, true);

    // 3. Move to personal: the dialog's prediction matches what happens; attendees stay; only the owner may move.
    await assert.rejects(ctxs.moveMeetingContext(tsMember, tsm, { context: { type: "personal" } }), /owner/);
    const before = new Set([tsMember, tsViewer, tsOwner, attendee].filter(() => true).map((u) => u.id));
    const pre = await ctxs.previewMoveContext(creator, tsm, { context: { type: "personal" } });
    const res = await ctxs.moveMeetingContext(creator, tsm, { context: { type: "personal" } });
    assert.deepEqual(res.lose.map((p) => p.id).sort(), pre.lose.map((p) => p.id).sort());
    for (const u of [tsMember, tsViewer, tsOwner]) {
      assert.equal(before.has(u.id) && pre.lose.some((p) => p.id === u.id), true);
      await agree(u, tsm, false);
    }
    await agree(attendee, tsm, true);
    const [moved] = await db.select().from(meetings).where(eq(meetings.id, tsm));
    assert.deepEqual([moved.contextType, moved.contextId, moved.teamspaceId, moved.contextAccess], ["personal", null, null, "invitees_only"]);

    // 4. Page and row contexts: follow = whoever can open the page (view, summary and action items); guests never.
    const mkPage = async (o: { teamspaceId?: string | null; ownerId?: string | null; restricted?: boolean; title: string }) =>
      (await db.insert(pages).values({ workspaceId: ws.id, teamspaceId: o.teamspaceId ?? null, ownerId: o.ownerId ?? null, title: o.title, kind: "page", position: "a0", createdBy: creator.id, accessRestricted: o.restricted ?? false }).returning())[0];
    const internal = await mkPage({ teamspaceId: pbs.id, title: "ZZ internal deal" });
    const { meetingId: pm } = await svc.startMeeting(creator, { ...notes, title: "ZZ ctx page", context: { type: "page", id: internal.id } });
    assert.equal((await db.select().from(meetings).where(eq(meetings.id, pm)))[0].contextAccess, "follow"); // internal page: on by default
    assert.equal(await level(tsMember, pm), "view");
    const ps = (await core.meetingAccess(tsMember, pm))!.scope;
    assert.deepEqual([ps.summary, ps.action_items, ps.transcript, ps.notes], [true, true, false, false]);
    for (const [u, ok] of [[tsMember, true], [tsViewer, true], [outsider, false], [client, false], [tsGuestRole, false]] as const) await agree(u, pm, ok);
    await assert.rejects(svc.updateMeetingDetails(tsMember, pm, { title: "x" }), /owner and attendees/);
    // a page nobody else can open grants nothing
    const mine = await mkPage({ ownerId: creator.id, title: "ZZ my private page" });
    const { meetingId: pm2 } = await svc.startMeeting(creator, { ...notes, title: "ZZ ctx private", linkedPageId: mine.id });
    await agree(tsMember, pm2, false);
    // a page shared with a client defaults to invitees only; forcing follow still never reaches the guest
    const shared = await mkPage({ teamspaceId: pbs.id, title: "ZZ client page" });
    await db.insert(pageShares).values({ pageId: shared.id, userId: client.id, level: "view", createdBy: creator.id });
    const { meetingId: cm } = await svc.startMeeting(creator, { ...notes, title: "ZZ ctx client page", context: { type: "page", id: shared.id } });
    assert.equal((await db.select().from(meetings).where(eq(meetings.id, cm)))[0].contextAccess, "invitees_only");
    await agree(tsMember, cm, false);
    await ctxs.moveMeetingContext(creator, cm, { context: { type: "page", id: shared.id }, access: "follow" });
    await agree(tsMember, cm, true);
    await agree(client, cm, false);
    // client context: invitees only by default
    const { meetingId: clm } = await svc.startMeeting(creator, { ...notes, title: "ZZ ctx client", context: { type: "client", id: internal.id } });
    assert.equal((await db.select().from(meetings).where(eq(meetings.id, clm)))[0].contextAccess, "invitees_only");
    await agree(tsMember, clm, false);
    // a restricted (salary-like) page never lets anyone follow, even when asked
    const salary = await mkPage({ ownerId: creator.id, restricted: true, title: "ZZ restricted table" });
    const { meetingId: rm } = await svc.startMeeting(creator, { ...notes, title: "ZZ ctx restricted", context: { type: "page", id: salary.id }, contextAccess: "follow" });
    assert.equal((await db.select().from(meetings).where(eq(meetings.id, rm)))[0].contextAccess, "invitees_only");
    // unlinking through the details form is a move to personal
    await svc.updateMeetingDetails(creator, pm, { linkedPageId: null });
    assert.equal((await db.select().from(meetings).where(eq(meetings.id, pm)))[0].contextType, "personal");
    await agree(tsMember, pm, false);

    // 5. Scheduled meetings: planned with no consent or recording, listed as upcoming, cancelled or begun later.
    const soon = new Date(Date.now() + 86_400_000);
    const { meetingId: sm } = await svc.scheduleMeeting(creator, { title: "ZZ ctx scheduled", startsAt: soon, endsAt: new Date(soon.getTime() + 3_600_000), agenda: "Scope", context: { type: "teamspace", id: pbs.id }, attendees: [{ userId: attendee.id }, { name: "Ravi", email: "ravi@example.com" }] });
    const [s1] = await db.select().from(meetings).where(eq(meetings.id, sm));
    assert.deepEqual([s1.status, s1.consentAckAt, s1.consentText, s1.startedAt], ["scheduled", null, null, null]);
    assert.equal((await db.select().from(schema.recordings).where(eq(schema.recordings.meetingId, sm))).length, 0);
    // No type sent: the workspace's default type is used (blank only when it has none).
    const wsTemplates = await db.select().from(schema.meetingTemplates).where(and(eq(schema.meetingTemplates.workspaceId, creator.workspaceId), isNull(schema.meetingTemplates.deletedAt)));
    assert.equal(s1.templateId !== null, wsTemplates.length > 0);
    await agree(tsMember, sm, true);
    await agree(outsider, sm, false);
    assert.ok((await db.select().from(schema.notifications).where(and(eq(schema.notifications.userId, attendee.id), eq(schema.notifications.pageId, sm)))).length > 0);
    assert.ok((await svc.listMeetings(tsMember, { upcoming: true })).items.some((i) => i.id === sm));
    assert.equal((await svc.listMeetings(tsMember, { status: "scheduled", teamspaceId: pbs.id })).items.length, 1);
    await assert.rejects(svc.scheduleMeeting(creator, { startsAt: soon, endsAt: new Date(soon.getTime() - 1) }), /end must be after/);
    await assert.rejects(svc.scheduleMeeting(client, { startsAt: soon }), /Guests/);
    await assert.rejects(svc.updateMeetingDetails(creator, sm, { scheduledEnd: new Date(soon.getTime() - 1000) }), /end must be after/);
    await svc.updateMeetingDetails(attendee, sm, { agenda: "Scope and budget", location: "Studio" });
    assert.equal((await db.select().from(meetings).where(eq(meetings.id, sm)))[0].agenda, "Scope and budget");
    assert.equal((await svc.getMeeting(tsMember, sm)).context.name, pbs.name);
    await assert.rejects(svc.cancelMeeting(tsMember, sm), /owner/);
    await svc.cancelMeeting(creator, sm);
    assert.equal((await db.select().from(meetings).where(eq(meetings.id, sm)))[0].status, "cancelled");
    await assert.rejects(svc.beginScheduledMeeting(creator, sm, { mode: "in_person", consent: true }), /can't be started/);
    const { meetingId: bm } = await svc.scheduleMeeting(creator, { title: "ZZ ctx begin", startsAt: soon });
    await assert.rejects(svc.beginScheduledMeeting(creator, bm, { mode: "in_person", consent: false }));
    const began = await svc.beginScheduledMeeting(creator, bm, { mode: "in_person", consent: true });
    assert.ok(began.recordingId);
    const [b1] = await db.select().from(meetings).where(eq(meetings.id, bm));
    assert.equal(b1.status, "recording");
    assert.ok(b1.consentAckAt && b1.consentText && b1.startedAt);
    await svc.stopMeeting(creator, bm);

    // 6. Trash, restore, delete for good; every step is audited.
    await svc.deleteMeeting(creator, pm2);
    await agree(creator, pm2, false);
    assert.ok((await svc.listMeetings(creator, { trash: true })).items.some((i) => i.id === pm2));
    await assert.rejects(svc.deleteMeetingForever(creator, cm), /Trash first/);
    await assert.rejects(svc.deleteMeetingForever(tsMember, pm2), /can't open/);
    await svc.restoreMeeting(creator, pm2);
    await agree(creator, pm2, true);
    await svc.deleteMeeting(creator, pm2);
    await svc.deleteMeetingForever(creator, pm2);
    assert.equal((await db.select().from(meetings).where(eq(meetings.id, pm2))).length, 0);
    await svc.deleteMeeting(creator, cm);
    await svc.deleteMeetingForever(admin, cm); // an organisation admin may empty Trash
    assert.equal((await db.select().from(pages).where(eq(pages.id, cm))).length, 0);
    const actions = (await db.select({ a: auditLog.action }).from(auditLog).where(eq(auditLog.workspaceId, ws.id))).map((r) => r.a);
    for (const a of ["created", "scheduled", "cancelled", "began", "context_changed", "trashed", "restored", "deleted", "updated"]) assert.ok(actions.includes(`meeting.${a}`), a);
    // scoped to the workspace: another workspace's member can't see these ids at all
    assert.equal(await core.meetingAccess({ ...outsider, workspaceId: "00000000-0000-4000-8000-000000000000" }, tsm), null);
  } finally {
    const ids = (await db.select({ id: users.id }).from(users).where(eq(users.workspaceId, ws.id))).map((u) => u.id);
    await db.execute(sql`delete from meeting_jobs where payload->>'recordingId' in (select r.id::text from recordings r join meetings m on m.id = r.meeting_id where m.workspace_id = ${ws.id}) or payload->>'meetingId' in (select id::text from meetings where workspace_id = ${ws.id})`);
    await db.execute(sql`delete from notifications where workspace_id = ${ws.id}`);
    await purgeAuditLog(db, [ws.id]);
    await db.execute(sql`delete from pages where workspace_id = ${ws.id} and parent_id is not null`);
    await db.execute(sql`delete from pages where workspace_id = ${ws.id}`);
    await db.execute(sql`delete from meeting_templates where workspace_id = ${ws.id}`);
    await db.execute(sql`delete from teamspaces where workspace_id = ${ws.id}`);
    if (ids.length) await db.delete(users).where(inArray(users.id, ids));
    await db.delete(workspaces).where(eq(workspaces.id, ws.id));
  }
});
