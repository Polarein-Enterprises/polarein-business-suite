/*
 * 7.3 phase E queries against Postgres: every list the Meetings home, a teamspace and a page show (live, planned,
 * past, filters, the rails) returns only meetings the person may open, exactly the ids filterVisibleMeetings allows.
 * Skipped without DATABASE_URL; run: pnpm tsx --env-file=.env --test src/server/meetings/lists.db.test.ts
 */
import { purgeAuditLog } from "../test-support/purge-audit";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { eq, inArray, sql } from "drizzle-orm";

const skip = !process.env.DATABASE_URL;
const tmp = mkdtempSync(path.join(process.cwd(), "data-test-"));
process.env.MEETINGS_DATA_DIR = tmp;
process.env.PBS_STT_FAKE = "1";

after(async () => {
  rmSync(tmp, { recursive: true, force: true });
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
});

test("meeting lists, filters and rails only ever show what the person can open", { skip, timeout: 90_000 }, async () => {
  const { db, schema } = await import("../db");
  const svc = await import("./service");
  const core = await import("./core");
  const sharing = await import("./sharing");
  const { homeRails } = await import("./home");
  const { workspaces, users, pages, meetings, meetingActionItems, teamspaces, teamspaceMembers } = schema;
  const tag = `zz-lst-${Date.now()}`;
  const [ws] = await db.insert(workspaces).values({ name: `ZZ ${tag}` }).returning();
  try {
    const person = async (name: string, role: "owner" | "admin" | "member" | "guest") => (await db.insert(users).values({ workspaceId: ws.id, email: `${name.replace(/\s/g, "")}-${tag}@example.com`.toLowerCase(), name, role }).returning())[0];
    const owner = await person("Owner", "admin");
    const member = await person("Member", "member");
    const viewer = await person("Viewer", "member");
    const outsider = await person("Outsider", "member");
    const client = await person("Client Guest", "guest");
    const [ts] = await db.insert(teamspaces).values({ workspaceId: ws.id, name: `ZZ ${tag}`, createdBy: owner.id }).returning();
    for (const [u, role] of [[owner, "member"], [member, "member"], [viewer, "viewer"]] as const) await db.insert(teamspaceMembers).values({ teamspaceId: ts.id, userId: u.id, role, sidebarPosition: "a0" });
    const [page] = await db.insert(pages).values({ workspaceId: ws.id, ownerId: owner.id, parentId: null, title: `ZZ ${tag} client page`, kind: "page", position: "a0", createdBy: owner.id }).returning();

    const at = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();
    const sched = async (title: string, h: number, extra: Record<string, unknown> = {}) => (await svc.scheduleMeeting(owner, { title: `ZZ ${tag} ${title}`, startsAt: at(h), attendees: [], ...extra })).meetingId;
    const planned = await sched("planned in team", 24, { context: { type: "teamspace", id: ts.id } });
    const personal = await sched("personal planned", 25);
    const onPage = await sched("on page", 26, { context: { type: "page", id: page.id } });
    const withMember = await sched("member invited", 27, { attendees: [{ userId: member.id }] });
    const { meetingId: held } = await svc.startMeeting(owner, { mode: "notes_only", language: "en", title: `ZZ ${tag} held in team`, context: { type: "teamspace", id: ts.id }, consent: true });
    const { meetingId: live } = await svc.startMeeting(owner, { mode: "in_person", language: "en", title: `ZZ ${tag} live`, context: { type: "teamspace", id: ts.id }, consent: true });
    const shared = await sched("shared to client", 28);
    await sharing.shareMeeting(owner, shared, { principals: [{ kind: "user", id: client.id }], level: "view" });
    await db.update(meetings).set({ platform: "jitsi", platformStatus: "ready", joinUrl: "https://meet.jit.si/zz-lists" }).where(inArray(meetings.id, [planned, shared]));
    await db.update(meetings).set({ status: "ready" }).where(eq(meetings.id, held)); // a notes-only meeting is already past
    const all = [planned, personal, onPage, withMember, held, live, shared];

    const expected = new Map<string, string[]>([
      [owner.id, all],
      [member.id, [planned, withMember, held, live]],
      [viewer.id, [planned, held, live]],
      [outsider.id, []],
      [client.id, [shared]],
    ]);
    const filters: [string, Record<string, unknown>][] = [["all", {}], ["upcoming", { upcoming: true }], ["past", { past: true }], ["live", { live: true }], ["platform", { platform: "jitsi" }], ["context", { contextType: "teamspace" }], ["teamspace", { teamspaceId: ts.id }], ["page", { linkedPageId: page.id }], ["mine", { mine: true }], ["dates", { from: new Date().toISOString().slice(0, 10), to: new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10) }]];
    for (const u of [owner, member, viewer, outsider, client]) {
      const visible = new Set(await core.filterVisibleMeetings(u, all));
      assert.deepEqual(visible, new Set(expected.get(u.id)), `visible set of ${u.name}`);
      for (const [name, f] of filters) {
        const got = (await svc.listMeetings(u, { ...f, limit: 50 })).items.map((i) => i.id).filter((id) => all.includes(id));
        for (const id of got) assert.ok(visible.has(id), `${u.name} / ${name}: ${id} is not openable`);
        if (name === "all") assert.deepEqual(new Set(got), visible, `${u.name} sees every openable meeting`);
      }
    }
    // The filters pick the right ones for the owner.
    const ids = async (f: Record<string, unknown>) => new Set((await svc.listMeetings(owner, { ...f, limit: 50 })).items.map((i) => i.id).filter((id) => all.includes(id)));
    assert.deepEqual(await ids({ upcoming: true }), new Set([planned, personal, onPage, withMember, shared]));
    assert.deepEqual(await ids({ live: true }), new Set([live]));
    assert.deepEqual(await ids({ past: true }), new Set([held]));
    assert.deepEqual(await ids({ teamspaceId: ts.id }), new Set([planned, held, live]));
    assert.deepEqual(await ids({ linkedPageId: page.id }), new Set([onPage]));
    assert.deepEqual(await ids({ platform: "jitsi" }), new Set([planned, shared]));

    // What a row reveals: the client sees the link only because the share allows it; no team name for a non-member of nothing.
    const cRow = (await svc.listMeetings(client, { limit: 50 })).items.find((i) => i.id === shared)!;
    assert.equal(cRow.joinUrl, "https://meet.jit.si/zz-lists");
    assert.equal((await svc.listMeetings(viewer, { limit: 50 })).items.find((i) => i.id === planned)!.contextName, `ZZ ${tag}`);
    assert.equal((await svc.listMeetings(member, { limit: 50 })).items.find((i) => i.id === onPage), undefined);

    // Rails: open action items assigned to a person, only from meetings they can open.
    const item = (meetingId: string, ownerUserId: string, text: string) => db.insert(meetingActionItems).values({ meetingId, source: "person", text, ownerUserId, position: "a0" });
    await item(planned, member.id, "visible to member");
    await item(personal, member.id, "assigned but meeting not openable");
    await item(withMember, outsider.id, "outsider cannot open this meeting");
    assert.deepEqual((await homeRails(member)).items.map((i) => i.text), ["visible to member"]);
    assert.deepEqual((await homeRails(outsider)).items, []);
    assert.equal((await homeRails(member)).itemsTotal, 1);

    // Trash: only the owner's own deleted meetings, restored ones leave it.
    await svc.deleteMeeting(owner, personal);
    assert.ok((await svc.listMeetings(owner, { trash: true })).items.some((i) => i.id === personal));
    assert.equal((await svc.listMeetings(member, { trash: true })).items.length, 0);
    assert.ok(!(await svc.listMeetings(owner, { limit: 50 })).items.some((i) => i.id === personal));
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
