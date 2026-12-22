/*
 * 7.3 phase C against Postgres: attendees, roles, RSVP, owner transfer, sharing with clients (scopes, the organisation's
 * client cap and switches), the join link dropped on people, and the opt-in email. No real mail is ever sent: the
 * mailer is a spy. Skipped without DATABASE_URL; run with pnpm tsx --env-file=.env --test src/server/meetings/people.db.test.ts.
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
process.env.MEETINGS_LIVE_TRANSCRIPT = "1"; // these checks are about the live transcript path

after(async () => {
  rmSync(tmp, { recursive: true, force: true });
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
});

test("meeting people: attendees, roles, RSVP, transfer, client shares and the link drop", { skip, timeout: 90_000 }, async () => {
  const { db, schema } = await import("../db");
  const svc = await import("./service");
  const core = await import("./core");
  const people = await import("./people");
  const sharing = await import("./sharing");
  const link = await import("./link");
  const { workspaces, users, meetings, meetingAttendees, pageShares, teamspaces, teamspaceMembers, notifications } = schema;
  const tag = `zz-ppl-${Date.now()}`;
  const [ws] = await db.insert(workspaces).values({ name: `ZZ ${tag}` }).returning();
  const security = (o: Record<string, unknown>) => db.update(workspaces).set({ settings: sql`${workspaces.settings} || ${JSON.stringify({ "org.security": o })}::jsonb` }).where(eq(workspaces.id, ws.id));
  try {
    const person = async (name: string, role: "owner" | "admin" | "member" | "guest") => (await db.insert(users).values({ workspaceId: ws.id, email: `${name.replace(/\s/g, "")}-${tag}@example.com`.toLowerCase(), name, role }).returning())[0];
    const owner = await person("Owner", "member");
    const editor = await person("Editor", "member");
    const att = await person("Attendee", "member");
    const viewer = await person("Viewer", "member");
    const other = await person("Other", "member");
    const admin = await person("Admin", "admin");
    const client = await person("Client Guest", "guest");
    const tsGuest = await person("Ts Guest", "guest");
    const notes = { mode: "notes_only" as const, language: "en" as const, attendees: [], consent: true as const };
    const { meetingId: id } = await svc.startMeeting(owner, { ...notes, title: "ZZ people meeting", agenda: "Budget" });
    await db.update(meetings).set({ platform: "jitsi", platformStatus: "ready", joinUrl: "https://meet.jit.si/zz-people", status: "scheduled", agenda: "Budget" }).where(eq(meetings.id, id));
    const rowOf = async (userId: string) => (await db.select().from(meetingAttendees).where(and(eq(meetingAttendees.meetingId, id), eq(meetingAttendees.userId, userId))))[0];
    const noteCount = async (userId: string, prefix: string) => (await db.select().from(notifications).where(and(eq(notifications.userId, userId), sql`${notifications.sourceId} like ${prefix + "%"}`))).length;

    // 1. Add several at once: invitation in the Inbox, nobody twice, the owner never as a second row.
    assert.deepEqual(await people.addAttendees(owner, id, { userIds: [editor.id, att.id, viewer.id, owner.id] }), { added: 3, skipped: 1 });
    assert.deepEqual(await people.addAttendees(owner, id, { userIds: [att.id] }), { added: 0, skipped: 1 });
    const inv = (await db.select().from(notifications).where(and(eq(notifications.userId, att.id), eq(notifications.sourceId, `meeting-invite:${id}`))))[0];
    assert.equal(inv.detail?.invite, true);
    assert.equal(inv.kind, "meeting");
    await assert.rejects(people.addAttendees(owner, id, { userIds: ["00000000-0000-4000-8000-000000000000"] }), /isn't in this organisation/);
    await assert.rejects(people.addAttendees(other, id, { userIds: [other.id] }), /doesn't exist or you can't open/);

    // 2. Roles: Editor (host) and Attendee edit, Viewer reads; only the owner changes them.
    await people.setAttendeeRole(owner, id, (await rowOf(viewer.id)).id, "viewer");
    await people.setAttendeeRole(owner, id, (await rowOf(editor.id)).id, "host");
    assert.equal((await core.meetingAccess(att, id))!.level, "edit");
    assert.equal((await core.meetingAccess(editor, id))!.level, "edit");
    assert.equal((await core.meetingAccess(viewer, id))!.level, "view");
    assert.equal((await core.filterVisibleMeetings(viewer, [id])).length, 1);
    await assert.rejects(svc.updateMeetingDetails(viewer, id, { title: "x" }), /owner and attendees/);
    await assert.rejects(people.setAttendeeRole(editor, id, (await rowOf(att.id)).id, "viewer"), /Only the meeting's owner/);
    await assert.rejects(people.setAttendeeRole(owner, id, (await rowOf(owner.id)).id, "viewer"), /transferring ownership/);
    await assert.rejects(people.setAttendeeRole(owner, id, (await rowOf(att.id)).id, "boss"));

    // 3. RSVP: your own reply, the owner hears, the invitation is read; a non-attendee can't reply.
    assert.equal((await rowOf(att.id)).rsvp, "pending");
    await people.respondRsvp(att, id, "accepted");
    assert.equal((await rowOf(att.id)).rsvp, "accepted");
    await people.respondRsvp(viewer, id, "tentative");
    await people.respondRsvp(editor, id, "declined");
    assert.deepEqual([(await rowOf(viewer.id)).rsvp, (await rowOf(editor.id)).rsvp], ["tentative", "declined"]);
    assert.ok((await db.select().from(notifications).where(and(eq(notifications.userId, att.id), eq(notifications.sourceId, `meeting-invite:${id}`))))[0].readAt);
    assert.equal(await noteCount(owner.id, `meeting-rsvp:${id}:${att.id}`), 1);
    await assert.rejects(people.respondRsvp(att, id, "later"));
    await assert.rejects(people.respondRsvp(other, id, "accepted"), /can't open/);

    // 4. A client: needs the organisation's permission, gets only the share; a Summary-only share shows nothing else.
    await security({ allowGuests: false });
    await assert.rejects(people.addAttendees(owner, id, { userIds: [client.id] }), /Guests are turned off/);
    await security({ allowGuests: true, membersShareWithClients: false });
    await assert.rejects(people.addAttendees(owner, id, { userIds: [client.id] }), /Only owners and admins can share with guests/);
    assert.equal((await people.pickerData(owner)).people.some((p) => p.guest), false);
    await security({ allowGuests: true, membersShareWithClients: true, clientMaxLevel: "comment" });
    assert.equal((await people.pickerData(owner)).people.some((p) => p.id === client.id && p.guest), true);
    await assert.rejects(people.addAttendees(editor, id, { userIds: [client.id] }), /Only the meeting's owner can add a client/);
    await people.addAttendees(owner, id, { userIds: [client.id] });
    const cShare = (await sharing.getSharing(owner, id)).shares.find((s) => s.id === client.id)!;
    assert.deepEqual([cShare.guest, cShare.level, cShare.scope.transcript, cShare.scope.agenda, cShare.scope.join_link], [true, "view", false, true, true]);
    let acc = (await core.meetingAccess(client, id))!;
    assert.equal(acc.level, "view");
    assert.equal(acc.isAttendee, false); // an attendee row gives a client nothing; the share does
    await sharing.updateShare(owner, id, cShare.shareId, { scope: { action_items: false, notes: false, transcript: false, audio: false, agenda: false, join_link: false, attendees: false } });
    acc = (await core.meetingAccess(client, id))!;
    assert.deepEqual(acc.scope, { summary: true, action_items: false, notes: false, transcript: false, audio: false });
    const cv = await svc.getMeeting(client, id);
    assert.equal(cv.meeting.agenda, null);
    assert.equal(cv.meeting.joinUrl, null);
    assert.equal(cv.meeting.platform, "none");
    assert.deepEqual(cv.attendees.map((a) => a.userId), [client.id]); // only themselves
    assert.equal(cv.notepad, null);
    assert.equal(cv.transcript, null);
    assert.equal(cv.recordings.every((r) => r.audio.length === 0), true);
    for (const part of ["transcript", "notes", "audio", "action_items"] as const) await assert.rejects(core.requireMeeting(client, id, "view", part), /doesn't exist or you can't open/, part);
    await assert.rejects(svc.getTranscript(client, id), /doesn't exist/);
    await assert.rejects(svc.updateMeetingDetails(client, id, { agenda: "x" }), /owner and attendees/);
    await assert.rejects(people.addAttendees(client, id, { userIds: [other.id] }), /owner and attendees/);
    const listed = (await svc.listMeetings(client, {})).items.find((i) => i.id === id)!;
    assert.deepEqual([listed.attendees, listed.attendeeCount], [[], 0]);
    // the link needs its checkbox, and only while the meeting is scheduled or live
    await assert.rejects(link.shareLinkTo(owner, id, [client.id]), /can't see the join link/);
    await sharing.updateShare(owner, id, cShare.shareId, { scope: { join_link: true, agenda: true, attendees: true } });
    const cv2 = await svc.getMeeting(client, id);
    assert.deepEqual([cv2.meeting.joinUrl, cv2.meeting.agenda, cv2.attendees.length > 1], ["https://meet.jit.si/zz-people", "Budget", true]);
    assert.ok(cv2.attendees.every((a) => a.email === null));
    await db.update(meetings).set({ status: "ready" }).where(eq(meetings.id, id));
    assert.equal((await svc.getMeeting(client, id)).meeting.joinUrl, null); // a finished meeting has no join link for a client
    await db.update(meetings).set({ status: "scheduled" }).where(eq(meetings.id, id));

    // 5. client_max_level and the per-share cap: refused above it, clipped when it drops, never above on any path.
    await assert.rejects(sharing.shareMeeting(owner, id, { principals: [{ kind: "user", id: client.id }], level: "edit" }), /at most "Can comment"/);
    await sharing.shareMeeting(owner, id, { principals: [{ kind: "user", id: client.id }], level: "comment" });
    assert.equal((await core.meetingAccess(client, id))!.level, "comment");
    await assert.rejects(sharing.updateShare(owner, id, cShare.shareId, { level: "edit" }), /at most/);
    await security({ clientMaxLevel: "view" });
    assert.equal((await core.meetingAccess(client, id))!.level, "view"); // the share row says comment; the cap wins
    await assert.rejects(sharing.shareMeeting(owner, id, { principals: [{ kind: "user", id: client.id }], level: "comment" }), /at most "Can view"/);
    await security({ clientMaxLevel: "comment" });
    // a member can have edit through a share
    await sharing.shareMeeting(owner, id, { principals: [{ kind: "user", id: other.id }], level: "edit", scope: { transcript: false } });
    assert.deepEqual([(await core.meetingAccess(other, id))!.level, (await core.meetingAccess(other, id))!.scope.transcript], ["edit", false]);
    assert.ok((await noteCount(other.id, `meeting-share:${id}`)) === 1);
    await assert.rejects(sharing.shareMeeting(owner, id, { principals: [{ kind: "user", id: owner.id }] }), /already has full access/);
    await assert.rejects(sharing.shareMeeting(editor, id, { principals: [{ kind: "user", id: other.id }] }), /Only the meeting's owner/);

    // 6. "View as client" shows only the parts that are on.
    const pv = await sharing.previewAsClient(owner, id, { action_items: false, notes: false, transcript: false, audio: false, agenda: false, join_link: false, attendees: false });
    assert.deepEqual(pv.parts.filter((p) => p.on).map((p) => p.id), ["summary"]);
    assert.deepEqual([pv.agenda, pv.joinUrl, pv.attendees, pv.actionItems], [null, null, [], []]);
    const pv2 = await sharing.previewAsClient(owner, id, { join_link: true, attendees: true });
    assert.deepEqual([pv2.joinUrl, pv2.agenda, pv2.attendees.includes("Client Guest")], ["https://meet.jit.si/zz-people", "Budget", true]);
    await assert.rejects(sharing.previewAsClient(att, id, {}), /Only the meeting's owner/);

    // 7. Teamspace shares reach members, not a guest account that sits in the teamspace; an ended share stops at once.
    const [ts] = await db.insert(teamspaces).values({ workspaceId: ws.id, name: `ZZ ${tag}`, createdBy: owner.id }).returning();
    for (const [u, r] of [[viewer, "member"], [tsGuest, "member"]] as const) await db.insert(teamspaceMembers).values({ teamspaceId: ts.id, userId: u.id, role: r, sidebarPosition: "a0" });
    const pd = await people.pickerData(owner);
    assert.equal(pd.teamspaces.length, 0); // the owner isn't in it
    const pdAdmin = await people.pickerData(admin);
    assert.deepEqual(pdAdmin.teamspaces.find((t) => t.id === ts.id)?.memberIds, [viewer.id]); // the guest account isn't added with a teamspace
    await sharing.shareMeeting(owner, id, { principals: [{ kind: "teamspace", id: ts.id }], level: "view" });
    assert.equal(await core.meetingAccess(tsGuest, id), null);
    assert.equal((await core.filterVisibleMeetings(tsGuest, [id])).length, 0);
    const tsShare = (await sharing.getSharing(owner, id)).shares.find((s) => s.kind === "teamspace")!;
    await sharing.updateShare(owner, id, tsShare.shareId, { expiresOn: new Date(Date.now() + 86_400_000).toISOString().slice(0, 10) });
    await db.execute(sql`update meeting_share_scopes set expires_at = now() - interval '1 minute' where share_id = ${tsShare.shareId}`);
    await db.delete(meetingAttendees).where(and(eq(meetingAttendees.meetingId, id), eq(meetingAttendees.userId, viewer.id)));
    assert.equal(await core.meetingAccess(viewer, id), null);
    assert.equal((await core.filterVisibleMeetings(viewer, [id])).length, 0);
    await sharing.removeShare(owner, id, tsShare.shareId);

    // 8. Removing a client ends access at once, share and attendee row both.
    await sharing.removeShare(owner, id, cShare.shareId);
    assert.equal(await core.meetingAccess(client, id), null);
    assert.equal(await rowOf(client.id), undefined);
    await assert.rejects(svc.getMeeting(client, id), /doesn't exist/);
    await people.addAttendees(owner, id, { userIds: [client.id] });
    await people.removeAttendee(owner, id, (await rowOf(client.id)).id);
    assert.equal(await core.meetingAccess(client, id), null);
    assert.equal((await db.select().from(pageShares).where(and(eq(pageShares.pageId, id), eq(pageShares.userId, client.id)))).length, 0);
    await assert.rejects(people.removeAttendee(owner, id, (await rowOf(owner.id)).id), /owner can't be removed/);

    // 9. The link dropped on people: a note each and nothing else; strangers need a confirmed add; email is opt-in.
    const before = await db.select().from(meetingAttendees).where(eq(meetingAttendees.meetingId, id));
    const r1 = await link.shareLinkTo(owner, id, [att.id]);
    assert.deepEqual([r1.notified, r1.added, r1.needsAdd.length], [1, 0, 0]);
    assert.equal(await noteCount(att.id, `meeting-link:${id}`), 1);
    const r2 = await link.shareLinkTo(owner, id, [viewer.id, att.id]);
    assert.deepEqual([r2.notified, r2.needsAdd.map((n) => n.name)], [0, ["Viewer"]]); // viewer lost access above: asks first
    assert.equal((await db.select().from(meetingAttendees).where(eq(meetingAttendees.meetingId, id))).length, before.length); // nothing changed
    const r3 = await link.shareLinkTo(owner, id, [viewer.id, att.id], { addMissing: true });
    assert.deepEqual([r3.notified, r3.added], [2, 1]);
    assert.ok(await rowOf(viewer.id));
    await assert.rejects(link.shareLinkTo(att, id, [other.id, "x"]));
    await people.setAttendeeRole(owner, id, (await rowOf(viewer.id)).id, "viewer");
    await assert.rejects(link.shareLinkTo(viewer, id, [att.id]), /owner and attendees/); // a viewer can't share the link

    const sent: { to: string }[][] = [];
    const deps = (ready: boolean, mode: string) => ({ ready, mode, baseUrl: "http://localhost:3100", send: async (mails: { to: string }[]) => (sent.push(mails), mails.map((m) => ({ to: m.to, status: "logged", error: null }))) });
    await assert.rejects(link.emailLinkTo(owner, id, [att.id], deps(false, "off")), /Email isn't set up/);
    await assert.rejects(link.emailLinkTo(owner, id, [att.id], deps(true, "off")), /Email isn't set up/);
    assert.equal(sent.length, 0);
    const stranger = await person("Stranger", "member");
    const em = await link.emailLinkTo(owner, id, [att.id, stranger.id], deps(true, "log"));
    assert.deepEqual([em.emailed, em.skipped], [1, 1]); // only people who already have access
    assert.deepEqual(sent[0].map((m) => m.to), [att.email]);

    // 10. Owner transfer: new owner is a member, the old owner stays as an Editor; nobody else may.
    await assert.rejects(people.transferOwnership(editor, id, att.id), /Only the meeting's owner/);
    await assert.rejects(people.transferOwnership(owner, id, client.id), /Clients can't own/);
    await assert.rejects(people.transferOwnership(owner, id, owner.id), /already own/);
    await people.transferOwnership(owner, id, att.id);
    assert.equal((await db.select().from(meetings).where(eq(meetings.id, id)))[0].ownerUserId, att.id);
    assert.equal((await core.meetingAccess(att, id))!.level, "full");
    assert.equal((await core.meetingAccess(owner, id))!.level, "edit");
    assert.equal((await rowOf(owner.id)).role, "host");
    await assert.rejects(people.transferOwnership(owner, id, editor.id), /Only the meeting's owner/);
    assert.equal(await noteCount(att.id, `meeting-owner:${id}`), 1);
    const actions = (await db.select({ a: schema.auditLog.action }).from(schema.auditLog).where(eq(schema.auditLog.workspaceId, ws.id))).map((r) => r.a);
    for (const a of ["attendees_added", "attendee_role", "rsvp", "shared", "share_changed", "share_removed", "attendee_removed", "link_shared", "link_emailed", "owner_transferred"]) assert.ok(actions.includes(`meeting.${a}`), a);

    // 11. A new client by email goes through the organisation's invite rules (guests off: refused).
    const { meetingId: m2 } = await svc.startMeeting(admin, { ...notes, title: "ZZ people two" });
    await security({ allowGuests: false });
    await assert.rejects(people.inviteClient(admin, m2, { email: `newclient-${tag}@example.com` }), /Guests are turned off/);
    await security({ allowGuests: true });
    await people.inviteClient(admin, m2, { email: `newclient-${tag}@example.com`, name: "New Client" });
    const nc = (await db.select().from(users).where(eq(users.email, `newclient-${tag}@example.com`)))[0];
    assert.deepEqual([nc.role, nc.name], ["guest", "New Client"]);
    assert.equal((await core.meetingAccess(nc, m2))!.level, "view");
    await assert.rejects(people.inviteClient(admin, m2, { email: owner.email }), /member of the organisation/);
    await assert.rejects(people.inviteClient(owner, m2, { email: `x-${tag}@example.com` }), /can't open|owner/);
  } finally {
    const ids = (await db.select({ id: users.id }).from(users).where(eq(users.workspaceId, ws.id))).map((u) => u.id);
    await db.execute(sql`delete from meeting_jobs where payload->>'meetingId' in (select id::text from meetings where workspace_id = ${ws.id})`);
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
