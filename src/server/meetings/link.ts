/*
 * 7.3 phase B: the meeting's video link. Creation runs after the meeting is saved (platform_status "pending"), so a slow
 * or failed provider never loses the meeting; the result is ready, needs_connection (add a key or connect) or failed
 * (plain message, retry). Share to attendees is an in-app notification only; nothing is sent outside.
 */
import { and, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { PLATFORM_LABEL, type PlatformId } from "../../lib/integrations";
import { buildIcs } from "../../lib/meetings/ics";
import { rateLimit } from "../../lib/send";
import { db, schema } from "../db";
import { z } from "zod";
import { MeetingError, meetingAccess, meetingAudit, notify, requireMeeting, workspaceMeta, type User } from "./core";
import { addAttendees } from "./people";
import { PLATFORMS, platformEnabled, type LinkResult } from "./platforms";
import { formatDateTime } from "../../lib/format";
import { translator } from "../../i18n/translator";
import { localesFor, perLanguage } from "../recipient-words";

const { meetings, meetingAttendees, pages, users } = schema;
const uuid = z.uuid();
type Fetch = typeof fetch;

/** Every attendee's email: the account's own, else the one typed for someone outside the firm. */
export async function attendeeEmails(meetingId: string): Promise<string[]> {
  const rows = await db.select({ a: meetingAttendees.email, u: users.email }).from(meetingAttendees).leftJoin(users, eq(users.id, meetingAttendees.userId)).where(eq(meetingAttendees.meetingId, meetingId));
  return [...new Set(rows.flatMap((r) => (r.u ?? r.a ? [(r.u ?? r.a)!] : [])))];
}

/** The meeting's page, for emails; null when APP_URL isn't set. */
export const pbsUrl = (meetingId: string) => (process.env.APP_URL ? `${process.env.APP_URL.replace(/\/+$/, "")}/meetings/${meetingId}` : null);

/** Creates the link on `platform` for a saved meeting and stores the outcome. Never throws. */
export async function attachLink(user: User, meetingId: string, platform: PlatformId, f?: Fetch, extra: { customUrl?: string | null } = {}): Promise<LinkResult> {
  const set = (v: Partial<typeof meetings.$inferInsert>) => db.update(meetings).set({ ...v, updatedAt: new Date() }).where(eq(meetings.id, meetingId));
  await set({ platform, platformStatus: "pending", platformError: null, joinUrl: null });
  let r: LinkResult;
  try {
    if (!(await platformEnabled(user.workspaceId, platform))) throw new Error("off");
    const [row] = await db.select({ m: meetings, title: pages.title }).from(meetings).innerJoin(pages, eq(pages.id, meetings.id)).where(eq(meetings.id, meetingId));
    const { timeZone } = await workspaceMeta(user.workspaceId);
    const emails = await attendeeEmails(meetingId);
    const startsAt = row.m.status === "scheduled" ? row.m.heldAt : new Date();
    const endsAt = row.m.scheduledEnd ?? new Date(startsAt.getTime() + 60 * 60_000);
    r = await PLATFORMS[platform].createLink({ workspaceId: user.workspaceId, userId: user.id, email: user.email }, { title: row.title || "Meeting", startsAt, endsAt, timeZone: row.m.timeZone || timeZone, attendeeEmails: emails.filter((e) => e !== user.email), instant: row.m.status !== "scheduled", waitingRoom: row.m.options.waitingRoom === true, notify: row.m.options.emailInvites === true, pbsUrl: pbsUrl(meetingId), agenda: row.m.agenda, customUrl: extra.customUrl }, f);
  } catch (e) {
    r = { ok: false, reason: "failed", message: e instanceof Error && e.message === "off" ? `${PLATFORM_LABEL[platform]} is switched off by an admin (Settings ▸ Keys & connections). Pick another platform.` : `${PLATFORM_LABEL[platform]} couldn't create the link. Try again.` };
  }
  if (r.ok) await set({ platform, platformStatus: "ready", joinUrl: r.joinUrl, platformMeetingId: r.platformMeetingId, externalEventId: r.externalEventId ?? null, externalCalendarId: r.externalCalendarId ?? null, platformCreatedBy: user.id, platformError: r.warning ?? null });
  else await set({ platform, platformStatus: r.reason === "failed" ? "failed" : "needs_connection", platformError: r.message, joinUrl: null });
  await meetingAudit(db, user, meetingId, "link", { platform, status: r.ok ? "ready" : r.reason });
  return r;
}

/** New link (the same platform unless one is given). Editors only. */
export async function regenerateLink(user: User, meetingId: string, platform?: PlatformId, customUrl?: string | null) {
  const a = await requireMeeting(user, meetingId, "edit");
  const p = platform ?? (a.meeting.platform === "none" ? "jitsi" : (a.meeting.platform as PlatformId));
  return attachLink(user, meetingId, p, undefined, { customUrl: customUrl ?? (p === "other" ? a.meeting.joinUrl : null) });
}

export async function removeLink(user: User, meetingId: string) {
  await requireMeeting(user, meetingId, "edit");
  await db.update(meetings).set({ platform: "none", platformStatus: "none", joinUrl: null, platformMeetingId: null, platformError: null, externalEventId: null, externalCalendarId: null, updatedAt: new Date() }).where(eq(meetings.id, meetingId));
  await meetingAudit(db, user, meetingId, "link_removed");
}

/**
 * Tells the current attendees with accounts that the link is ready (in-app notification; the link itself is on the
 * meeting page). Phase C adds drag-and-drop to individual people: it should call notifyLinkTo.
 */
export async function shareJoinLink(user: User, meetingId: string) {
  const a = await requireMeeting(user, meetingId, "edit");
  if (!a.meeting.joinUrl) throw new MeetingError("CONFLICT", "This meeting has no link to share yet.");
  const ids = (await db.select({ id: meetingAttendees.userId }).from(meetingAttendees).where(and(eq(meetingAttendees.meetingId, meetingId), isNotNull(meetingAttendees.userId)))).flatMap((r) => (r.id ? [r.id] : []));
  return notifyLinkTo(user, meetingId, a.title, ids);
}

/** The hook phase C's drop targets use: an in-app note to these people, nothing else. */
export async function notifyLinkTo(user: User, meetingId: string, title: string, userIds: string[]) {
  const to = userIds.filter((id) => id !== user.id);
  await notify(db, { workspaceId: user.workspaceId, userIds: to, actorId: user.id, meetingId, sourceId: `meeting-link:${meetingId}:${Date.now()}`, subject: (t) => t("sharedJoinLink", { title }) });
  await meetingAudit(db, user, meetingId, "link_shared", { count: to.length });
  return { notified: to.length };
}

/**
 * Drop the join link on a person, or "Share link to…" with several: each gets an in-app note and nothing else. Someone
 * who isn't on the meeting can't open the link, so they are listed in `needsAdd` and nothing happens until the caller
 * asks again with addMissing (after the person confirms): then they're added as attendees (and invited) first. A client
 * whose share hides the join link is refused with the reason.
 */
export async function shareLinkTo(user: User, meetingId: string, rawIds: unknown, opts: { addMissing?: boolean } = {}) {
  const a = await requireMeeting(user, meetingId, "edit");
  if (!a.meeting.joinUrl || a.meeting.platformStatus !== "ready") throw new MeetingError("CONFLICT", "This meeting has no link to share yet.");
  const ids = [...new Set(z.array(uuid).min(1, "Pick someone to send the link to.").max(50).parse(rawIds))].filter((i) => i !== user.id);
  const people = await db.select({ u: users }).from(users).where(and(inArray(users.id, ids), eq(users.workspaceId, user.workspaceId), eq(users.active, true), isNull(users.removedAt)));
  if (people.length !== ids.length) throw new MeetingError("VALIDATION", "Someone you picked isn't in this organisation.");
  const access = await Promise.all(people.map(async ({ u }) => ({ u, a: await meetingAccess(u, meetingId) })));
  const missing = access.filter((x) => !x.a).map((x) => ({ id: x.u.id, name: x.u.name, guest: x.u.role === "guest" }));
  const blocked = access.filter((x) => x.a && !x.a.reveal.join_link);
  if (blocked.length) throw new MeetingError("VALIDATION", `${blocked.map((b) => b.u.name).join(", ")} can't see the join link. Turn it on in Share first.`);
  if (missing.length && !opts.addMissing) return { notified: 0, added: 0, needsAdd: missing };
  if (missing.length) await addAttendees(user, meetingId, { userIds: missing.map((m) => m.id) });
  const r = await notifyLinkTo(user, meetingId, a.title || "a meeting", ids);
  return { ...r, added: missing.length, needsAdd: [] as typeof missing };
}

export type OutMail = { to: string; subject: string; html: string; text: string; attachments?: { filename: string; content: string; contentType: string }[] };
export type EmailDeps = {
  ready: boolean;
  mode: string;
  baseUrl: string;
  send: (mails: OutMail[], meta: { workspaceId: string; senderId: string; pageId: string; itemRef: string }) => Promise<{ to: string; status: string; error: string | null }[]>;
  /** Emails this person already sent in the last hour (the outbox); with it, the Send dialog's hourly limit applies here too. */
  sentLastHour?: () => Promise<number>;
};

const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/**
 * "Email the link": an opt-in, per click send to people who already have access, only when email is set up (smtp, or the
 * log-only mode that writes to the outbox). Never automatic and never to anyone without an account on the meeting.
 * 25 recipients per click and, when `deps.sentLastHour` is given, the hourly email limit of the Send dialog.
 * `opts.invite` (planned meetings only) sends an invitation with an .ics file; the file lists no attendees, so no calendar app invites anyone else.
 */
export async function emailLinkTo(user: User, meetingId: string, rawIds: unknown, deps: EmailDeps, opts: { invite?: boolean } = {}) {
  const a = await requireMeeting(user, meetingId, "edit");
  if (!deps.ready || (deps.mode !== "smtp" && deps.mode !== "log")) throw new MeetingError("CONFLICT", "Email isn't set up. An admin can set it up in Settings, Email.");
  const invite = Boolean(opts.invite);
  if (invite && a.meeting.status !== "scheduled") throw new MeetingError("CONFLICT", "Only a planned meeting can be sent as an invitation.");
  if (!a.meeting.joinUrl && !invite) throw new MeetingError("CONFLICT", "This meeting has no link to send yet.");
  const ids = [...new Set(z.array(uuid).min(1, "Pick someone to email.").max(25, "Email up to 25 people at a time.").parse(rawIds))].filter((i) => i !== user.id);
  const people = await db.select({ u: users }).from(users).where(and(inArray(users.id, ids), eq(users.workspaceId, user.workspaceId), eq(users.active, true), isNull(users.removedAt)));
  const { timeZone } = await workspaceMeta(user.workspaceId);
  const locale = await localesFor(db, people.map((p) => p.u.id));
  const words = perLanguage((language) => {
    const t = translator(language, "mail.meeting");
    return t;
  });
  const mails: OutMail[] = [];
  for (const { u } of people) {
    const acc = await meetingAccess(u, meetingId);
    if (!acc) continue; // only people who already have access
    const page = `${deps.baseUrl}/meetings/${meetingId}`;
    const url = acc.reveal.join_link ? a.meeting.joinUrl : null;
    const loc = locale(u.id);
    const t = words(loc.language);
    const title = a.title || t("untitled");
    const link = (href: string, label: string) => `<p><a href="${esc(href)}">${esc(label)}</a></p>`;
    // The sentence is escaped whole; the bold title goes in after the escaping.
    const bold = (sentence: string) => esc(sentence).replace("\u0000", () => `<b>${esc(title)}</b>`);
    if (invite) {
      // Their own time zone only if they chose one: the time is written without a zone name.
      const own = (u.settings as Record<string, unknown> | null)?.["general.timezone"];
      const when = formatDateTime(a.meeting.heldAt, { ...loc, timeZone: own ? loc.timeZone : undefined }, { locale: "en-GB", timeZone: a.meeting.timeZone || timeZone }, { dateStyle: "full", timeStyle: "short" });
      const ics = buildIcs({ id: meetingId, title, startsAt: a.meeting.heldAt, endsAt: a.meeting.scheduledEnd, joinUrl: url, location: acc.reveal.agenda ? a.meeting.location : null, agenda: acc.reveal.agenda ? [a.meeting.agenda, typeof a.meeting.options.dialIn === "string" ? `Dial-in: ${a.meeting.options.dialIn}` : null].filter(Boolean).join("\n") || null : null, cancelled: false, appUrl: deps.baseUrl });
      mails.push({
        to: u.email,
        subject: t("inviteSubject", { title }),
        text: t("inviteText", { name: user.name, title, when, join: url ? `${t("joinAt", { url })}\n` : "", url: page }),
        html: `<p>${bold(t("invitedYou", { name: user.name, title: "\u0000" }))}</p><p>${esc(when)}</p>${url ? link(url, t("join")) : ""}${link(page, t("open"))}`,
        attachments: [{ filename: "invite.ics", content: ics, contentType: "text/calendar; charset=utf-8; method=PUBLISH" }],
      });
      continue;
    }
    const text = t("sharedText", { kind: url ? "link" : "page", name: user.name, title, join: url ? `${t("joinAt", { url })}\n` : "", url: page });
    mails.push({ to: u.email, subject: url ? t("linkSubject", { title }) : title, text, html: `<p>${bold(t(url ? "sharedLink" : "shared", { name: user.name, title: "\u0000" }))}</p>${url ? link(url, t("join")) : ""}${link(page, t("open"))}` });
  }
  if (deps.sentLastHour && mails.length) {
    const r = rateLimit(await deps.sentLastHour(), mails.length);
    if (!r.ok) throw new MeetingError("LIMIT", r.left ? `You can send ${r.left} more ${r.left === 1 ? "email" : "emails"} this hour. Pick fewer people, or try later.` : "You've sent 30 emails this hour. Try again later.");
  }
  const sent = mails.length ? await deps.send(mails, { workspaceId: user.workspaceId, senderId: user.id, pageId: meetingId, itemRef: `meeting-link:${meetingId}` }) : [];
  await meetingAudit(db, user, meetingId, "link_emailed", { count: sent.length });
  return { emailed: sent.filter((x) => x.status !== "failed").length, failed: sent.filter((x) => x.status === "failed").length, skipped: ids.length - mails.length };
}
