/* 7.3 pure rules: settings, templates, transcript helpers, enhanced notes, prompts, access and retention. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { capLevel, clientParts, contextGrant, CONTEXT_VIEW, meetingReveal, REVEAL_ALL, defaultContextAccess, deleteAfterDate, MEMBER_DEFAULT, meetingLevel, meetingScope, reminderAction, CLIENT_DEFAULT, FULL_SCOPE } from "./access";
import { blockText, fallbackContent, keepBlocks, planErrors, planToContent, removeBlocks, EMPTY_NOTES_LINE, type NoteBlock } from "./enhance";
import { enhanceRequest, matchActionOwner, notesRequest, parseNotes, parsePlan, systemBlocks, transcriptLines, type MeetingFacts } from "./prompt";
import { signStreamToken, verifyStreamToken } from "./rt-token";
import { consentFor, effectiveProvider, patchMeetingSettings, readMeetingSettings, MEETING_DEFAULTS } from "./settings";
import { templateInputSchema, titleFromPattern, STARTER_TEMPLATES } from "./templates";
import { clock, companyOf, coverageHoles, delayMetrics, echoIds, labelFor, mergeGaps, recordedMs, speakerName, splitLong } from "./transcript";
import { signCollabToken, verifyCollabToken } from "../collab-token";

test("settings: defaults for missing or bad keys; consent edits bump the version; {days} is filled", () => {
  const s = readMeetingSettings({ meetings: { audioRetentionDays: 45, maxUploadMb: 900, consentText: "short" } });
  assert.equal(s.audioRetentionDays, 30);
  assert.equal(s.maxUploadMb, 900);
  assert.equal(s.consentText, MEETING_DEFAULTS.consentText);
  const next = patchMeetingSettings(s, { consentText: "Everyone here knows this is recorded for {days} days." });
  assert.equal(next.consentVersion, 2);
  assert.equal(patchMeetingSettings(next, { maxMeetingMinutes: 60 }).consentVersion, 2);
  assert.match(consentFor(next), /for 30 days/);
  assert.throws(() => patchMeetingSettings(s, { audioRetentionDays: 45 }));
  assert.equal(effectiveProvider({ sttProvider: "dev-fake" }, ["whisper"]), "whisper");
  assert.equal(effectiveProvider({ sttProvider: "dev-fake" }, ["whisper", "dev-fake"]), "dev-fake");
  // Settings saved before 7.3-i pointed at the paid services; they read as "no choice" and land on Whisper.
  const old = readMeetingSettings({ meetings: { sttProvider: "deepgram" } });
  assert.equal(old.sttProvider, null);
  assert.equal(effectiveProvider(old, ["whisper"]), "whisper");
  assert.equal(readMeetingSettings({ meetings: { sttProvider: "sarvam" } }).sttProvider, null);
  assert.equal(effectiveProvider({ sttProvider: null }, []), null);
});

test("templates: starters are valid; section rules; title patterns", () => {
  for (const t of STARTER_TEMPLATES) assert.ok(templateInputSchema.safeParse(t).success, t.name);
  assert.ok(STARTER_TEMPLATES.some((t) => t.name === "Morning scrum") && STARTER_TEMPLATES.some((t) => t.name === "Client call"));
  const two = { name: "X", sections: [{ id: "a", title: "A", kind: "decisions" }, { id: "b", title: "B", kind: "decisions" }] };
  assert.equal(templateInputSchema.safeParse(two).success, false);
  assert.equal(templateInputSchema.safeParse({ name: "X", sections: [] }).success, false);
  const at = new Date("2026-12-01T05:30:00Z");
  assert.equal(titleFromPattern("{template}, {date}", { template: "Morning scrum", at, timeZone: "Asia/Kolkata" }), "Morning scrum, 1 Dec");
  assert.equal(titleFromPattern("{template} {project}, {time} {other}", { template: "Client call", project: "", at, timeZone: "Asia/Kolkata" }), "Client call, 11:00 {other}");
});

test("transcript: clock, splitting long finals, labels, echo, gaps, coverage, pauses, delay", () => {
  assert.equal(clock(761_000), "12:41");
  assert.equal(clock(3_725_000), "1:02:05");
  const long = { startMs: 0, endMs: 20_000, text: Array.from({ length: 12 }, (_, i) => `Sentence number ${i} is here and it is long enough to matter.`).join(" ") };
  const parts = splitLong(long, 200);
  assert.ok(parts.length > 1 && parts.every((p) => p.text.length <= 200));
  assert.equal(parts[0].startMs, 0);
  assert.equal(parts.at(-1)!.endMs, 20_000);
  assert.equal(parts.map((p) => p.text).join(" "), long.text);
  assert.equal(labelFor("tab", "online"), "them");
  assert.equal(labelFor("mic", "online", "speaker_1"), "us");
  assert.equal(labelFor("mic", "in_person", "speaker_2"), "speaker_2");
  assert.equal(labelFor("mic", "in_person"), "room");
  assert.equal(speakerName("speaker_2", new Map(), "online"), "Client speaker 2");
  assert.equal(speakerName("speaker_2", new Map([["speaker_2", "Priya"]]), "in_person"), "Priya");
  const echo = echoIds([
    { id: "u", speakerLabel: "us", startMs: 1000, endMs: 3000, text: "we will ship on monday" },
    { id: "t", speakerLabel: "them", startMs: 900, endMs: 3100, text: "We will ship on Monday then" },
    { id: "u2", speakerLabel: "us", startMs: 5000, endMs: 6000, text: "sounds good" },
  ]);
  assert.deepEqual(echo, ["u"]);
  assert.deepEqual(mergeGaps([{ startMs: 0, endMs: 10 }, { startMs: 50, endMs: 60 }], { startMs: 10, endMs: 20 }), { startMs: 0, endMs: 20, absorbed: [0] });
  assert.deepEqual(coverageHoles([{ startMs: 0, durationMs: 10_000 }, { startMs: 20_000, durationMs: 10_000 }], 40_000), [{ startMs: 10_000, endMs: 20_000 }, { startMs: 30_000, endMs: 40_000 }]);
  assert.equal(recordedMs(new Date(0), new Date(60_000), [{ wall_start: new Date(10_000).toISOString(), wall_end: new Date(25_000).toISOString() }]), 45_000);
  assert.deepEqual(delayMetrics([100, 200, 300, 400]).p50, 300);
});

/* Enhanced notes: the person's blocks always survive unchanged, exactly once. */
const userBlock = (i: number): NoteBlock => ({ id: `b${i}`, type: i % 3 ? "paragraph" : "bulletListItem", props: { textColor: "default" }, content: [{ type: "text", text: `Note ${i} — नोट ${i}`, styles: {} }], children: [] });
let n = 0;
const newId = () => `ai${++n}`;

