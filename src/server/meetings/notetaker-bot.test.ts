import assert from "node:assert/strict";
import { test } from "node:test";
import { BotUnavailable, mapVexaStatus, vexaAdapter, vexaLines } from "./notetaker-bot";

test("Vexa statuses map to ours", () => {
  const s = (x: string, data?: Record<string, unknown>) => mapVexaStatus(x, data);
  assert.deepEqual(["requested", "joining", "awaiting_admission", "active", "stopping", "completed"].map((x) => s(x).state), ["joining", "joining", "lobby", "active", "left", "left"]);
  assert.deepEqual(s("failed", { error_details: "admission rejected" }), { state: "failed", reason: "admission rejected" });
  assert.equal(s("failed", { reason: "Error: no name input" }).reason, "Error: no name input");
  assert.equal(s("needs_help").state, "failed");
});

test("only confirmed spoken lines are kept; the bot's own and chat lines are not", () => {
  const lines = vexaLines([{ speaker: "Ana", text: " Hi ", start: 1.5, end: 2, completed: true }, { speaker: "Ana", text: "draft", start: 3, end: 4, completed: false }, { speaker: "Polarein Notetaker", text: "x", start: 5, end: 6 }, { speaker: "Bo", text: "chat", start: 7, end: 8, source: "chat" }, { speaker: "Cy", text: "", start: 9, end: 10 }], "Polarein Notetaker");
  assert.deepEqual(lines, [{ speaker: "Ana", text: "Hi", startMs: 1500, endMs: 2000, language: undefined }]);
});

test("the Vexa adapter sends the link and the bot's name, and says plainly when it isn't set up", async () => {
  const calls: { method: string; url: string; body: string }[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    calls.push({ method: init?.method ?? "GET", url, body: String(init?.body ?? "") });
    return new Response(JSON.stringify({ native_meeting_id: "abc-defg-hij", platform: "google_meet", status: "active", segments: [{ speaker: "Ana", text: "Hi", start: 1, end: 2, completed: true }] }), { status: 200 });
  }) as unknown as typeof fetch;
  const a = vexaAdapter({ VEXA_API_URL: "http://127.0.0.1:18056/", VEXA_API_KEY: "k" }, f);
  const ref = await a.join({ meetingUrl: "https://meet.google.com/abc-defg-hij", platform: "google_meet", name: "Polarein Notetaker", language: "hinglish" });
  assert.deepEqual(ref, { platform: "google_meet", nativeId: "abc-defg-hij" });
  assert.equal(calls[0].url, "http://127.0.0.1:18056/bots");
  assert.deepEqual(JSON.parse(calls[0].body), { platform: "google_meet", meeting_url: "https://meet.google.com/abc-defg-hij", bot_name: "Polarein Notetaker", language: "auto", transcribe_enabled: true, recording_enabled: true });
  const p = await a.poll(ref, 0, "Polarein Notetaker");
  assert.equal(p.bot.state, "active");
  assert.equal(p.lines.length, 1);
  await a.leave(ref);
  assert.equal(calls[2].method, "DELETE");
  await assert.rejects(() => vexaAdapter({}, f).join({ meetingUrl: "https://meet.google.com/x", platform: "google_meet", name: "n", language: "en" }), BotUnavailable);
});

test("without a live transcript the bot records: its sound is taken once complete, then deleted there; with one it only sends lines", async () => {
  const calls: string[] = [];
  let body = "";
  let status = "in_progress";
  const f = (async (url: string, init?: RequestInit) => {
    const at = url.replace("http://v", "");
    calls.push(`${init?.method ?? "GET"} ${at}`);
    if (at === "/bots") return (body = String(init?.body)), Response.json({ id: 7, native_meeting_id: "abc", platform: "google_meet" });
    if (at === "/recordings?meeting_id=7") return Response.json({ recordings: [{ id: 70, status }] });
    if (at.startsWith("/recordings/70/master")) return Response.json({ raw_url: "/recordings/70/media/1/raw?type=audio" });
    if (at === "/transcripts/by-id/7") return Response.json({ segments: [{ speaker: "Ana", text: "voice 1", start: 1798043445.6, end: 1798043447, completed: true, source: "glow-bound" }, { speaker: "Speaker", text: "voice 2", start: 1798043448, end: 1798043449, completed: true, source: "provisional-cluster-id" }] });
    return new Response("sound");
  }) as unknown as typeof fetch;
  const j = { meetingUrl: "https://meet.google.com/abc", platform: "google_meet", name: "n", language: "en" as const };
  const a = vexaAdapter({ VEXA_API_URL: "http://v" }, f);
  assert.deepEqual(await a.join(j), { platform: "google_meet", nativeId: "abc", audioId: 7 });
  assert.equal(await a.audio!(7, false), null, "still being recorded");
  assert.ok(await a.audio!(7, true), "a crashed bot's recording is taken as it is");
  status = "completed";
  assert.equal(await new Response(await a.audio!(7, false)).text(), "sound");
  assert.deepEqual(await a.spoke!(7, "n"), [{ name: "Ana", startMs: 1798043445600, endMs: 1798043447000 }], "only what it could name");
  await a.forgetAudio!(7);
  assert.equal(calls.at(-1), "DELETE /recordings/70");
  assert.deepEqual(await vexaAdapter({ VEXA_API_URL: "http://v", MEETINGS_LIVE_TRANSCRIPT: "1" }, f).join(j), { platform: "google_meet", nativeId: "abc" });
  assert.deepEqual([JSON.parse(body).transcribe_enabled, JSON.parse(body).recording_enabled], [true, false]);
});
