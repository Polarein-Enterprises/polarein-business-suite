import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { read } from "./wire.ts";
import { meetLink, service } from "./run.ts";
import type { Browser } from "./browser.ts";

/* A protocol buffer writer for the test: numbers, texts and messages. */
type Msg = [number, number | string | Msg][];
const varint = (n: number): number[] => (n < 128 ? [n] : [(n % 128) | 128, ...varint(Math.floor(n / 128))]);
const pb = (m: Msg): Buffer =>
  Buffer.concat(m.map(([id, v]) => {
    if (typeof v === "number") return Buffer.from([...varint(id * 8), ...varint(v)]);
    const b = typeof v === "string" ? Buffer.from(v) : pb(v);
    return Buffer.concat([Buffer.from([...varint(id * 8 + 2), ...varint(b.length)]), b]);
  }));
const person = (n: number, name: string): Msg => [[1, `spaces/ab/devices/${n}`], [2, name], [3, "https://example.com/a.png"], [4, 1], [29, name.split(" ")[0]]];
const source = (n: number, id: number): Msg => [[1, 1], [2, 1], [4, String(id)], [6, `spaces/ab/devices/${n}`], [8, [[1, id]]]];
const line = (id: string, n: number, name: string, text: string, at: number): Msg => [[1, `spaces/ab/messages/${id}`], [2, `spaces/ab/devices/${n}`], [3, at], [5, [[1, text]]], [6, 1], [8, [[1, name], [2, "https://example.com/a.png"]]]];
const wrapped = (m: Msg) => pb([[1, [[2, [[13, [[1, [[1, [[1, 45]]], [2, m]]]]]]]]]]);

test("names, sound sources and chat are read from Meet's messages, however they are packed", () => {
  const at = 1798103373430;
  assert.deepEqual(read(gzipSync(wrapped(person(411, "Asha Rao")))).names, [["spaces/ab/devices/411", "Asha Rao"]]);
  assert.deepEqual(read(wrapped(source(411, 2501032106))).sources, [[2501032106, "spaces/ab/devices/411"]]);
  const chat = [{ id: "spaces/ab/messages/9", at, name: "Asha Rao", text: "task: कीमत भेजो https://example.com by Friday" }];
  const msg = wrapped(line("9", 411, "Asha Rao", chat[0].text, at));
  assert.deepEqual(read(msg).chat, chat);
  assert.deepEqual(read(Buffer.from(wrapped(person(1, "Bo")).toString("base64"))).names, [["spaces/ab/devices/1", "Bo"]]);
  assert.deepEqual(read(Buffer.concat([Buffer.from([0x12, 0xa8, 0x02]), gzipSync(msg)])).chat, chat);
  for (const junk of [Buffer.alloc(0), Buffer.from("hello"), Buffer.from([0x1f, 0x8b, 8, 1, 2]), Buffer.alloc(500, 255)]) assert.deepEqual(read(junk), { names: [], sources: [], chat: [] });
});

test("only Google Meet's own links are opened", () => {
  assert.equal(meetLink("https://meet.google.com/abc-defg-hij?authuser=1"), "https://meet.google.com/abc-defg-hij");
  for (const bad of ["http://meet.google.com/abc-defg-hij", "https://meet.google.com.evil.com/abc-defg-hij", "https://meet.google.com/new", "https://meet.google.com@evil.com/abc-defg-hij", "file:///etc/passwd", "http://169.254.169.254/", "x", 3, null]) assert.equal(meetLink(bad), null, String(bad));
});