test("enhance: 50 random notes keep every user block exactly once and unchanged; remove all AI returns them", () => {
  for (let round = 0; round < 50; round++) {
    const blocks = Array.from({ length: 1 + (round % 9) }, (_, i) => userBlock(i));
    // A messy plan: some blocks twice, some missing, unknown ids, AI text in between.
    const ids = blocks.map((b) => b.id).filter((_, i) => (i + round) % 4 !== 0);
    const plan = {
      sections: [
        { title: "Wins", items: [...ids.slice(0, 2).map((id) => ({ type: "user_block" as const, block_id: id })), { type: "ai_block" as const, kind: "bullet" as const, text: "Shipped login", segment_ids: ["s1", "nope"] }] },
        { title: "Blockers", items: [...ids.map((id) => ({ type: "user_block" as const, block_id: id })), { type: "user_block" as const, block_id: "ghost" }] },
      ],
    };
    const out = planToContent(plan, blocks, new Set(["s1"]), newId);
    const mine = out.filter((b) => !b.ai);
    assert.equal(mine.length, blocks.length, `round ${round}`);
    for (const b of blocks) assert.deepEqual(out.filter((o) => o.id === b.id), [b]);
    assert.deepEqual(removeBlocks(out, "all").map((b) => b.id).sort(), blocks.map((b) => b.id).sort());
    assert.ok(out.filter((b) => b.ai).every((b) => b.segment_ids!.every((s) => s === "s1")));
  }
});

test("enhance: plan errors, empty notes line, fallback, keep and remove", () => {
  const blocks = [userBlock(1), userBlock(2)];
  assert.deepEqual(planErrors({ sections: [{ title: "A", items: [{ type: "user_block", block_id: "b1" }, { type: "user_block", block_id: "b1" }, { type: "user_block", block_id: "x" }] }] }, blocks).length, 2);
  const empty = planToContent({ sections: [{ title: "Notes", items: [{ type: "ai_block", kind: "paragraph", text: "From the transcript" }] }] }, [], new Set(), newId);
  assert.equal(blockText(empty[0]), EMPTY_NOTES_LINE);
  assert.ok(empty.every((b) => b.ai));
  const fb = fallbackContent({ sections: [{ title: "A", items: [{ type: "ai_block", kind: "paragraph", text: "x".repeat(900) }] }] }, blocks, new Set(), newId);
  assert.deepEqual(fb.filter((b) => !b.ai).map((b) => b.id), ["b1", "b2"]);
  assert.ok(fb.some((b) => blockText(b) === "Added from the transcript"));
  assert.ok(fb.filter((b) => b.ai).every((b) => blockText(b).length <= 400));
  const kept = keepBlocks(fb, [fb.find((b) => b.ai)!.id]);
  assert.equal(kept.filter((b) => b.ai).length, fb.filter((b) => b.ai).length - 1);
});

