import assert from "node:assert/strict";
import { test } from "node:test";
import { parseQuickAdd, parseQuickDate } from "./quick-add";

// Mon 21 Dec 2026, 09:00 UTC = 14:30 in Kolkata, 09:00 in London, 04:00 in New York.
const NOW = new Date("2026-12-21T09:00:00Z");
const IST = "Asia/Kolkata";
const LON = "Europe/London";
const NYC = "America/New_York";

type Row = [text: string, zone: string, title: string, start: string, end: string, allDay?: boolean];
const rows: Row[] = [
  // the four examples from the brief
  ["Lunch with Rhea Tue 1pm", IST, "Lunch with Rhea", "2026-12-22T13:00:00+05:30", "2026-12-22T14:00:00+05:30"],
  ["Standup tomorrow 10:00 30m", IST, "Standup", "2026-12-22T10:00:00+05:30", "2026-12-22T10:30:00+05:30"],
  ["Offsite 24 Dec all day", IST, "Offsite", "2026-12-24", "2026-12-25", true],
  ["Call at 3pm for 1h", IST, "Call", "2026-12-21T15:00:00+05:30", "2026-12-21T16:00:00+05:30"],
  // relative days
  ["Gym today 6pm", IST, "Gym", "2026-12-21T18:00:00+05:30", "2026-12-21T19:00:00+05:30"],
  ["Gym tonight 8pm", LON, "Gym", "2026-12-21T20:00:00+00:00", "2026-12-21T21:00:00+00:00"],
  ["Dentist tmrw 9am", LON, "Dentist", "2026-12-22T09:00:00+00:00", "2026-12-22T10:00:00+00:00"],
  ["Plan the week tomorrow", LON, "Plan the week", "2026-12-22", "2026-12-23", true],
  // weekdays: later this week, today when still ahead, a week on when passed, "next"
  ["Sync Fri 11am", LON, "Sync", "2026-12-25T11:00:00+00:00", "2026-12-25T12:00:00+00:00"],
  ["Sync Mon 5pm", IST, "Sync", "2026-12-21T17:00:00+05:30", "2026-12-21T18:00:00+05:30"],
  ["Sync Monday 9am", IST, "Sync", "2026-12-28T09:00:00+05:30", "2026-12-28T10:00:00+05:30"],
  ["Sync next monday 5pm", IST, "Sync", "2026-12-28T17:00:00+05:30", "2026-12-28T18:00:00+05:30"],
  ["Retro on Thursday at 4:30pm", LON, "Retro", "2026-12-24T16:30:00+00:00", "2026-12-24T17:30:00+00:00"],
  ["Park run Sat", LON, "Park run", "2026-12-26", "2026-12-27", true],
  // 12h and 24h clocks
  ["Brief 12am", LON, "Brief", "2026-12-22T00:00:00+00:00", "2026-12-22T01:00:00+00:00"],
  ["Lunch 12pm", LON, "Lunch", "2026-12-21T12:00:00+00:00", "2026-12-21T13:00:00+00:00"],
  ["Lunch noon tomorrow", LON, "Lunch", "2026-12-22T12:00:00+00:00", "2026-12-22T13:00:00+00:00"],
  ["Review 17:45", LON, "Review", "2026-12-21T17:45:00+00:00", "2026-12-21T18:45:00+00:00"],
  ["Review 9:05 tomorrow", LON, "Review", "2026-12-22T09:05:00+00:00", "2026-12-22T10:05:00+00:00"],
  ["Review 11:30pm", LON, "Review", "2026-12-21T23:30:00+00:00", "2026-12-22T00:30:00+00:00"],
  ["Review 6 P.M.", LON, "Review", "2026-12-21T18:00:00+00:00", "2026-12-21T19:00:00+00:00"],
  // no date: the next time that hour comes round
  ["Gym 6am", IST, "Gym", "2026-12-22T06:00:00+05:30", "2026-12-22T07:00:00+05:30"],
  ["Gym 3pm", IST, "Gym", "2026-12-21T15:00:00+05:30", "2026-12-21T16:00:00+05:30"],
  ["Gym 2:30pm", IST, "Gym", "2026-12-22T14:30:00+05:30", "2026-12-22T15:30:00+05:30"], // exactly now has started
  // durations
  ["Deep work 2pm 2h", LON, "Deep work", "2026-12-21T14:00:00+00:00", "2026-12-21T16:00:00+00:00"],
  ["Deep work 2pm for 1.5h", LON, "Deep work", "2026-12-21T14:00:00+00:00", "2026-12-21T15:30:00+00:00"],
  ["Deep work 2pm 1h30m", LON, "Deep work", "2026-12-21T14:00:00+00:00", "2026-12-21T15:30:00+00:00"],
  ["Deep work 2pm 90 min", LON, "Deep work", "2026-12-21T14:00:00+00:00", "2026-12-21T15:30:00+00:00"],
  ["Deep work 2pm for 2 hours", LON, "Deep work", "2026-12-21T14:00:00+00:00", "2026-12-21T16:00:00+00:00"],
  ["Chat 2pm 15m", LON, "Chat", "2026-12-21T14:00:00+00:00", "2026-12-21T14:15:00+00:00"],
  // fixed dates
  ["Party Dec 31 9pm", LON, "Party", "2026-12-31T21:00:00+00:00", "2026-12-31T22:00:00+00:00"],
  ["Party 31st December 9pm", LON, "Party", "2026-12-31T21:00:00+00:00", "2026-12-31T22:00:00+00:00"],
  ["Kickoff 5 Jan 10am", LON, "Kickoff", "2027-01-05T10:00:00+00:00", "2027-01-05T11:00:00+00:00"], // passed this year: next year
  ["Kickoff 2027-03-04 10:00", LON, "Kickoff", "2027-03-04T10:00:00+00:00", "2027-03-04T11:00:00+00:00"],
  ["Kickoff 4 Mar 2028 all day", LON, "Kickoff", "2028-03-04", "2028-03-05", true],
  ["Away 21 Dec all day", LON, "Away", "2026-12-21", "2026-12-22", true],
  ["Away all day", LON, "Away", "2026-12-21", "2026-12-22", true],
  ["Year end 31 Dec", LON, "Year end", "2026-12-31", "2027-01-01", true],
  ["Leap 29 Feb 2028 all day", LON, "Leap", "2028-02-29", "2028-03-01", true],
  // zones: Kolkata (+05:30, no DST), London winter, New York winter, and the day change
  ["Call Tue 9am", NYC, "Call", "2026-12-22T09:00:00-05:00", "2026-12-22T10:00:00-05:00"],
  ["Late call 11:30pm", IST, "Late call", "2026-12-21T23:30:00+05:30", "2026-12-22T00:30:00+05:30"],
  ["Gym 6am", NYC, "Gym", "2026-12-21T06:00:00-05:00", "2026-12-21T07:00:00-05:00"], // 04:00 there, so still ahead
  // the day changes with the zone: 21 Dec 23:00 UTC is already Tuesday in Kolkata
  // (handled below with another "now")
  // titles
  ["Lunch, with Rhea; tue 1pm", LON, "Lunch with Rhea", "2026-12-22T13:00:00+00:00", "2026-12-22T14:00:00+00:00"],
  ["tue 1pm Lunch with Rhea", LON, "Lunch with Rhea", "2026-12-22T13:00:00+00:00", "2026-12-22T14:00:00+00:00"],
  ["LUNCH TUE 1PM", LON, "LUNCH", "2026-12-22T13:00:00+00:00", "2026-12-22T14:00:00+00:00"],
  ["Q4 plan 3pm", LON, "Q4 plan", "2026-12-21T15:00:00+00:00", "2026-12-21T16:00:00+00:00"],
];
for (const [text, zone, title, start, end, allDay] of rows) {
  test(`quick-add: ${text} (${zone})`, () => {
    assert.deepEqual(parseQuickAdd(text, zone, NOW), { kind: "event", title, start, end, allDay: allDay ?? false });
  });
}

