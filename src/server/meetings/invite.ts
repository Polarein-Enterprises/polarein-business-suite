/*
 * 7.3: the invitation email PBS sends itself through the organiser's Gmail (so it sits in their Sent folder): HTML and
 * text bodies plus a text/calendar METHOD:REQUEST (or CANCEL) part and the same .ics as an attachment. UID is the Google
 * Calendar event's iCalUID, so Gmail and Calendar merge it with the existing event and RSVP works. Pure builders.
 */
import { esc as icsEsc, fold, utc } from "../../lib/meetings/ics";
import { translator } from "../../i18n/translator";
import { vtimezone } from "../../lib/calendar/vtimezone";

export type Invite = {
  method: "REQUEST" | "CANCEL";
  uid: string;
  sequence: number;
  /** The organiser's Google account address. */
  from: string;
  to: string[];
  title: string;
  startsAt: Date;
  endsAt: Date;
  timeZone: string;
  meetUrl?: string | null;
  pbsUrl?: string | null;
  agenda?: string | null;
  /** startsAt/endsAt are then midnight UTC of the first day and of the day after the last. */
  allDay?: boolean;
  /** The series' RRULE/EXDATE lines, for an invitation to the whole series. */
  recurrence?: string[];
  /** The one occurrence this mail is about: its original start (a date for all-day). */
  recurrenceId?: string;
};

const h = (t: string) => t.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const b64 = (t: string) => (Buffer.from(t).toString("base64").match(/.{1,76}/g) ?? []).join("\r\n");
/** RFC 2047 encoded words of at most ~42 bytes each, so every header line stays short. */
function encodeHeader(t: string): string {
  if (/^[\x20-\x7e]*$/.test(t)) return t;
  const words: string[] = [];
  let cur = "";
  for (const ch of t) {
    if (Buffer.byteLength(cur + ch) > 42) (words.push(cur), (cur = ""));
    cur += ch;
  }
  words.push(cur);
  return words.map((w) => `=?UTF-8?B?${Buffer.from(w).toString("base64")}?=`).join("\r\n ");
}

/** "Thu 17 Dec 2026, 14:00–14:30 (CET)" in the meeting's own time zone. */
export function whenText(s: Date, e: Date, tz: string, allDay = false): string {
  if (allDay) {
    const day = (d: Date) => whenText(d, d, "UTC").split(",")[0];
    const last = new Date(Math.max(s.getTime(), e.getTime() - 86_400_000));
    return last.getTime() > s.getTime() ? `${day(s)} – ${day(last)}` : day(s);
  }
  const part = (d: Date, o: Intl.DateTimeFormatOptions, type: string) => new Intl.DateTimeFormat("en-GB", { timeZone: tz, ...o }).formatToParts(d).find((p) => p.type === type)?.value ?? "";
  const date = `${part(s, { weekday: "short" }, "weekday")} ${part(s, { day: "numeric" }, "day")} ${part(s, { month: "short" }, "month")} ${part(s, { year: "numeric" }, "year")}`;
  const time = (d: Date) => new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
  return `${date}, ${time(s)}–${time(e)} (${part(s, { timeZoneName: "short" }, "timeZoneName")})`;
}

export function inviteSubject(i: Invite): string {
  return `${i.method === "CANCEL" ? "Canceled" : "Invitation"}: ${i.title} @ ${whenText(i.startsAt, i.endsAt, i.timeZone, i.allDay)}`;
}

/** A date, a UTC time, or (in a series, so it keeps its hour across clock changes) a local time with its zone. */
function icsTime(name: string, d: Date, i: Invite): string {
  if (i.allDay) return `${name};VALUE=DATE:${utc(d).slice(0, 8)}`;
  if (!i.recurrence?.length) return `${name}:${utc(d)}`;
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: i.timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(d).map((x) => [x.type, x.value]));
  return `${name};TZID=${i.timeZone}:${p.year}${p.month}${p.day}T${p.hour}${p.minute}${p.second}`;
}