const facts: MeetingFacts = {
  title: "Morning scrum, 1 Dec",
  heldAt: new Date("2026-12-01T04:00:00Z"),
  timeZone: "Asia/Kolkata",
  type: "Morning scrum",
  linkedTitle: null,
  attendees: ["Aman Raj", "Priya Shah"],
  sections: [{ title: "Action items", kind: "action_items" }],
  instructions: "Focus on blockers",
  summaryLanguage: "english",
  notesOnly: false,
};

test("prompts: cached transcript block, both tools on both calls, forced tool; parsing drops unknown refs and caps", () => {
  const { text, refs } = transcriptLines([
    { id: "seg-a", startMs: 42_000, speaker: "Aman", text: "Priya, login bug कल तक fix कर देना" },
    { id: "seg-b", startMs: 61_000, speaker: "Priya", text: "Okay, by tomorrow." },
  ]);
  assert.match(text, /^\[t1\] 0:42 Aman: /);
  const system = systemBlocks(facts, text, [{ author: "Aman Raj", text: "login bug" }]);
  assert.deepEqual(system.at(-1)!.cache_control, { type: "ephemeral" });
  assert.match(system.at(-1)!.text, /Tuesday, 1 December 2026 \(2026-12-01\)/);
  const s = notesRequest("claude-sonnet-5-5", system, false);
  const e = enhanceRequest("claude-sonnet-5-5", system, "Aman Raj", [userBlock(1)], [{ title: "Action items" }]);
  assert.deepEqual(s.tools, e.tools);
  assert.deepEqual(s.system, e.system);
  assert.equal(s.tool, "submit_meeting_notes");
  assert.equal(e.tool, "submit_enhanced_notes");
  assert.match(e.messages[0].content, /\[b1\] Note 1/);
  const parsed = parseNotes(
    {
      overview: "Daily scrum.",
      topics: [{ title: "Work", points: Array.from({ length: 6 }, (_, i) => ({ text: `Point ${i}`, segment_ids: ["t1", "t9"] })) }, { title: "More", points: Array.from({ length: 6 }, (_, i) => ({ text: `More ${i}`, segment_ids: [] })) }, { title: "", points: [{ text: "dropped", segment_ids: [] }] }],
      decisions: [{ text: "Ship Monday", segment_ids: ["[t2]"] }],
      action_items: [{ text: "Fix login bug", owner_name: "Priya", due_text: "tomorrow", due_date: "2026-12-02", segment_ids: ["t1"] }, { text: "", segment_ids: [] }, { text: "Bad date", due_date: "Friday", segment_ids: [] }],
    },
    refs,
  );
  assert.equal(parsed.topics.length, 2);
  assert.equal(parsed.keyPoints.length, 12);
  assert.deepEqual(parsed.keyPoints[0].segment_ids, ["seg-a"]);
  assert.deepEqual(parsed.decisions[0].segment_ids, ["seg-b"]);
  assert.equal(parsed.actionItems.length, 2);
  assert.equal(parsed.actionItems[0].dueDate, "2026-12-02");
  assert.equal(parsed.actionItems[1].dueDate, null);
  assert.throws(() => parseNotes({ overview: 1 }, refs));
  const plan = parsePlan({ sections: [{ title: "A", items: [{ type: "user_block", block_id: "b1" }, { type: "ai_block", kind: "weird", text: "x", segment_ids: ["t2"] }, { type: "junk" }] }] }, refs);
  assert.deepEqual(plan.sections[0].items, [{ type: "user_block", block_id: "b1" }, { type: "ai_block", kind: "paragraph", text: "x", segment_ids: ["seg-b"] }]);
});

