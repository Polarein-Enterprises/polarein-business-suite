/*
 * "Email the notes" against Postgres: a typed address becomes a guest with the client share, the mail goes only to people who can
 * open the meeting, one each, with the link and the pictures. Nothing is sent: the sender is a spy. Run on a scratch database:
 *   pnpm exec tsx --env-file=.env --test src/server/meetings/notes-mail.db.test.ts
 */
import { purgeAuditLog } from "../test-support/purge-audit";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { and, eq, sql } from "drizzle-orm";
import type { Mail } from "../mailer";

const skip = !process.env.DATABASE_URL;
after(async () => {
  await (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end();
});

test("share by address, then email the notes", { skip, timeout: 60_000 }, async () => {
  const { db, schema } = await import("../db");
  const svc = await import("./service");
  const core = await import("./core");
  const sharing = await import("./sharing");
  const { emailNotes, rawMail } = await import("./notes-mail");
  const { notifications, pages, users, workspaces } = schema;
  const tag = `zz-mail-${Date.now()}`;
  const [ws] = await db.insert(workspaces).values({ name: `ZZ ${tag}` }).returning();
  const security = (o: Record<string, unknown>) => db.update(workspaces).set({ settings: sql`${workspaces.settings} || ${JSON.stringify({ "org.security": o })}::jsonb` }).where(eq(workspaces.id, ws.id));
  const person = async (name: string, role: "admin" | "member", active = true) => (await db.insert(users).values({ workspaceId: ws.id, email: `${name}-${tag}@example.com`.toLowerCase(), name, role, active }).returning())[0];
  const byEmail = async (email: string) => (await db.select().from(users).where(and(eq(users.workspaceId, ws.id), eq(users.email, email))))[0];
  try {
    const owner = await person("Owner", "admin");
    const member = await person("Member", "member");
    const other = await person("Other", "member");
    const gone = await person("Gone", "member", false);
    const { meetingId: id } = await svc.startMeeting(owner, { mode: "notes_only", language: "en", attendees: [], consent: true, title: "ZZ <b>plan</b>" });
    const outside = `client-${tag}@example.org`;

    // Sharing by address: refused where guests are off, and then no account is made either.
    await security({ allowGuests: false });
    await assert.rejects(sharing.shareMeeting(owner, id, { emails: [outside] }), /Guests are turned off/);
    await security({ allowGuests: true, clientMaxLevel: "view" });
    await assert.rejects(sharing.shareMeeting(owner, id, { emails: [outside], level: "edit" }), /at most/);
    assert.equal(await byEmail(outside), undefined);
    await assert.rejects(sharing.shareMeeting(owner, id, { emails: ["not an address"] }), /Check the email/);
    await assert.rejects(sharing.shareMeeting(owner, id, {}), /Pick someone/);
    await assert.rejects(sharing.shareMeeting(owner, id, { emails: [gone.email] }), /was removed/);
    assert.equal((await byEmail(gone.email)).active, false);
    await assert.rejects(sharing.shareMeeting(member, id, { emails: [outside] }), /can't open/);

    // Allowed: a new address is a guest with the client share; a member's address is that member.
    assert.deepEqual(await sharing.shareMeeting(owner, id, { emails: [outside.toUpperCase(), outside, member.email] }), { shared: 2 });
    const guest = await byEmail(outside);
    assert.equal(guest.role, "guest");
    assert.equal((await byEmail(member.email)).role, "member");
    const access = (await core.meetingAccess(guest, id))!;
    assert.deepEqual([access.level, access.scope.transcript], ["view", false]);
    assert.ok(await core.meetingAccess(member, id));
    assert.deepEqual(await sharing.shareMeeting(owner, id, { emails: [outside] }), { shared: 1 }); // again: no second account
    assert.equal((await db.select().from(users).where(eq(users.workspaceId, ws.id))).length, 5);

    // The email.
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
    const sent: Mail[] = [];
    let hour = 0;
    const deps = { baseUrl: "https://pbs.example", exportAllowed: async () => true, sentLastHour: async () => hour, text: async () => "# Notes", send: async (m: Mail[]) => (sent.push(...m), m.map((x) => ({ to: x.to, status: "sent", error: null }))) };
    const mail = (to: string[], o: Record<string, unknown> = {}) => ({ to, subject: "Notes: ZZ\r\nBcc: x@example.com", pictures: [{ png, alt: 'Launch "plan" <x>' }], ...o });
    await assert.rejects(emailNotes(owner, id, mail([other.email]), deps), /Share the meeting/);
    await assert.rejects(emailNotes(owner, id, mail(["nobody@example.org"]), deps), /Share the meeting/);
    await assert.rejects(emailNotes(owner, id, mail([gone.id]), deps), /Share the meeting/);
    await assert.rejects(emailNotes(member, id, mail([owner.email]), deps));
    await assert.rejects(emailNotes(guest, id, mail([owner.email]), deps));
    await assert.rejects(emailNotes(owner, id, mail([outside], { pictures: [{ png: new Uint8Array([60, 115]), alt: "" }] }), deps), /couldn't be read/);
    await assert.rejects(emailNotes(owner, id, mail([outside]), { ...deps, exportAllowed: async () => false }), /doesn't allow/);
    hour = 30;
    await assert.rejects(emailNotes(owner, id, mail([outside]), deps), /30 emails/);
    hour = 0;
    assert.equal(sent.length, 0);

    assert.deepEqual(await emailNotes(owner, id, mail([outside, member.id, member.email, owner.email]), deps), { sent: 3, failed: [], error: null });
    assert.deepEqual(sent.map((m) => m.to).sort(), [outside, member.email, owner.email].sort());
    const m = sent[0];
    assert.ok(!/[\r\n]/.test(m.subject));
    assert.ok(m.html.includes(`href="https://pbs.example/meetings/${id}"`) && m.text.includes(`https://pbs.example/meetings/${id}`) && m.text.includes("# Notes"));
    assert.ok(m.html.includes("Launch &quot;plan&quot; &lt;x&gt;") && m.html.includes("ZZ &lt;b&gt;plan"));
    const raw = Buffer.from(await rawMail(m, { name: "Owner", address: owner.email }), "base64url").toString();
    assert.ok(raw.includes("Content-ID: <notes-0@pbs>") && raw.includes(`To: ${m.to}`) && !/^Bcc:/im.test(raw));
  } finally {
    await db.execute(sql`delete from meeting_jobs where payload->>'meetingId' in (select id::text from meetings where workspace_id = ${ws.id})`);
    await db.delete(notifications).where(eq(notifications.workspaceId, ws.id));
    await purgeAuditLog(db, [ws.id]);
    await db.delete(pages).where(eq(pages.workspaceId, ws.id));
    await db.execute(sql`delete from meeting_templates where workspace_id = ${ws.id}`);
    await db.delete(users).where(eq(users.workspaceId, ws.id));
    await db.delete(workspaces).where(eq(workspaces.id, ws.id));
  }
});
