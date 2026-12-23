/*
 * Notification categories (7.7 SN-5, SN-6). Every kind a writer stores maps to one of the eight PRD categories, so the Inbox tabs
 * and the per-category push and email choices work for old rows (null category) and new ones alike. Pure: no database.
 */

export const CATEGORIES = ["mention", "assignment", "review", "comment", "reminder", "meeting", "update", "system"] as const;
export type NotifyCategory = (typeof CATEGORIES)[number];

/** Every `kind` the app writes today (src/server/db/schema.ts) plus the 7.7 kinds. */
export const NOTIFICATION_KINDS = [
  "mention", "comment_mention", "sent_to_you", "show", "reminder", "meeting", "access_request", "access_granted",
  "drive_access_request", "drive_access_granted", "drive_move_failed", "google_reconnect", "teamspace_request", "client_invited",
  "alert", "connector_attention",
  "comment", "assignment", "review", "update", "system", "form", "reminder_view",
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

const BY_KIND: Record<NotificationKind, NotifyCategory> = {
  mention: "mention",
  comment_mention: "mention",
  sent_to_you: "update",
  show: "update",
  reminder: "reminder",
  reminder_view: "reminder",
  meeting: "meeting",
  access_request: "update",
  access_granted: "update",
  teamspace_request: "update",
  client_invited: "update",
  form: "update",
  update: "update",
  comment: "comment",
  assignment: "assignment",
  review: "review",
  drive_access_request: "system",
  drive_access_granted: "system",
  drive_move_failed: "system",
  google_reconnect: "system",
  alert: "reminder",
  connector_attention: "system",
  system: "system",
};

/** The category of a stored kind. An unknown kind is "update", never a throw: old rows must always list. */
export function categoryOf(kind: string): NotifyCategory {
  return (BY_KIND as Record<string, NotifyCategory | undefined>)[kind] ?? "update";
}

export const isCategory = (v: unknown): v is NotifyCategory => typeof v === "string" && (CATEGORIES as readonly string[]).includes(v);

export type ChannelChoice = { push: boolean; email: boolean };
export type CategoryChoices = Record<NotifyCategory, ChannelChoice>;

/** PRD defaults: push on for mention, assignment, review, reminder, comment, system; email on for mention, assignment, review, reminder. The inbox itself is always on. */
export const DEFAULT_CHOICES: CategoryChoices = {
  mention: { push: true, email: true },
  assignment: { push: true, email: true },
  review: { push: true, email: true },
  reminder: { push: true, email: true },
  comment: { push: true, email: false },
  system: { push: true, email: false },
  meeting: { push: false, email: false },
  update: { push: false, email: false },
};

/** The person's stored `categories` json merged over the defaults; anything malformed falls back to the default for that category. */
export function resolveChoices(stored: unknown): CategoryChoices {
  const out = Object.fromEntries(CATEGORIES.map((c) => [c, { ...DEFAULT_CHOICES[c] }])) as CategoryChoices;
  if (!stored || typeof stored !== "object") return out;
  for (const c of CATEGORIES) {
    const v = (stored as Record<string, unknown>)[c];
    if (!v || typeof v !== "object") continue;
    const { push, email } = v as Record<string, unknown>;
    if (typeof push === "boolean") out[c].push = push;
    if (typeof email === "boolean") out[c].email = email;
  }
  return out;
}

/** Inbox tabs: All, Mentions, Assigned, Reviews, Comments, Other ("Other" holds reminders, meetings, updates, system). */
export const INBOX_CATEGORY_TABS = ["all", "mention", "assignment", "review", "comment", "other"] as const;
export type InboxCategoryTab = (typeof INBOX_CATEGORY_TABS)[number];

export function inCategoryTab(category: NotifyCategory, tab: InboxCategoryTab): boolean {
  if (tab === "all") return true;
  if (tab === "other") return !["mention", "assignment", "review", "comment"].includes(category);
  return category === tab;
}

/** Urgency for the push service: high for mention, assignment, review and reminder. */
export const pushUrgency = (c: NotifyCategory): "high" | "normal" => (["mention", "assignment", "review", "reminder"].includes(c) ? "high" : "normal");