test("owners: full name, unique first name, ambiguous or unknown → null", () => {
  const people = [
    { userId: "u1", name: "Arnav Mehta" },
    { userId: "u2", name: "Arnav Singh" },
    { userId: "u3", name: "Priya Shah" },
    { userId: null, name: "Client Ravi" },
  ];
  assert.equal(matchActionOwner("Priya", people), "u3");
  assert.equal(matchActionOwner("arnav singh", people), "u2");
  assert.equal(matchActionOwner("Arnav", people), null);
  assert.equal(matchActionOwner("Ravi", people), null);
  assert.equal(matchActionOwner(null, people), null);
});

test("access: owner full, attendee edit, shares capped at edit with the union of scopes; clients default to summary and action items", () => {
  assert.equal(meetingLevel({ isOwner: true, isAttendee: false, shareLevel: null }), "full");
  assert.equal(meetingLevel({ isOwner: false, isAttendee: true, shareLevel: "view" }), "edit");
  assert.equal(meetingLevel({ isOwner: false, isAttendee: false, shareLevel: "full" }), "edit");
  assert.equal(meetingLevel({ isOwner: false, isAttendee: false, shareLevel: null }), null);
  assert.equal(meetingScope({ isOwner: false, isAttendee: false, guest: false, shares: [] }), null);
  assert.deepEqual(meetingScope({ isOwner: false, isAttendee: false, guest: true, shares: [null] }), CLIENT_DEFAULT);
  const u = meetingScope({ isOwner: false, isAttendee: false, guest: false, shares: [{ ...CLIENT_DEFAULT, audio: true }, { ...CLIENT_DEFAULT, transcript: true }] })!;
  assert.equal(u.audio && u.transcript && !u.notes, true);
});

test("context precedence (plan 4.3): each row of the matrix", () => {
  const g = (o: Partial<Parameters<typeof contextGrant>[0]>) => contextGrant({ type: "teamspace", access: "follow", guest: false, teamspaceRole: "member", pageLevel: null, ...o });
  // teamspace follow: owner/member edit, viewer view, member-default scope; teamspace guest role and org guests nothing
  assert.deepEqual(g({}), { level: "edit", scope: MEMBER_DEFAULT });
  assert.equal(g({ teamspaceRole: "owner" })?.level, "edit"); // full is the meeting owner's
  assert.equal(g({ teamspaceRole: "viewer" })?.level, "view");
  assert.equal(g({ teamspaceRole: "guest" }), null);
  assert.equal(g({ teamspaceRole: null }), null);
  assert.equal(g({ guest: true }), null);
  assert.equal(g({ access: "invitees_only" }), null);
  // page and client: view, summary and action items; needs page access; never for guests
  assert.deepEqual(g({ type: "page", pageLevel: "edit" }), { level: "view", scope: CONTEXT_VIEW });
  assert.deepEqual(g({ type: "client", pageLevel: "view" }), { level: "view", scope: CONTEXT_VIEW });
  assert.equal(g({ type: "page", pageLevel: null }), null);
  assert.equal(g({ type: "page", pageLevel: "view", guest: true }), null);
  assert.equal(g({ type: "page", pageLevel: "view", access: "invitees_only" }), null);
  assert.equal(g({ type: "personal", pageLevel: "full" }), null);
  assert.equal(g({ type: "calendar_event", pageLevel: "full" }), null);
  // combined with the rest: max level, union of scopes, owner and attendees full
  const ctx = g({ teamspaceRole: "viewer" });
  assert.equal(meetingLevel({ isOwner: false, isAttendee: false, shareLevel: "edit", contextLevel: ctx?.level }), "edit");
  assert.equal(meetingLevel({ isOwner: false, isAttendee: false, shareLevel: null, contextLevel: ctx?.level }), "view");
  assert.equal(meetingLevel({ isOwner: false, isAttendee: false, shareLevel: null, contextLevel: null }), null);
  assert.equal(meetingLevel({ isOwner: false, isAttendee: true, shareLevel: null, contextLevel: "view" }), "edit");
  assert.deepEqual(meetingScope({ isOwner: false, isAttendee: false, guest: false, shares: [], context: ctx?.scope }), MEMBER_DEFAULT);
  assert.deepEqual(meetingScope({ isOwner: false, isAttendee: false, guest: false, shares: [], context: CONTEXT_VIEW }), CONTEXT_VIEW);
  const both = meetingScope({ isOwner: false, isAttendee: false, guest: false, shares: [{ ...CLIENT_DEFAULT, audio: true }], context: CONTEXT_VIEW })!;
  assert.equal(both.audio && both.summary && both.action_items && !both.transcript, true);
  assert.deepEqual(meetingScope({ isOwner: true, isAttendee: false, guest: false, shares: [], context: null }), FULL_SCOPE);
  assert.equal(meetingScope({ isOwner: false, isAttendee: false, guest: false, shares: [], context: null }), null);
  // defaults for "Everyone with access can open this meeting"
  assert.equal(defaultContextAccess({ type: "teamspace" }), "follow");
  assert.equal(defaultContextAccess({ type: "page" }), "follow");
  assert.equal(defaultContextAccess({ type: "page", sharedWithGuest: true }), "invitees_only");
  assert.equal(defaultContextAccess({ type: "page", restricted: true }), "invitees_only");
  assert.equal(defaultContextAccess({ type: "client" }), "invitees_only");
  assert.equal(defaultContextAccess({ type: "personal" }), "invitees_only");
});

