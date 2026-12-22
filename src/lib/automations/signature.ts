/*
 * 7.9 AU-9 the signature of a webhook, both ways: `Polarein-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">`.
 * The receiver refuses a time more than five minutes from its own and compares in constant time. Node only (crypto); no
 * "server-only" import, so the collab process and tests load it.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export const SIGNATURE_HEADER = "polarein-signature";
export const EVENT_ID_HEADER = "polarein-event-id";
export const SIGNATURE_WINDOW_S = 300;

const mac = (secret: string, t: number, body: string | Uint8Array) => createHmac("sha256", secret).update(`${t}.`).update(body).digest("hex");
const seconds = (now: Date) => Math.floor(now.getTime() / 1000);

export function signWebhook(secret: string, body: string | Uint8Array, now = new Date()): string {
  const t = seconds(now);
  return `t=${t},v1=${mac(secret, t, body)}`;
}

/** The signature that matched and its time (both identify this exact call), or null: missing, malformed, stale or wrong. */
export function verifyWebhook(secret: string, body: string | Uint8Array, header: string | null, now = new Date()): { t: number; mac: string } | null {
  if (!secret || !header || header.length > 1000) return null;
  const parts = header.split(",").map((p) => p.trim().split("="));
  const t = Number(parts.find(([k]) => k === "t")?.[1]);
  if (!Number.isSafeInteger(t) || Math.abs(seconds(now) - t) > SIGNATURE_WINDOW_S) return null;
  const want = Buffer.from(mac(secret, t, body));
  for (const [k, v] of parts) {
    if (k !== "v1" || !v) continue;
    const got = Buffer.from(v);
    if (got.length === want.length && timingSafeEqual(got, want)) return { t, mac: v };
  }
  return null;
}