test("quick-add: the local day decides 'today' (21 Dec 23:00 UTC is Tuesday in Kolkata)", () => {
  const late = new Date("2026-12-21T23:00:00Z");
  assert.equal(parseQuickAdd("Gym tomorrow 7am", IST, late)?.start, "2026-12-23T07:00:00+05:30");
  assert.equal(parseQuickAdd("Gym tomorrow 7am", LON, late)?.start, "2026-12-22T07:00:00+00:00");
});

test("quick-add: summer time uses the zone's offset on that day", () => {
  assert.equal(parseQuickAdd("Launch 1 Jul 2027 10am", LON, NOW)?.start, "2027-07-01T10:00:00+01:00");
  assert.equal(parseQuickAdd("Launch 1 Jul 2027 10am", NYC, NOW)?.start, "2027-07-01T10:00:00-04:00");
  assert.equal(parseQuickAdd("Launch 1 Jul 2027 10am", IST, NOW)?.start, "2027-07-01T10:00:00+05:30");
});

test("quick-add: an hour that doesn't exist (spring forward) lands after the gap; a duration is real time", () => {
  const r = parseQuickAdd("Early 28 Mar 2027 1:30am 2h", LON, NOW);
  assert.equal(r?.start, "2027-03-28T02:30:00+01:00");
  assert.equal(r?.end, "2027-03-28T04:30:00+01:00");
  const across = parseQuickAdd("Night 27 Mar 2027 11pm 3h", LON, NOW);
  assert.equal(across?.end, "2027-03-28T03:00:00+01:00");
});