test("retention: due date in the workspace time zone; reminders repeat per interval; nothing before the date", () => {
  assert.equal(deleteAfterDate(new Date("2026-12-31T20:00:00Z"), 30, "Asia/Kolkata"), "2027-01-31");
  const now = new Date("2027-02-01T04:00:00Z");
  assert.deepEqual(reminderAction({ deleteAfter: "2027-02-02", deleteStatus: "kept", lastRemindedAt: null, ready: true }, "2027-02-01", 7, now), { due: false, remind: false, first: false });
  assert.deepEqual(reminderAction({ deleteAfter: "2027-01-31", deleteStatus: "kept", lastRemindedAt: null, ready: true }, "2027-02-01", 7, now), { due: true, remind: true, first: true });
  assert.equal(reminderAction({ deleteAfter: "2027-01-01", deleteStatus: "due", lastRemindedAt: new Date("2027-01-29T04:00:00Z"), ready: true }, "2027-02-01", 7, now).remind, false);
  assert.equal(reminderAction({ deleteAfter: "2027-01-01", deleteStatus: "due", lastRemindedAt: new Date("2027-01-25T04:00:00Z"), ready: true }, "2027-02-01", 7, now).remind, true);
  assert.equal(reminderAction({ deleteAfter: "2027-01-01", deleteStatus: "kept", lastRemindedAt: null, ready: false }, "2027-02-01", 7, now).due, false);
});

test("stream tokens: signed for one meeting, and never valid as a collab token (or the other way)", () => {
  process.env.COLLAB_SECRET ??= "x".repeat(40);
  const t = signStreamToken({ userId: "u", name: "U", meetingId: "m1", level: "full", role: "capture" });
  assert.equal(verifyStreamToken(t, "m1")?.role, "capture");
  assert.equal(verifyStreamToken(t, "m2"), null);
  assert.equal(verifyCollabToken(t, process.env.COLLAB_SECRET), null);
  assert.equal(verifyStreamToken(signCollabToken({ u: "u", n: "U", p: "m1", l: "full" }, process.env.COLLAB_SECRET), "m1"), null);
});

test("phase C: reveal of agenda, join link and attendee names; the client level cap; the client preview parts", () => {
  const none = { agenda: false, join_link: false, attendees: false };
  assert.deepEqual(meetingReveal({ isOwner: true, isAttendee: false, shares: [] }), REVEAL_ALL);
  assert.deepEqual(meetingReveal({ isOwner: false, isAttendee: true, shares: [none] }), REVEAL_ALL);
  assert.deepEqual(meetingReveal({ isOwner: false, isAttendee: false, shares: [none] }), none);
  assert.deepEqual(meetingReveal({ isOwner: false, isAttendee: false, shares: [null] }), REVEAL_ALL); // no scope row: everything default-on
  assert.deepEqual(meetingReveal({ isOwner: false, isAttendee: false, shares: [none, { ...none, join_link: true }] }), { ...none, join_link: true }); // union
  assert.deepEqual(meetingReveal({ isOwner: false, isAttendee: false, shares: [none], context: true }), REVEAL_ALL);
  assert.equal(capLevel("edit", "comment"), "comment");
  assert.equal(capLevel("view", "comment"), "view");
  assert.equal(capLevel("comment", "view"), "view");
  assert.equal(capLevel(null, "view"), null);
  const parts = clientParts(CLIENT_DEFAULT, none).filter((p) => p.on).map((p) => p.id);
  assert.deepEqual(parts, ["summary", "action_items"]);
});

test("phase F: company from an email domain (MT-7)", () => {
  assert.equal(companyOf("neha@acme.com"), "Acme");
  assert.equal(companyOf("neha@mail.acme-labs.co.in"), "Acme Labs");
  assert.equal(companyOf("neha@gmail.com"), null);
  assert.equal(companyOf(null), null);
  assert.equal(companyOf("no-at-sign"), null);
});