export function buildIcsRequest(i: Invite, now = new Date()): string {
  const one = i.recurrenceId;
  // Every TZID named below needs its VTIMEZONE in the same file.
  const zones = new Set(!i.allDay && i.recurrence?.length ? [i.timeZone, ...i.recurrence.flatMap((l) => /;TZID=([^:;]+)/.exec(l)?.[1] ?? [])] : []);
  const lines = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//PBS//Meetings//EN", "CALSCALE:GREGORIAN", `METHOD:${i.method}`, ...[...zones].flatMap((z) => vtimezone(z, i.startsAt.getUTCFullYear())), "BEGIN:VEVENT",
    `UID:${i.uid}`, `SEQUENCE:${i.sequence}`, `DTSTAMP:${utc(now)}`, icsTime("DTSTART", i.startsAt, i), icsTime("DTEND", i.endsAt, i),
    ...(one ? [one.length === 10 ? `RECURRENCE-ID;VALUE=DATE:${one.replaceAll("-", "")}` : `RECURRENCE-ID:${utc(new Date(one))}`] : (i.recurrence ?? [])),
    `SUMMARY:${icsEsc(i.title)}`,
    ...(i.meetUrl ? [`LOCATION:${icsEsc(i.meetUrl)}`] : []),
    `DESCRIPTION:${icsEsc([i.agenda, i.meetUrl ? `Join: ${i.meetUrl}` : null, i.pbsUrl ? `Meeting page: ${i.pbsUrl}` : null].filter(Boolean).join("\n"))}`,
    `ORGANIZER:mailto:${i.from}`,
    ...i.to.map((a) => `ATTENDEE;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:${a}`),
    `STATUS:${i.method === "CANCEL" ? "CANCELLED" : "CONFIRMED"}`, "TRANSP:OPAQUE", "END:VEVENT", "END:VCALENDAR",
  ];
  return lines.map(fold).join("\r\n") + "\r\n";
}

/** The whole RFC 822 message, base64url-encoded as Gmail's users.messages.send wants it. */
/** `t`: the workspace's words, from `translator(language, "mail.invite")`: one mail goes to every guest. Subject, headers and .ics never change. */
export function buildInviteRaw(i: Invite, now = new Date(), t = translator("en", "mail.invite")): string {
  const when = whenText(i.startsAt, i.endsAt, i.timeZone, i.allDay);
  const cancel = i.method === "CANCEL";
  const meet = t("meet"), pageLabel = t("page");
  const text = [cancel ? t("canceledText") : t("invitedText"), "", i.title, when, i.meetUrl ? t("meetLine", { url: i.meetUrl }) : "", i.pbsUrl ? `${pageLabel}: ${i.pbsUrl}` : "", i.agenda ? `\n${t("agendaText", { agenda: i.agenda })}` : "", `\n${t("organiserLine", { from: i.from })}`, t("guestsLine", { guests: i.to.join(", ") })].filter((l, n, a) => l !== "" || a[n - 1] !== "").join("\n");
  const row = (k: string, v: string) => `<tr><td style="padding:2px 16px 2px 0;color:#666;vertical-align:top">${h(k)}</td><td style="padding:2px 0">${v}</td></tr>`;
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#202124;max-width:560px"><p style="margin:0 0 4px;color:#666">${h(cancel ? t("canceled") : t("invited"))}</p><h2 style="margin:0 0 12px;font-size:20px${cancel ? ";text-decoration:line-through" : ""}">${h(i.title)}</h2><table style="border-collapse:collapse">${row(t("when"), h(when))}${i.meetUrl ? row(meet, `<a href="${h(i.meetUrl)}">${h(i.meetUrl)}</a>`) : ""}${i.pbsUrl ? row(pageLabel, `<a href="${h(i.pbsUrl)}">${h(i.pbsUrl)}</a>`) : ""}${row(t("organiser"), h(i.from))}${row(t("guests"), i.to.map(h).join("<br>"))}</table>${i.agenda ? `<h3 style="margin:16px 0 4px;font-size:14px">${h(t("agenda"))}</h3><div style="white-space:pre-wrap">${h(i.agenda)}</div>` : ""}</div>`;
  const ics = buildIcsRequest(i, now);
  const [mixed, alt] = [`pbs-m-${now.getTime().toString(36)}`, `pbs-a-${now.getTime().toString(36)}`];
  const part = (type: string, body: string, extra = "") => `Content-Type: ${type}\r\nContent-Transfer-Encoding: base64\r\n${extra}\r\n${b64(body)}\r\n`;
  const msg = [
    `From: ${i.from}`, `To: ${i.to.join(", ")}`, `Subject: ${encodeHeader(inviteSubject(i))}`, "MIME-Version: 1.0", `Content-Type: multipart/mixed; boundary="${mixed}"`, "",
    `--${mixed}`, `Content-Type: multipart/alternative; boundary="${alt}"`, "",
    `--${alt}`, part("text/plain; charset=UTF-8", text),
    `--${alt}`, part("text/html; charset=UTF-8", html),
    `--${alt}`, part(`text/calendar; charset=UTF-8; method=${i.method}`, ics),
    `--${alt}--`, "",
    `--${mixed}`, part('application/ics; name="invite.ics"', ics, 'Content-Disposition: attachment; filename="invite.ics"\r\n'),
    `--${mixed}--`, "",
  ].join("\r\n");
  return Buffer.from(msg).toString("base64url");
}
