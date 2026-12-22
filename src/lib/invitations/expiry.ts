/* 7.8 GP-7: how long an invitation stays open, and how often it may be sent. Pure. */
import { nextStatus, type InvitationClock } from "./state";

export const EXPIRY_CHOICES = [7, 14, 30] as const;
export const DEFAULT_EXPIRY_DAYS = 14;
export const MAX_SENDS = 5; // the first one included
export const RESEND_GAP_MS = 60_000;

export const expiryDays = (setting: unknown): number =>
  (EXPIRY_CHOICES as readonly unknown[]).includes(setting) ? (setting as number) : DEFAULT_EXPIRY_DAYS;

export const expiresAt = (setting: unknown, now: Date) => new Date(now.getTime() + expiryDays(setting) * 86_400_000);

export type ResendCheck =
  | { ok: true }
  | { ok: false; reason: "closed" | "too_many" }
  | { ok: false; reason: "too_soon"; retryAt: Date };

/**
 * May this invitation be sent again (which rotates the link and moves the expiry)? Run it with the row locked
 * and write send_count and last_sent_at in the same transaction.
 */
export function resendCheck(inv: InvitationClock & { sendCount: number; lastSentAt: Date | null }, now: Date): ResendCheck {
  if (!nextStatus(inv, "resend", now)) return { ok: false, reason: "closed" };
  if (!(inv.sendCount < MAX_SENDS)) return { ok: false, reason: "too_many" };
  if (inv.lastSentAt && now.getTime() - inv.lastSentAt.getTime() < RESEND_GAP_MS)
    return { ok: false, reason: "too_soon", retryAt: new Date(inv.lastSentAt.getTime() + RESEND_GAP_MS) };
  return { ok: true };
}
