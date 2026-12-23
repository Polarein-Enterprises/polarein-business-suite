/*
 * 7.3: "Email the notes" in a meeting's Share dialog. Goes only to people who can open the meeting (Share gives them access
 * first), with a link to its page and the notes as pictures in the font the sender picked (drawn by their browser,
 * src/lib/meetings/notes-image.ts: mail apps drop web fonts), the words as alt text and as a plain-text part. From the
 * sender's own Gmail when Google is connected, else through the organisation's email setup. One mail per person, so nobody
 * sees the others; each has an outbox row and counts towards the hourly limit.
 */
import { and, eq, inArray, isNull, or } from "drizzle-orm";
import { z } from "zod";
import { translator } from "../../i18n/translator";
import { localesFor, perLanguage } from "../recipient-words";
import { bodyShown } from "../../lib/meetings/access";
import { escapeHtml, isEmail, MAX_RECIPIENTS, oneLine, rateLimit } from "../../lib/send";
import { MeetingError, meetingAccess, meetingAudit, requireMeeting } from "./core";
import { db, schema } from "../db";
import type { Mail } from "../mailer";

type User = typeof schema.users.$inferSelect;
export const MAX_NOTES_MAIL = 12 * 1024 * 1024; // Gmail takes 25 MB, and base64 adds a third
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const input = z.object({
  /** Ids of people in the organisation, or their addresses. */
  to: z.array(z.string().trim().toLowerCase().refine((x) => isEmail(x) || z.uuid().safeParse(x).success, "Check the email addresses.")).min(1, "Add an email address.").max(MAX_RECIPIENTS, `Send to ${MAX_RECIPIENTS} people or fewer at a time.`),
  subject: z.string().max(300),
  pictures: z
    .array(z.object({ png: z.instanceof(Uint8Array).refine((b) => PNG.every((x, i) => b[i] === x), "The notes couldn't be read. Try again."), alt: z.string().max(20_000) }))
    .min(1, "There are no notes to send yet.")
    .max(60, "These notes are too long to email. Export them as PDF instead."),
});
export type NotesMail = z.input<typeof input>;

/** The mail itself. Everything a person typed is escaped; the pictures travel inside the mail (cid:), so nothing loads from PBS. */
export function notesMail(v: { subject: string; pictures: NotesMail["pictures"]; text: string; intro: string; open: string; url: string }): Omit<Mail, "to"> {
  const imgs = v.pictures.map((p, i) => `<img src="cid:notes-${i}@pbs" width="480" alt="${escapeHtml(p.alt).replace(/\n/g, "&#10;")}" style="display:block;width:100%;max-width:480px;height:auto;border:0;font:15px/1.6 cursive;color:#1f1f1f;white-space:pre-line">`).join("\n");
  return {
    subject: v.subject,
    text: `${v.intro}\n${v.open}: ${v.url}\n\n${v.text}`,
    html: `<!DOCTYPE html>\n<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(v.subject)}</title></head>\n<body style="margin:0;padding:0;background:#ffffff"><div style="max-width:480px;padding:16px">\n<p style="margin:0 0 20px;font:15px/1.5 -apple-system,'Segoe UI',Arial,sans-serif;color:#1f1f1f">${escapeHtml(v.intro)}<br><a href="${escapeHtml(v.url)}" style="color:#1a56db">${escapeHtml(v.open)}</a></p>\n${imgs}\n</div></body></html>`,
    attachments: v.pictures.map((p, i) => ({ filename: `notes-${i + 1}.png`, content: Buffer.from(p.png), contentType: "image/png", cid: `notes-${i}@pbs` })),
  };
}

/** The whole mail as Gmail's API takes it. */
export async function rawMail(m: Mail, from: { name: string; address: string }): Promise<string> {
  const { createTransport } = await import("nodemailer");
  const { message } = await createTransport({ streamTransport: true, buffer: true, newline: "windows" }).sendMail({ ...m, from });
  return (message as Buffer).toString("base64url");
}

export type NotesMailDeps = {
  /** Where PBS lives, for the link to the meeting. */
  baseUrl: string;
  /** May this person take content out of PBS (Settings ▸ Security). */
  exportAllowed: () => Promise<boolean>;
  sentLastHour: () => Promise<number>;
  /** The notes as plain text, as this person may read them. */
  text: () => Promise<string>;
  send: (mails: Mail[], meta: { workspaceId: string; senderId: string; pageId: string; itemRef: string }) => Promise<{ to: string; status: string; error: string | null }[]>;
};

export async function emailNotes(user: User, meetingId: string, raw: unknown, deps: NotesMailDeps) {
  const a = await requireMeeting(user, meetingId, "full");
  if (user.role === "guest" || !bodyShown(a.scope, a.reveal, false)) throw new MeetingError("FORBIDDEN", "You can't email these notes.");
  if (!(await deps.exportAllowed())) throw new MeetingError("FORBIDDEN", "Your organisation doesn't allow taking content out of PBS.");
  const v = input.parse(raw);
  const { users } = schema;
  const ids = v.to.filter((x) => !x.includes("@"));
  const emails = v.to.filter((x) => x.includes("@"));
  const to = await db.select().from(users).where(and(eq(users.workspaceId, user.workspaceId), eq(users.active, true), isNull(users.removedAt), or(inArray(users.id, ids), inArray(users.email, emails))));
  const reached = await Promise.all(to.map((u) => meetingAccess(u, meetingId)));
  if (reached.some((x) => !x) || v.to.some((x) => !to.some((u) => u.id === x || u.email === x))) throw new MeetingError("FORBIDDEN", "Share the meeting with everyone you email first.");
  const left = rateLimit(await deps.sentLastHour(), to.length);
  if (!left.ok) throw new MeetingError("LIMIT", left.left ? `You can send ${left.left} more ${left.left === 1 ? "email" : "emails"} this hour.` : "You've sent 30 emails this hour. Try again later.");
  const locale = await localesFor(db, to.map((u) => u.id));
  const words = perLanguage((language) => translator(language, "mail.meeting"));
  const text = await deps.text();
  const mails = to.map((u) => {
    const t = words(locale(u.id).language);
    const title = oneLine(a.title) || t("untitled");
    return { to: u.email, ...notesMail({ subject: oneLine(v.subject) || title, pictures: v.pictures, text, intro: t("sharedNotes", { name: user.name, title }), open: t("open"), url: `${deps.baseUrl}/meetings/${meetingId}` }) };
  });
  const sent = await deps.send(mails, { workspaceId: user.workspaceId, senderId: user.id, pageId: meetingId, itemRef: `meeting-notes:${meetingId}` });
  await meetingAudit(db, user, meetingId, "notes_emailed", { emails: sent.map((x) => ({ to: x.to, status: x.status })) });
  const failed = sent.filter((x) => x.status === "failed");
  return { sent: sent.length - failed.length, failed: failed.map((x) => x.to), error: failed[0]?.error ?? null };
}
