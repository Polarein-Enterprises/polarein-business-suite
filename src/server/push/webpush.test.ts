import assert from "node:assert/strict";
import { createECDH, createDecipheriv, hkdfSync } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { OutboundError } from "../net/pinned-request";
import type { PinnedDeps } from "../net/pinned-request";
import { encryptPayload, sendWebPush, vapidFromEnv, vapidJwt, verifyVapidJwt } from "./webpush";

const B = (s: string) => Buffer.from(s, "base64url");
const A = {
  plain: Buffer.from("When I grow up, I want to be a watermelon"),
  asPrivate: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
  uaPublic: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  salt: "DGv6ra1nlYgDCS1FRnbzlw",
  auth: "BTBZMqHH6r4Tts7J_aSIgg",
};
const EXPECT_HEADER = "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8";
const EXPECT_CIPHER = "8pfeW0KbunFT06SuDKoJH9Ql87S1QUrdirN6GcG7sFz1y1sqLgVi1VhjVkHsUoEsbI_0LpXMuGvnzQ";

test("RFC 8291 appendix A: header and ciphertext match the published vector", () => {
  const out = encryptPayload(A.plain, A.uaPublic, A.auth, { salt: B(A.salt), asPrivate: B(A.asPrivate) });
  // 86 and 54 bytes are not multiples of 3, so compare the two parts as bytes, not as one base64 string.
  assert.deepEqual(out, Buffer.concat([B(EXPECT_HEADER), B(EXPECT_CIPHER)]));
});

test("the receiving side decrypts a fresh message (random salt and key); an oversize payload is refused", () => {
  const ua = createECDH("prime256v1");
  ua.generateKeys();
  const auth = Buffer.from("0123456789abcdef");
  const body = encryptPayload(Buffer.from("hello"), ua.getPublicKey().toString("base64url"), auth.toString("base64url"));
  const salt = body.subarray(0, 16);
  const asPub = body.subarray(21, 21 + body[20]);
  const ikm = Buffer.from(hkdfSync("sha256", ua.computeSecret(asPub), auth, Buffer.concat([Buffer.from("WebPush: info\0"), ua.getPublicKey(), asPub]), 32));
  const d = createDecipheriv("aes-128-gcm", Buffer.from(hkdfSync("sha256", ikm, salt, "Content-Encoding: aes128gcm\0", 16)), Buffer.from(hkdfSync("sha256", ikm, salt, "Content-Encoding: nonce\0", 12)));
  const rest = body.subarray(21 + body[20]);
  d.setAuthTag(rest.subarray(rest.length - 16));
  const plain = Buffer.concat([d.update(rest.subarray(0, rest.length - 16)), d.final()]);
  assert.equal(plain.toString(), "hello\u0002");
  assert.throws(() => encryptPayload(Buffer.alloc(4000), ua.getPublicKey().toString("base64url"), auth.toString("base64url")));
});

const pair = () => {
  const e = createECDH("prime256v1");
  e.generateKeys();
  return { publicKey: e.getPublicKey().toString("base64url"), privateKey: e.getPrivateKey().toString("base64url"), subject: "mailto:a@example.com" };
};

test("VAPID JWT: audience is the origin, expiry is under 12 h, signature verifies, a wrong key does not", () => {
  const v = pair();
  const now = Date.now();
  const jwt = vapidJwt("https://fcm.googleapis.com/fcm/send/abc", v, now);
  const c = verifyVapidJwt(jwt, v.publicKey)!;
  assert.equal(c.aud, "https://fcm.googleapis.com");
  assert.equal(c.sub, "mailto:a@example.com");
  assert.ok(c.exp - now / 1000 <= 12 * 3600);
  assert.equal(verifyVapidJwt(jwt, pair().publicKey), null);
  assert.equal(vapidFromEnv({ VAPID_PUBLIC_KEY: v.publicKey, VAPID_PRIVATE_KEY: v.privateKey, VAPID_SUBJECT: "mailto:a@example.com" } as never)?.subject, "mailto:a@example.com");
  assert.equal(vapidFromEnv({} as never), null);
});

test("sendWebPush: fake push service sees the vapid header and an encrypted body; non-push and private endpoints are refused", async () => {
  const v = pair();
  const ua = createECDH("prime256v1");
  ua.generateKeys();
  const t = { endpoint: "https://fcm.googleapis.com/fcm/send/xyz", p256dh: ua.getPublicKey().toString("base64url"), auth: Buffer.from("0123456789abcdef").toString("base64url") };
  let seen: http.IncomingHttpHeaders = {};
  let status = 201;
  const srv = http.createServer((req, res) => { seen = req.headers; req.resume(); req.on("end", () => { res.writeHead(status); res.end(); }); });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const port = (srv.address() as AddressInfo).port;
  const deps: PinnedDeps = { transport: "http", resolve: async () => ["127.0.0.1"], isPublic: () => true, checkUrl: (raw) => { const url = new URL(raw); url.port = String(port); return { ok: true, url, hostname: url.hostname }; } };
  try {
    assert.equal(await sendWebPush(t, { a: 1 }, { TTL: 14400, urgency: "high" }, v, deps), 201);
    assert.match(String(seen.authorization), /^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=/);
    assert.equal(seen.ttl, "14400");
    assert.equal(seen.urgency, "high");
    assert.equal(seen["content-encoding"], "aes128gcm");
    status = 410;
    assert.equal(await sendWebPush(t, { a: 1 }, { TTL: 1, urgency: "normal" }, v, deps), 410);
  } finally {
    srv.closeAllConnections();
    srv.close();
  }
  // Production defaults: an endpoint off the allowlist is never contacted; a push name resolving to a private address is refused.
  assert.equal(await sendWebPush({ ...t, endpoint: "https://evil.example.com/x" }, {}, { TTL: 1, urgency: "normal" }, v), 410);
  assert.equal(await sendWebPush({ ...t, endpoint: "https://127.0.0.1/x" }, {}, { TTL: 1, urgency: "normal" }, v), 410);
  await assert.rejects(sendWebPush(t, {}, { TTL: 1, urgency: "normal" }, v, { resolve: async () => ["10.0.0.1"] }), (e) => e instanceof OutboundError && e.code === "BLOCKED");
});
