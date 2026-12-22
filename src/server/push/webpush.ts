/*
 * Web Push on Node's crypto, no package (7.7 SN-6; `web-push` is MPL-2.0, which the licence rule refuses).
 * RFC 8291 (aes128gcm message encryption, one record) and RFC 8292 (VAPID, ES256 JWT). Every send goes through pinnedRequest.
 * No "server-only" import: the collab process loads this too.
 */
import { createECDH, createCipheriv, createPrivateKey, createPublicKey, hkdfSync, randomBytes, sign, verify } from "node:crypto";
import { pinnedRequest, type PinnedDeps } from "../net/pinned-request";
import { checkPushEndpoint } from "../../lib/net/public-host";

const b64u = (b: Buffer | Uint8Array) => Buffer.from(b).toString("base64url");
const unb64u = (s: string) => Buffer.from(s, "base64url");
const hkdf = (ikm: Buffer, salt: Buffer, info: Buffer, len: number) => Buffer.from(hkdfSync("sha256", ikm, salt, info, len));

/** RFC 8291 section 3: the request body for one message. `uaPublic` is the browser's p256dh, `auth` its 16-byte secret (both base64url). */
export function encryptPayload(plain: Buffer, uaPublic: string, auth: string, fixed: { salt?: Buffer; asPrivate?: Buffer } = {}): Buffer {
  const ua = unb64u(uaPublic);
  const authSecret = unb64u(auth);
  if (ua.length !== 65 || ua[0] !== 4) throw new Error("p256dh must be an uncompressed P-256 point");
  if (authSecret.length !== 16) throw new Error("auth must be 16 bytes");
  const ecdh = createECDH("prime256v1");
  if (fixed.asPrivate) ecdh.setPrivateKey(fixed.asPrivate);
  else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const secret = ecdh.computeSecret(ua);
  const salt = fixed.salt ?? randomBytes(16);
  const ikm = hkdf(secret, authSecret, Buffer.concat([Buffer.from("WebPush: info\0"), ua, asPublic]), 32);
  const cek = hkdf(ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16);
  const nonce = hkdf(ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12);
  if (plain.length > 3993) throw new Error("payload too large for one record"); // 4096 - 86 header - 16 tag - 1 delimiter
  const c = createCipheriv("aes-128-gcm", cek, nonce);
  const body = Buffer.concat([c.update(Buffer.concat([plain, Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, body]);
}

export type Vapid = { publicKey: string; privateKey: string; subject: string };

/** The VAPID pair from the environment, or null (push off). */
export function vapidFromEnv(env = process.env): Vapid | null {
  const publicKey = env.VAPID_PUBLIC_KEY?.trim();
  const privateKey = env.VAPID_PRIVATE_KEY?.trim();
  const subject = env.VAPID_SUBJECT?.trim();
  if (!publicKey || !privateKey || !subject || unb64u(publicKey).length !== 65 || unb64u(privateKey).length !== 32) return null;
  return { publicKey, privateKey, subject };
}

const jwkOf = (publicKey: string) => {
  const pub = unb64u(publicKey);
  return { kty: "EC", crv: "P-256", x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33)) };
};

/** RFC 8292: an ES256 JWT for the endpoint's origin, valid at most 12 hours (default 12 h less a minute of clock slack). */
export function vapidJwt(endpoint: string, v: Vapid, now = Date.now(), ttlSeconds = 12 * 3600 - 60): string {
  const exp = Math.floor(now / 1000) + Math.min(ttlSeconds, 12 * 3600);
  const head = b64u(Buffer.from(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64u(Buffer.from(JSON.stringify({ aud: new URL(endpoint).origin, exp, sub: v.subject })));
  const key = createPrivateKey({ key: { ...jwkOf(v.publicKey), d: v.privateKey }, format: "jwk" });
  return `${head}.${claims}.${b64u(sign("sha256", Buffer.from(`${head}.${claims}`), { key, dsaEncoding: "ieee-p1363" }))}`;
}

/** Checks a VAPID JWT against a public key. Used by tests only. */
export function verifyVapidJwt(jwt: string, publicKey: string): { aud: string; exp: number; sub: string } | null {
  const [h, c, s] = jwt.split(".");
  if (!h || !c || !s) return null;
  const key = createPublicKey({ key: jwkOf(publicKey), format: "jwk" });
  return verify("sha256", Buffer.from(`${h}.${c}`), { key, dsaEncoding: "ieee-p1363" }, unb64u(s)) ? JSON.parse(Buffer.from(c, "base64url").toString()) : null;
}

export type PushTarget = { endpoint: string; p256dh: string; auth: string };

/** Sends one message and returns the push service's status. Throws OutboundError for timeout and network problems. */
export async function sendWebPush(
  t: PushTarget,
  message: object,
  opts: { TTL: number; urgency: "high" | "normal"; topic?: string },
  vapid: Vapid,
  deps: PinnedDeps = {},
): Promise<number> {
  if (!checkPushEndpoint(t.endpoint).ok) return 410; // checked again before every send; a stored row that is off the allowlist is treated as gone, never contacted
  const body = encryptPayload(Buffer.from(JSON.stringify(message)), t.p256dh, t.auth);
  const res = await pinnedRequest(
    t.endpoint,
    {
      method: "POST",
      body,
      timeoutMs: 10_000,
      maxBytes: 64 * 1024,
      headers: {
        Authorization: `vapid t=${vapidJwt(t.endpoint, vapid)}, k=${vapid.publicKey}`,
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        "Content-Length": String(body.length),
        TTL: String(opts.TTL),
        Urgency: opts.urgency,
        ...(opts.topic ? { Topic: opts.topic } : {}),
      },
    },
    deps,
  );
  return res.status;
}