const nulls: string[] = [
  "", "   ", "Lunch", "Lunch with Rhea", "Q4 plan", // no time or date
  "Call at 3", "Meet @ 4", "Call at 3 tomorrow", // am or pm?
  "Lunch 13pm", "Lunch 0pm", "Lunch 25:00", "Lunch 10:75", // impossible clock
  "Party 31 Feb", "Party Feb 30 2027", "Party 2026-13-01", // impossible date
  "Lunch Tue Wed 1pm", "Lunch tomorrow Friday", "Lunch 24 Dec 25 Dec", // two dates
  "Lunch 1pm 2pm", "Lunch 1pm 14:00", // two times
  "Offsite 24 Dec 3pm all day", "Offsite 24 Dec all day 2h", // all-day with a clock or a length
  "Lunch 1pm for 0m", "Lunch 1pm 25h", // bad lengths
  "Tue 1pm", "1pm", "tomorrow", "24 Dec all day", // nothing left for a title
  "Lunch 1pm 30m 45m", // two lengths
];
for (const text of nulls) test(`quick-add: ambiguous or incomplete → null: ${JSON.stringify(text)}`, () => assert.equal(parseQuickAdd(text, LON, NOW), null));

test("quick-add: over-long input is refused", () => {
  assert.equal(parseQuickAdd(`${"a".repeat(300)} tue 1pm`, LON, NOW), null);
  assert.equal(parseQuickAdd(`${"a".repeat(250)} tue 1pm`.slice(0, 300), LON, NOW), null);
});

test("quick-add: the draft never claims a meeting or task", () => {
  assert.equal(parseQuickAdd("Standup tomorrow 10:00", LON, NOW)?.kind, "event");
});

test("parseQuickDate: a date alone, for Go to date", () => {
  assert.equal(parseQuickDate("24 dec", IST, NOW), "2026-12-24");
  assert.equal(parseQuickDate("Dec 24", IST, NOW), "2026-12-24");
  assert.equal(parseQuickDate("2027-01-05", IST, NOW), "2027-01-05");
  assert.equal(parseQuickDate("tomorrow", IST, NOW), "2026-12-22");
  assert.equal(parseQuickDate("today", IST, NOW), "2026-12-21");
  assert.equal(parseQuickDate("mon", IST, NOW), "2026-12-21");
  assert.equal(parseQuickDate("next mon", IST, NOW), "2026-12-28");
  assert.equal(parseQuickDate("fri", IST, NOW), "2026-12-25");
  assert.equal(parseQuickDate("5 jan", IST, NOW), "2027-01-05");
  for (const bad of ["", "lunch", "24 dec 3pm", "31 feb", "24 dec lunch", "tue wed"]) assert.equal(parseQuickDate(bad, IST, NOW), null, bad);
});
