"use server";
/*
 * 7.7 SN-6: a person's own browser devices for push (register, list, test, rename, remove). Only the caller's own rows are ever
 * touched. The endpoint must be a known push service over https (checkPushEndpoint); the auth secret is sealed (secret-box) and never
 * returned. Guests may hold a device: the send loop only sends them what they can open (server/push-send.ts).
 */
import "server-only";
import { and, eq, isNull, sql } from "drizzle-orm";
import { headers } from "next/headers";
import { z } from "zod";
import { checkPushEndpoint } from "@/lib/net/public-host";
import { DEVICE_NEEDS_ATTENTION_AFTER, PUSH_TTL_SECONDS } from "@/lib/notify/delivery";
import { crossOrg, db, schema } from "./db";
import { open, seal } from "./secret-box";
import { getCurrentUser } from "./session";
import { sendWebPush, vapidFromEnv } from "./push/webpush";

const MAX_DEVICES = 20;
const TEST_PUSHES_PER_HOUR = 5;
const { pushSubscriptions: subs } = schema;

const b64uLen = (n: number) => z.string().regex(/^[\w-]+$/).refine((s) => Buffer.from(s, "base64url").length === n, "bad key");
const Register = z.object({
  endpoint: z.string().max(2048),
  p256dh: b64uLen(65),
  auth: b64uLen(16),
  label: z.string().trim().max(60).optional(),
});
const Label = z.string().trim().min(1).max(60);
const Id = z.string().uuid();

/** Whether push works on this server, and the public key the browser subscribes with. */
export async function getPushConfig() {
  await getCurrentUser();
  const v = vapidFromEnv();
  return v ? { configured: true as const, publicKey: v.publicKey } : { configured: false as const, publicKey: null };
}

export async function registerPushDevice(input: z.input<typeof Register>) {
  const user = await getCurrentUser();
  const p = Register.parse(input);
  const chk = checkPushEndpoint(p.endpoint);
  if (!chk.ok) throw new Error("That push address isn't from a supported push service.");
  const ua = ((await headers()).get("user-agent") ?? "").slice(0, 300) || null;
  const [live] = await db.select({ n: sql<number>`count(*)::int` }).from(subs).where(and(eq(subs.userId, user.id), isNull(subs.revokedAt)));
  // An endpoint is one browser, whichever organisation it was registered in.
  const [same] = await crossOrg(db, (q) => q.select({ userId: subs.userId }).from(subs).where(eq(subs.endpoint, p.endpoint)));
  if (!same && live.n >= MAX_DEVICES) throw new Error(`You can have up to ${MAX_DEVICES} devices. Remove one first.`);
  const values = { workspaceId: user.workspaceId, userId: user.id, endpoint: p.endpoint, p256dh: p.p256dh, authSealed: seal(p.auth), deviceLabel: p.label || null, userAgent: ua, failureCount: 0, revokedAt: null };
  // The endpoint is the browser's own address: someone else signing in on this browser takes it over.
  const [row] = await crossOrg(db, (q) => q.insert(subs).values(values).onConflictDoUpdate({ target: subs.endpoint, set: { ...values, updatedAt: new Date() } }).returning({ id: subs.id }));
  return { id: row.id };
}

export async function listPushDevices() {
  const user = await getCurrentUser();
  const rows = await db.select().from(subs).where(and(eq(subs.userId, user.id), isNull(subs.revokedAt))).orderBy(subs.createdAt);
  return rows.map((r) => ({
    id: r.id,
    label: r.deviceLabel,
    lastSuccessAt: r.lastSuccessAt,
    needsAttention: r.failureCount >= DEVICE_NEEDS_ATTENTION_AFTER,
  }));
}

export async function renamePushDevice(id: string, label: string) {
  const user = await getCurrentUser();
  const done = await db.update(subs).set({ deviceLabel: Label.parse(label), updatedAt: new Date() }).where(and(eq(subs.id, Id.parse(id)), eq(subs.userId, user.id))).returning({ id: subs.id });
  if (!done.length) throw new Error("Device not found.");
}

export async function removePushDevice(id: string) {
  const user = await getCurrentUser();
  await db.delete(subs).where(and(eq(subs.id, Id.parse(id)), eq(subs.userId, user.id)));
}

const testLog = new Map<string, number[]>(); // device id -> send times; ponytail: per process, resets on restart
/** A fixed test message to one of my devices, 5 an hour per device. */
export async function testPushDevice(id: string) {
  const user = await getCurrentUser();
  const [d] = await db.select().from(subs).where(and(eq(subs.id, Id.parse(id)), eq(subs.userId, user.id), isNull(subs.revokedAt)));
  if (!d) throw new Error("Device not found.");
  const v = vapidFromEnv();
  if (!v) throw new Error("Push isn't set up on this server.");
  const now = Date.now();
  const recent = (testLog.get(d.id) ?? []).filter((t) => now - t < 3_600_000);
  if (recent.length >= TEST_PUSHES_PER_HOUR) throw new Error("Too many test messages. Try again later.");
  testLog.set(d.id, [...recent, now]);
  let status: number;
  try {
    status = await sendWebPush({ endpoint: d.endpoint, p256dh: d.p256dh, auth: open(d.authSealed) }, { n: "test", url: "/inbox", title: "Polarein", body: "Test notification" }, { TTL: PUSH_TTL_SECONDS, urgency: "normal" }, v);
  } catch {
    status = 0;
  }
  if (status === 404 || status === 410) {
    await db.update(subs).set({ revokedAt: new Date() }).where(eq(subs.id, d.id));
    return { ok: false as const, gone: true as const };
  }
  const ok = status >= 200 && status < 300;
  await db.update(subs).set(ok ? { lastSuccessAt: new Date(), failureCount: 0 } : { lastErrorAt: new Date(), failureCount: sql`${subs.failureCount} + 1` }).where(eq(subs.id, d.id));
  return { ok, gone: false as const };
}
