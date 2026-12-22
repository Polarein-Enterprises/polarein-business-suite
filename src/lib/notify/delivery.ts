/*
 * Push and email timing (7.7 SN-7, SN-9). A state machine over the item's `push_state` / `email_state`, with the clock passed in.
 * The server stores what these functions return; nothing here reads the database or the real time.
 */
import { pushUrgency, type NotifyCategory } from "./categories";

export type DeliveryState = "none" | "pending" | "sent" | "skipped" | "failed";

/** A mention, comment or reminder pushes at once; an item that can fold waits 30 s; a person with the app open and visible waits 20 s (shown as a toast first). */
export const PUSH_FOLD_HOLD_MS = 30_000;
export const PUSH_VISIBLE_HOLD_MS = 20_000;
export const PUSH_TTL_SECONDS = 4 * 60 * 60;
/** Retry after 30 seconds, 2 minutes and 10 minutes, then failed. */
export const PUSH_RETRY_MS = [30_000, 120_000, 600_000] as const;
export const DEVICE_NEEDS_ATTENTION_AFTER = 5;
/** The loop that sends due pushes runs every 5 seconds. */
export const PUSH_LOOP_MS = 5_000;

export type PushPlanInput = {
  now: Date;
  /** The person ticked Push for this category. */
  categoryPush: boolean;
  /** At least one active device. */
  hasDevice: boolean;
  /** The item can fold (groupKey with a folding prefix). */
  canFold: boolean;
  /** The person has the app open and visible (stream heartbeat). */
  appVisible: boolean;
};
export type PushPlan = { state: "pending"; pushAfter: Date } | { state: "none"; pushAfter: null };

/**
 * When is the push due. The holds do not add: every push leaves inside 40 seconds (the PRD's timing budget), so the longer
 * of the two holds applies.
 */
export function planPush(i: PushPlanInput): PushPlan {
  if (!i.categoryPush || !i.hasDevice) return { state: "none", pushAfter: null };
  const hold = Math.max(i.canFold ? PUSH_FOLD_HOLD_MS : 0, i.appVisible ? PUSH_VISIBLE_HOLD_MS : 0);
  return { state: "pending", pushAfter: new Date(i.now.getTime() + hold) };
}

export type ItemState = { readAt: Date | null; archivedAt: Date | null; canOpen: boolean };

/** What the 5-second loop does with an item whose push is pending. */
export function pushAction(i: ItemState & { state: DeliveryState; pushAfter: Date | null; now: Date }): "send" | "wait" | "skip" | "none" {
  if (i.state !== "pending") return "none";
  if (i.readAt || i.archivedAt || !i.canOpen) return "skip";
  return i.pushAfter && i.pushAfter.getTime() > i.now.getTime() ? "wait" : "send";
}

/** Reading or archiving an item cancels what is still pending, so a read alert is never pushed or emailed. */
export const onRead = (state: DeliveryState): DeliveryState => (state === "pending" ? "skipped" : state);

/** The push service's answer: 201 sent; 404 and 410 mean the device is gone; 429 and 5xx retry; anything else fails. */
export type PushOutcome = { kind: "sent" } | { kind: "revoke_device" } | { kind: "retry"; after: Date } | { kind: "failed" };
export function pushOutcome(status: number, attempt: number, now: Date): PushOutcome {
  if (status === 201 || status === 200 || status === 202) return { kind: "sent" };
  if (status === 404 || status === 410) return { kind: "revoke_device" };
  if (status === 429 || status >= 500) {
    const wait = PUSH_RETRY_MS[attempt];
    return wait === undefined ? { kind: "failed" } : { kind: "retry", after: new Date(now.getTime() + wait) };
  }
  return { kind: "failed" };
}

export const pushOptions = (category: NotifyCategory) => ({ TTL: PUSH_TTL_SECONDS, urgency: pushUrgency(category) });

/* ---- email for unread alerts ---- */

/** "Email me if unread after": 15 minutes to 2 hours, or Never (null). */
export const EMAIL_DELAY_CHOICES = [15, 30, 60, 120] as const;
export const DEFAULT_EMAIL_DELAY_MINUTES = 30;
export const EMAIL_LOOP_MS = 2 * 60_000;
export const EMAILS_PER_HOUR = 6;

export const validEmailDelay = (v: unknown): v is number | null => v === null || (typeof v === "number" && (EMAIL_DELAY_CHOICES as readonly number[]).includes(v));

export type EmailPlanInput = {
  now: Date;
  categoryEmail: boolean;
  /** Minutes, or null for Never. */
  delayMinutes: number | null;
  /** The organisation's master switch, already false while mail is not set up. */
  emailEnabled: boolean;
  hasAddress: boolean;
};
export type EmailPlan = { state: "pending"; dueAt: Date } | { state: "none"; dueAt: null };

/** Folded items keep their original due time: the server calls this only when it creates the item. */
export function planEmail(i: EmailPlanInput): EmailPlan {
  if (!i.categoryEmail || !i.emailEnabled || !i.hasAddress || i.delayMinutes === null || !validEmailDelay(i.delayMinutes)) return { state: "none", dueAt: null };
  return { state: "pending", dueAt: new Date(i.now.getTime() + i.delayMinutes * 60_000) };
}

export type EmailItem = ItemState & { id: string; state: DeliveryState; dueAt: Date | null };
export type EmailRun = {
  /** Item ids to put in the one email, oldest first. */
  send: string[];
  /** Read, archived or unreachable: mark skipped. */
  skip: string[];
  /** The email goes out (false when the hourly cap is used up; the items stay pending for the next run). */
  mail: boolean;
};

/**
 * One person's run of the 2-minute loop. `sentInLastHour` counts emails already sent to them in the last 60 minutes. Items
 * not yet due are left alone; at most 6 emails an hour, extras wait for the next run.
 */
export function planEmailRun(items: EmailItem[], now: Date, sentInLastHour: number): EmailRun {
  const skip: string[] = [];
  const due: EmailItem[] = [];
  for (const it of items) {
    if (it.state !== "pending" || !it.dueAt || it.dueAt.getTime() > now.getTime()) continue;
    if (it.readAt || it.archivedAt || !it.canOpen) skip.push(it.id);
    else due.push(it);
  }
  due.sort((a, b) => a.dueAt!.getTime() - b.dueAt!.getTime());
  const mail = due.length > 0 && sentInLastHour < EMAILS_PER_HOUR;
  return { send: mail ? due.map((d) => d.id) : [], skip, mail };
}

/** "3 things need your attention", "1 thing needs your attention". */
export const emailSubject = (n: number, t?: (key: "subject", values: { count: number }) => string) =>
  t ? t("subject", { count: n }) : n === 1 ? "1 thing needs your attention" : `${n} things need your attention`;

/** Lines of the email: the sentences only (names and titles), at most `max`, then "and N more". Never text from pages. */
export function emailLines(sentences: string[], max = 20): { lines: string[]; more: number } {
  return { lines: sentences.slice(0, max), more: Math.max(0, sentences.length - max) };
}
