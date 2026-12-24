import assert from "node:assert/strict";
import { test } from "node:test";
import { MEETING_DEFAULTS } from "./settings";
import { autoStartDue, BOT_WAIT_MS, botConfigured, botPlatforms, dueForDispatch, LEAD_MS, MAX_AUTO_TRIES, noBotReason, notetakerView, notetakerWanted, overdue, readNt, type DueInput, type Nt } from "./notetaker";

test("notetaker is off by default; needs a bot service", () => {
  assert.equal(MEETING_DEFAULTS.notetakerEnabled, false);
  assert.equal(botConfigured({}), false);
  assert.equal(botConfigured({ VEXA_API_URL: " " }), false);
  assert.equal(botConfigured({ VEXA_API_URL: "http://x" }), true);
  assert.equal(botConfigured({ NOTETAKER_URL: "http://x" }), false, "no token, no notetaker");
  const own = { NOTETAKER_URL: "http://x", NOTETAKER_TOKEN: "t", VEXA_API_URL: "http://y", VEXA_ZOOM: "1" };
  assert.equal(botConfigured(own), true);
  assert.deepEqual(botPlatforms(own), { google_meet: true, teams: false, zoom: false, jitsi: false });
});

const on = { notetakerEnabled: true, notetakerName: "Polarein Notetaker" };
const off = { ...on, notetakerEnabled: false };
const start = new Date("2026-12-20T10:00:00Z");
const meet = (o: Partial<DueInput> = {}): DueInput => ({ status: "scheduled", mode: "online", platform: "google_meet", joinUrl: "https://meet.google.com/abc-defg-hij", heldAt: start, scheduledEnd: new Date(start.getTime() + 30 * 60_000), options: {}, ...o });
const at = (ms: number) => new Date(start.getTime() + ms);
const nt = (o: Partial<Nt>): Nt => ({ state: "failed", since: start.toISOString(), attempts: 1, ...o });

test("the bot is sent a minute before the start, not earlier, and not after the end", () => {
  assert.equal(dueForDispatch(at(-LEAD_MS - 1000), meet(), on), false);
  assert.equal(dueForDispatch(at(-LEAD_MS), meet(), on), true);
  assert.equal(dueForDispatch(at(5 * 60_000), meet(), on), true); // late planned start still joins
  assert.equal(dueForDispatch(at(30 * 60_000), meet(), on), false);
  assert.equal(dueForDispatch(at(-1000), meet({ scheduledEnd: null }), on), true); // no end: treated as an hour
  assert.equal(dueForDispatch(at(61 * 60_000), meet({ scheduledEnd: null }), on), false);
});

test("in-person, phone and link-less meetings never get a bot", () => {
  assert.match(noBotReason(meet({ mode: "in_person", joinUrl: null }), on)!, /never get/);
  assert.match(noBotReason(meet({ mode: "phone_call" }), on)!, /never get/);
  assert.match(noBotReason(meet({ joinUrl: null }), on)!, /no video link/);
  assert.equal(dueForDispatch(at(0), meet({ mode: "in_person" }), on), false);
});

test("the switches: the meeting's own choice beats the organisation's default", () => {
  assert.equal(notetakerWanted({}, on), true);
  assert.equal(notetakerWanted({}, off), false);
  assert.equal(notetakerWanted({ notetaker: false }, on), false);
  assert.equal(notetakerWanted({ notetaker: true }, off), true);
  assert.equal(dueForDispatch(at(0), meet({ options: { notetaker: false } }), on), false);
  assert.equal(dueForDispatch(at(0), meet(), off), false);
  assert.equal(dueForDispatch(at(0), meet({ options: { notetaker: true } }), off), true);
});