/** A browser that shows what the test says Meet would show. */
function fakeMeet() {
  const m = { see: { host: "meet.google.com", text: "", count: 1 } as Record<string, unknown>, buttons: [] as string[], pressed: [] as string[], typed: [] as string[], tell: (_: object) => {}, closed: 0 };
  const page = {
    send: async () => ({}),
    on: (_: string, l: (p: object) => void) => (m.tell = (e) => l({ name: "pbsNotetaker", payload: JSON.stringify(e) })),
    click: async (x: number) => void m.pressed.push(m.buttons[x]),
    type: async (t: string) => void m.typed.push(t),
    enter: async () => {},
    close: async () => {},
    eval: async (code: string) => {
      if (code.includes("__pbs.look()")) return m.see;
      const spot = /__pbs\.spot\((.*)\) : null/.exec(code);
      if (spot) return ((i) => (i < 0 ? null : [i, 0]))(m.buttons.findIndex((b) => new RegExp(JSON.parse(spot[1]), "i").test(b)));
      return code.startsWith("Boolean(");
    },
  };
  const browser = { gone: new Promise<void>(() => {}), page: async () => page, close: async () => void m.closed++ };
  return { m, open: () => browser as unknown as Browser };
}
const until = async (what: () => unknown, ms = 8000) => {
  for (const end = Date.now() + ms; !(await what()); ) {
    assert.ok(Date.now() < end, `waited too long for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
};

test("a call from the join to the deletion of its sound", { timeout: 30_000 }, async () => {
  const data = mkdtempSync(path.join(tmpdir(), "nt-"));
  const { m, open } = fakeMeet();
  const s = service({ token: "t".repeat(24), data, profile: "/nowhere", open });
  await new Promise<void>((r) => s.server.listen(0, "127.0.0.1", r));
  const api = async (method: string, at: string, body?: object, token = "t".repeat(24)) => fetch(`http://127.0.0.1:${(s.server.address() as AddressInfo).port}${at}`, { method, headers: { authorization: `Bearer ${token}` }, body: body && JSON.stringify(body) });
  try {
    assert.equal((await api("GET", "/calls/1", undefined, "wrong")).status, 401);
    assert.equal((await api("POST", "/calls", { url: "https://example.com" })).status, 400);
    // Its account is in the call already: "Switch here" would throw that person out.
    m.buttons = ["Switch here", "Other ways to join"];
    const url = "https://meet.google.com/abc-defg-hij";
    const { id } = (await (await api("POST", "/calls", { url, name: "ZZ bot", notice: "ZZ bot is recording." })).json()) as { id: number };
    assert.equal((await api("POST", "/calls", { url })).status, 409, "one per call");
    await until(() => m.pressed.includes("Other ways to join"));
    m.buttons = ["Switch here", "add_to_queue Join here too"];
    await until(() => m.pressed.includes("add_to_queue Join here too"));
    assert.ok(!m.pressed.includes("Switch here"));
    const state = async () => ((await (await api("GET", `/calls/${id}`)).json()) as { state: string }).state;
    m.see = { ...m.see, waiting: true };
    await until(async () => (await state()) === "lobby");
    m.see = { host: "meet.google.com", text: "", count: 2, inCall: true };
    await until(async () => (await state()) === "active");
    await until(() => m.typed.includes("ZZ bot is recording."));

    const at = 1798103373000;
    const channel = (b: Buffer) => m.tell({ type: "channel", label: "collections", at, data: b.toString("base64") });
    m.tell({ type: "started", at });
    channel(wrapped(person(411, "Asha Rao")));
    channel(wrapped(source(411, 77)));
    for (const ms of [250, 500, 750, 5000]) m.tell({ type: "voice", at: at + ms, on: [77, 42] });
    channel(wrapped(line("1", 411, "Asha Rao", "task: send the list", at + 2000)));
    channel(wrapped(line("1", 411, "Asha Rao", "task: send the list", at + 2000))); // Meet repeats itself
    channel(wrapped(line("2", 1, "Aman", "ZZ bot is recording.", at)));
    m.tell({ type: "sound", at, data: Buffer.from("one").toString("base64") });
    assert.equal((await api("GET", `/calls/${id}/audio`)).status, 409, "still running");
    assert.equal(await (await api("GET", `/calls/${id}/audio?sofar`)).text(), "one");
    assert.equal((await api("DELETE", `/calls/${id}`)).status, 409);
    m.tell({ type: "sound", at, data: Buffer.from("two").toString("base64") });

    m.see = { host: "meet.google.com", text: "", over: true };
    await until(async () => (await state()) === "left");
    await until(() => m.closed === 1); // no call left: no browser either
    assert.equal(await (await api("GET", `/calls/${id}/audio`)).text(), "onetwo");
    assert.deepEqual(await (await api("GET", `/calls/${id}/events`)).json(), {
      startedAt: at,
      spoke: [{ name: "Asha Rao", startMs: at, endMs: at + 750 }, { name: "Asha Rao", startMs: at + 4750, endMs: at + 5000 }],
      chat: [{ name: "Asha Rao", text: "task: send the list", at: at + 2000 }],
    });
    assert.equal((await api("DELETE", `/calls/${id}`)).status, 200);
    assert.equal((await api("GET", `/calls/${id}`)).status, 404);

    m.see = { host: "accounts.google.com", text: "" };
    const two = (await (await api("POST", "/calls", { url })).json()) as { id: number };
    await until(async () => ((await (await api("GET", `/calls/${two.id}`)).json()) as { reason?: string }).reason?.includes("signed out"));
  } finally {
    await s.stop();
    rmSync(data, { recursive: true, force: true });
  }
});
