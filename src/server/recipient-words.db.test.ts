/*
 * 7.8 GP-13: what the server writes is in the receiver's language. A made-up language in a temporary messages root changes a
 * notification and an email for the person who chose it; everybody else reads today's English. Run alone:
 * pnpm exec tsx --env-file=.env --test src/server/recipient-words.db.test.ts
 */
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { eq, sql } from "drizzle-orm";
import postgres from "postgres";
import { emailSweep, renderAlertMail } from "../../server/email-send";
import { reminderTick } from "../../server/reminders";
import { translator } from "../i18n/translator";
import { sentence, type NotifyEvent } from "../lib/notify/sentences";
import { renderEmail } from "../lib/send";
import { notifications, users, workspaces } from "./db/schema";
import { makeWorld } from "./notify-world.test";

after(() => (globalThis as { sql?: { end: () => Promise<void> } }).sql?.end());
const skip = !process.env.DATABASE_URL;

test("the English messages say what the code's own English says", () => {
  const t = translator("en", "events");
  const events: NotifyEvent[] = [
    "mention.created", "comment.created", "comment.resolved", "comment.reopened", "row.person_added", "review.requested", "review.completed", "form.submitted",
    "teamspace.member_added", "meeting.added", "meeting.started", "summary.ready", "summary.failed", "notes.enhanced", "table.recompute_failed", "user.removed",
  ];
  for (const ev of events)
    for (const i of [{}, { actor: "Asha", title: "Plan {x}", count: 3 }, { count: 1000, hideTitle: true, outcome: "changes_requested" as const }])
      assert.equal(sentence(ev, i, undefined, t), sentence(ev, i), ev);
  const mail = { senderName: "A <b>", workspaceName: "", subject: "S", message: "m", itemLabel: "‘T’", url: "https://pbs.test/p/1", accessLine: "You can view it.", snapshot: null };
  assert.deepEqual(renderEmail(mail, translator("en", "mail.send")), renderEmail(mail));
});

test("a chosen language changes that person's notification and email, nobody else's", { skip, timeout: 60_000 }, async () => {
  const w = await makeWorld("words");
  const { db, A, alice, bob, P } = w;
  const s = postgres(process.env.DATABASE_URL!, { max: 2 }); // as the collab process has it: drizzle's client leaves json and dates raw
  const { notify } = await import("./meetings/core");
  const home = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "pbs-words-"));
  try {
    cpSync(join(home, "messages"), join(root, "messages"), { recursive: true });
    mkdirSync(join(root, "messages/hi"));
    const put = (name: string, value: unknown) => writeFileSync(join(root, "messages/hi", name), JSON.stringify(value));
    put("_meta.json", { name: "Hindi", nativeName: "Hindi", dir: "ltr" });
    put("server.json", { meeting: { addedYou: "ZZHI added {title}" }, reminder: { property: "ZZHI {name} {value}" } });
    put("events.json", { mention_created: "ZZHI {actor} {title}" });
    put("mail.json", { alert: { openInbox: "ZZHI inbox" }, reminder: { word: "ZZHI-reminder" } });
    process.chdir(root);
    await db.update(users).set({ settings: { "general.language": "hi" } }).where(eq(users.id, bob.id));
    await db.update(workspaces).set({ settings: sql`coalesce(${workspaces.settings}, '{}'::jsonb) || '{"email":{"mode":"log"}}'::jsonb` }).where(eq(workspaces.id, A.id));

    await notify(db, { workspaceId: A.id, userIds: [alice.id, bob.id], actorId: null, meetingId: P.id, sourceId: "words:m", subject: (t) => t("addedYou", { title: "Scrum" }) });
    const stored = await db.select({ userId: notifications.userId, detail: notifications.detail }).from(notifications).where(eq(notifications.sourceId, "words:m"));
    const subject = (id: string) => stored.find((r) => r.userId === id)!.detail!.subject;
    assert.equal(subject(bob.id), "ZZHI added Scrum");
    assert.equal(subject(alice.id), "added you to the meeting Scrum");

    // Due long ago, and the sweep's clock is set there too, so it takes only these two rows.
    for (const [uid, src] of [[alice.id, "words:a"], [bob.id, "words:b"]])
      await s`insert into notifications (workspace_id, user_id, page_id, kind, source_id, params, delivery_state, email_state, email_due_at)
        values (${A.id}, ${uid}, ${P.id}, 'mention', ${src}, ${JSON.stringify({ event: "mention.created" })}::text::jsonb, 'evaluated', 'pending', '2000-01-01')`;
    await emailSweep(s, new Date("2000-01-02"), "https://pbs.test");
    const mails = await s<{ to: string; text: string; html: string }[]>`select "to", text, html from outbox where workspace_id = ${A.id}`;
    const to = (email: string) => mails.find((m) => m.to === email)!;
    assert.match(to(bob.email).text, /^ZZHI Someone ZZ Brief\n/);
    assert.match(to(bob.email).html, /ZZHI inbox/);
    const english = renderAlertMail(alice.email, ["Someone mentioned you in ZZ Brief"], "https://pbs.test");
    assert.equal(to(alice.email).text, english.text);
    assert.equal(to(alice.email).html, english.html);

    // A date-property reminder: the Inbox line and the email. Only when nothing else is due, so no other row is touched.
    const [{ due }] = await s<{ due: number }[]>`select count(*)::int as due from reminders where sent_at is null and remind_at <= now()`;
    if (!due) {
      await s`delete from outbox where workspace_id = ${A.id}`;
      for (const [uid, src] of [[alice.id, "prop:x"], [bob.id, "prop:y"]])
        await s`insert into reminders (workspace_id, user_id, page_id, source_id, remind_at) values (${A.id}, ${uid}, ${P.id}, ${src}, now() - interval '1 second')`;
      // syncProps drops a property reminder whose cell is empty, so give both cells a date.
      await s`update pages set props = '{"x":"2000-01-01T09:00","y":"2000-01-01T09:00"}'::text::jsonb where id = ${P.id}`;
      await s`update reminders set remind_at = '2000-01-01T09:00+05:30' where workspace_id = ${A.id}`;
      await reminderTick(s, new Date());
      const sent = await s<{ to: string; subject: string; text: string; html: string }[]>`select "to", subject, text, html from outbox where workspace_id = ${A.id}`;
      const got = (email: string) => sent.find((m) => m.to === email)!;
      assert.equal(got(alice.email).subject, "Reminder: ZZ Brief");
      assert.match(got(alice.email).text, /^Date: 2000-01-01 09:00\n\nOpen in PBS: /);
      assert.match(got(alice.email).html, /<strong>Reminder<\/strong> on ZZ Brief<\/p>/);
      assert.match(got(bob.email).text, /^ZZHI Date 2000-01-01 09:00\n/);
      assert.match(got(bob.email).html, /<strong>ZZHI-reminder<\/strong>/);
    }
  } finally {
    process.chdir(home);
    rmSync(root, { recursive: true, force: true });
    await s`delete from reminders where workspace_id = ${A.id}`;
    await s`delete from outbox where workspace_id = ${A.id}`;
    await s.end();
    await w.cleanup();
  }
});