test("platforms: Meet and Teams always; Zoom and Jitsi only when the service is set up for them; others never", () => {
  const p = (zoom: boolean, jitsi: boolean) => ({ google_meet: true as const, teams: true as const, zoom, jitsi });
  assert.equal(noBotReason(meet({ platform: "teams" }), on, p(false, false)), null);
  assert.match(noBotReason(meet({ platform: "zoom" }), on, p(false, false))!, /can't join/);
  assert.equal(noBotReason(meet({ platform: "zoom" }), on, p(true, false)), null);
  assert.equal(noBotReason(meet({ platform: "jitsi" }), on, p(false, true)), null);
  assert.match(noBotReason(meet({ platform: "webex" }), on, p(true, true))!, /can't join/);
});

test("retries: a failed join is tried again after its wait, up to three times; a started or left bot is not resent", () => {
  const retry = (o: Partial<Nt>) => dueForDispatch(at(2 * 60_000), meet({ options: { nt: nt(o) } }), on);
  assert.equal(retry({ retryAt: at(3 * 60_000).toISOString() }), false);
  assert.equal(retry({ retryAt: at(60_000).toISOString() }), true);
  assert.equal(retry({ attempts: MAX_AUTO_TRIES }), false);
  for (const state of ["requested", "lobby", "in_call", "left", "removed", "skipped"] as const) assert.equal(retry({ state }), false);
});

test("a bot still outside long after the planned end gives up", () => {
  assert.equal(overdue(at(30 * 60_000 + 14 * 60_000), meet()), false);
  assert.equal(overdue(at(30 * 60_000 + 16 * 60_000), meet()), true);
});

test("what the meeting page shows: state label, Retry only when it can, Remove only while the bot is there", () => {
  const v = (o: Partial<DueInput>) => notetakerView(meet(o), on);
  assert.equal(v({}).state, null);
  assert.equal(v({ options: { nt: nt({ state: "lobby" }) } }).label, "Waiting to be let in");
  assert.deepEqual([v({ options: { nt: nt({ state: "lobby" }) } }).canRemove, v({ options: { nt: nt({ state: "lobby" }) } }).canRetry], [true, false]);
  assert.deepEqual([v({ options: { nt: nt({ state: "failed" }) } }).canRemove, v({ options: { nt: nt({ state: "failed" }) } }).canRetry], [false, true]);
  assert.equal(v({ status: "ready", options: { nt: nt({ state: "left" }) } }).canRetry, false);
  assert.equal(v({ mode: "in_person", joinUrl: null }).eligible, false);
  assert.equal(readNt({ nt: { state: "bogus" } }), null);
});

test("Transcribe automatically asks for the bot unless the meeting's own switch says no", () => {
  assert.equal(notetakerWanted({ autoTranscribe: true }, off), true);
  assert.equal(notetakerWanted({ autoTranscribe: true, notetaker: false }, on), false);
  assert.equal(dueForDispatch(at(0), meet({ options: { autoTranscribe: true } }), off), true);
});

test("browser fallback: waits a minute for the bot, starts at once when no bot is expected, never without the setting", () => {
  const auto = meet({ options: { autoTranscribe: true } });
  const bot = { configured: true };
  assert.equal(autoStartDue(at(-1000), auto, on, bot), false, "before the start time");
  assert.equal(autoStartDue(at(0), auto, on, bot), false, "the bot gets its minute");
  assert.equal(autoStartDue(at(BOT_WAIT_MS), auto, on, bot), true, "bot has not joined after a minute");
  assert.equal(autoStartDue(at(0), auto, on, { configured: false }), true, "no bot service: start at once");
  assert.equal(autoStartDue(at(0), meet({ options: { autoTranscribe: true, notetaker: false } }), on, bot), true, "bot switched off");
  assert.equal(autoStartDue(at(0), meet({ mode: "in_person", joinUrl: null, options: { autoTranscribe: true } }), on, bot), true, "in person has no bot");
  assert.equal(autoStartDue(at(0), meet({ options: { autoTranscribe: true, nt: nt({ attempts: MAX_AUTO_TRIES }) } }), on, bot), true, "the bot gave up");
  assert.equal(autoStartDue(at(BOT_WAIT_MS), meet(), on, bot), false, "no autoTranscribe: only ever a prompt");
  assert.equal(autoStartDue(at(BOT_WAIT_MS), meet({ status: "recording", options: { autoTranscribe: true } }), on, bot), false, "already taken");
});

test("the bot's call keeps going past the planned end; only a real end or the backstop stops it", () => {
  // The bot already in the call is never judged by the planned end (overdue only judges a bot not let in).
  assert.equal(overdue(at(45 * 60_000), meet()), false);
  assert.equal(dueForDispatch(at(45 * 60_000), meet({ status: "recording" }), on), false, "never sent a second bot");
});
