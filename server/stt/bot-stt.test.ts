import assert from "node:assert/strict";
import type { IncomingMessage } from "node:http";
import { test } from "node:test";
import { handle, langOf, toWav } from "./bot-stt";

const req = (o: { method?: string; url?: string; auth?: string }) => ({ method: o.method ?? "POST", url: o.url ?? "/v1/audio/transcriptions", headers: o.auth ? { authorization: o.auth } : {} }) as unknown as IncomingMessage;

test("the bot speech door wants the token and knows only its two paths", async () => {
  assert.equal((await handle(req({}), "tok")).status, 401);
  assert.equal((await handle(req({ auth: "Bearer nope" }), "tok")).status, 401);
  assert.equal((await handle(req({ auth: "Bearer tok", url: "/other" }), "tok")).status, 404);
  assert.equal((await handle(req({ auth: "Bearer tok", method: "GET", url: "/v1/models" }), "tok")).status, 200);
});

test("language: en and hi are pinned, auto or anything else lets Whisper detect", () => {
  assert.deepEqual(["en", "hi", "auto", undefined, "de"].map(langOf), ["en", "hi", "hinglish", "hinglish", "hinglish"]);
});

test("a WAV from the bot goes through untouched", async () => {
  const wav = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(60)]);
  assert.equal(await toWav(wav), wav);
});
