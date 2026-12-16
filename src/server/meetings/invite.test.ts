/* The invitation email: From/To/Subject, multipart shape, and the .ics (REQUEST and CANCEL, UID = the event's iCalUID). Run: pnpm exec tsx --test src/server/meetings/invite.test.ts */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildInviteRaw, inviteSubject, type Invite } from "./invite";

const base: Invite = { method: "REQUEST", uid: "abc123@google.com", sequence: 2, from: "boss@example.com", to: ["a@example.org", "b@example.org"], title: "ZZ Kick-off, Q1", startsAt: new Date("2026-12-18T09:00:00Z"), endsAt: new Date("2026-12-18T09:30:00Z"), timeZone: "Europe/Berlin", meetUrl: "https://meet.google.com/abc-defg-hij", pbsUrl: "https://pbs.example.com/meetings/1", agenda: "1. Scope\n2. Dates" };
const decode = (raw: string) => Buffer.from(raw, "base64url").toString("utf8");
const parts = (msg: string) => [...msg.matchAll(/Content-Type: ([^\r\n]+)\r\n(?:Content-Transfer-Encoding: base64\r\n)?(?:Content-Disposition:[^\r\n]*\r\n)?\r\n([A-Za-z0-9+/=\r\n]+)\r\n/g)].map((m) => ({ type: m[1], body: Buffer.from(m[2].replace(/\s/g, ""), "base64").toString("utf8") }));

test("subject follows 'Invitation: Title @ Weekday D Mon YYYY, HH:MM–HH:MM (TZ)'", () => {
  assert.equal(inviteSubject(base), "Invitation: ZZ Kick-off, Q1 @ Fri 18 Dec 2026, 10:00–10:30 (CET)");
  assert.match(inviteSubject({ ...base, method: "CANCEL" }), /^Canceled: /);
});

test("REQUEST mail: From organiser, To all attendees, html + text + calendar + attachment", () => {
  const msg = decode(buildInviteRaw(base));
  assert.match(msg, /^From: boss@example.com\r\nTo: a@example.org, b@example.org\r\nSubject: /);
  const subject = /Subject: ((?:[^\r\n]+\r\n )*[^\r\n]+)/.exec(msg)![1].replace(/\r\n /g, " ").replace(/\?= =\?/g, "?==?").replace(/=\?UTF-8\?B\?([^?]+)\?=/g, (_, b) => Buffer.from(b, "base64").toString("utf8"));
  assert.equal(subject, inviteSubject(base));
  assert.match(msg, /Content-Type: multipart\/mixed/);
  assert.match(msg, /Content-Type: multipart\/alternative/);
  const p = parts(msg);
  assert.deepEqual(p.map((x) => x.type.split(";")[0]), ["text/plain", "text/html", "text/calendar", "application/ics"]);
  assert.match(p[1].body, /meet\.google\.com\/abc-defg-hij/);
  assert.match(p[1].body, /meetings\/1/);
  assert.match(p[1].body, /1\. Scope/);
  assert.match(p[1].body, /b@example\.org/);
  assert.match(p[2].type, /method=REQUEST/);
  const ics = p[2].body.replace(/\r\n /g, "");
  assert.equal(p[3].body, p[2].body);
  assert.match(ics, /METHOD:REQUEST/);
  assert.match(ics, /UID:abc123@google\.com/);
  assert.match(ics, /SEQUENCE:2/);
  assert.match(ics, /ORGANIZER:mailto:boss@example\.com/);
  assert.match(ics, /ATTENDEE;[^\r\n]*RSVP=TRUE:mailto:a@example\.org/);
  assert.match(ics, /ATTENDEE;[^\r\n]*:mailto:b@example\.org/);
  assert.match(ics, /DTSTART:20261218T090000Z/);
});

test("CANCEL mail: METHOD:CANCEL, STATUS:CANCELLED, same UID", () => {
  const p = parts(decode(buildInviteRaw({ ...base, method: "CANCEL", sequence: 3 })));
  const ics = p.find((x) => x.type.startsWith("text/calendar"))!;
  assert.match(ics.type, /method=CANCEL/);
  assert.match(ics.body, /METHOD:CANCEL/);
  assert.match(ics.body, /STATUS:CANCELLED/);
  assert.match(ics.body, /UID:abc123@google\.com/);
});
