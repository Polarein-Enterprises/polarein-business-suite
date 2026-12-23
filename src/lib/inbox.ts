/*
 * Inbox rows (docs/inbox-design.md), shared by the Inbox page (InboxList) and the Home widget: where a notification
 * opens, what it says, which filter tab it belongs to and which day group it sits in.
 */

import { WORKFLOW_LINK } from "@/lib/automations/links";
import { categoryOf, inCategoryTab, type NotifyCategory } from "@/lib/notify/categories";
import { sentence, type NotifyEvent, type Words } from "@/lib/notify/sentences";

export type InboxDetail = { subject?: string; message?: string; blockId?: string; label?: string; invite?: boolean; suggestion?: string; requestId?: string; href?: string } | null;
export type InboxNote = { kind: string; pageId: string; pageTitle: string; actorName: string | null; detail?: InboxDetail; /** 7.7: the event and title a phase 5 writer stored, and how many alerts a folded row stands for. Old rows have neither. */ params?: { event?: string; title?: string | null; outcome?: "approved" | "changes_requested" | "full" }; groupCount?: number };

/** 7.5 Drive and Google notices, and the 7.6 teamspace-request and client-invited notices. Their detail carries the whole sentence (subject), so the row shows it as it is, like a meeting alert. */
export const SUBJECT_NOTICE_KINDS = ["drive_access_request", "drive_access_granted", "drive_move_failed", "google_reconnect", "teamspace_request", "client_invited", "connector_attention"] as const;
export const isGoogleNotice = (kind: string) => (SUBJECT_NOTICE_KINDS as readonly string[]).includes(kind);

/** The page at the mentioned or sent block (/p/<id>#<block>), or the meeting. */
/** The in-app link a notice carries in detail.href, when its kind may carry one (never another site). */
const noticeHref = (n: InboxNote) => {
  const h = n.detail?.href;
  if (!h) return null;
  if (h.startsWith("/f/")) return h;
  if (WORKFLOW_LINK.test(h)) return h; // 7.9: an approval, or a workflow that stopped
  if (isGoogleNotice(n.kind) && h.startsWith("/settings/")) return h;
  if (n.kind === "teamspace_request" && h.startsWith("/t/")) return h;
  if (n.kind === "client_invited" && /^\/(?!\/)[\w\-./?=&#]*$/.test(h)) return h;
  return null;
};
export const inboxHref = (n: InboxNote) => noticeHref(n) ?? (!n.pageId ? "/inbox" : n.kind === "meeting" ? `/meetings/${n.pageId}` : `/p/${n.pageId}${n.detail?.blockId ? `#${n.detail.blockId}` : ""}`);

const VERB: Record<string, string> = { mention: "mentioned you in", comment_mention: "commented and mentioned you in", sent_to_you: "sent you", show: "wants to show you", reminder: "Reminder on", access_request: "is asking for access to", access_granted: "gave you access to" };

/**
 * The row's sentence in three parts: who (bold), what they did, and whether the page follows (not when the sentence is whole, as
 * meeting alerts carry their own: "added you to the meeting Morning scrum").
 */
export function inboxSentence(n: InboxNote, t?: Words): { actor: string | null; verb: string; page: boolean } {
  // 7.8: `t` is the reader's words (messages/en/events.json). Without it the line is today's English.
  // 7.7 rows carry their event: one fixed sentence (names and titles only), the actor kept bold. Old rows have no event and fall through.
  if (n.params?.event) {
    const text = sentence(n.params.event as NotifyEvent, { actor: n.actorName, title: n.params.title ?? n.pageTitle, count: n.groupCount, outcome: n.params.outcome }, undefined, t);
    if (typeof text === "string") return n.actorName && text.startsWith(n.actorName) ? { actor: n.actorName, verb: text.slice(n.actorName.length).trimStart(), page: false } : { actor: null, verb: text, page: false };
  }
  if (n.kind === "meeting") return { actor: n.actorName, verb: n.detail?.subject ?? n.pageTitle ?? (t ? t("meeting") : "Meeting"), page: false };
  if (isGoogleNotice(n.kind)) return { actor: null, verb: n.detail?.subject ?? n.pageTitle ?? (t ? t("google") : "Google"), page: false };
  if (n.kind === "reminder") return { actor: null, verb: t ? t("verb.reminder") : VERB.reminder, page: true };
  // No sender: a public form's submission ("Form submission on ‘PBS Bugs’: <the new row>").
  if (n.kind === "sent_to_you" && !n.actorName && n.detail?.label) return { actor: null, verb: `${n.detail.label}:`, page: true };
  // "sent you the row <page>" — the label names what was sent when it is more than the page itself.
  const what = n.kind === "sent_to_you" && n.detail?.label && !n.detail.label.startsWith("‘") ? ` ${n.detail.label.replace(/ ‘.*$/, "")}` : "";
  const kind = Object.hasOwn(VERB, n.kind) ? n.kind : "mention";
  const verb = !t ? `${VERB[kind]}${what}` : what ? t("verb.sentWhat", { what: what.slice(1) }) : t(`verb.${kind}`);
  return { actor: n.actorName ?? (t ? t("someone") : "Someone"), verb, page: true };
}

export const INBOX_TABS = [
  { id: "all", label: "All" },
  { id: "unread", label: "Unread" },
  { id: "mentions", label: "Mentions" },
  { id: "sent", label: "Sent to you" },
  { id: "archived", label: "Archived" },
] as const;
/** 7.7 SN-5: category tabs beside the built ones (Mentions stays the built, kind-based tab). */
export const INBOX_EXTRA_TABS = [
  { id: "assignment", label: "Assigned" },
  { id: "review", label: "Reviews" },
  { id: "comment", label: "Comments" },
  { id: "other", label: "Other" },
] as const;
export type InboxTab = (typeof INBOX_TABS)[number]["id"] | (typeof INBOX_EXTRA_TABS)[number]["id"];

export function inTab(n: { kind: string; readAt: string | null; archivedAt: string | null; category?: NotifyCategory | null }, tab: InboxTab): boolean {
  if (tab === "archived") return !!n.archivedAt;
  if (n.archivedAt) return false;
  if (tab === "assignment" || tab === "review" || tab === "comment" || tab === "other") return inCategoryTab(n.category ?? categoryOf(n.kind), tab);
  if (tab === "unread") return !n.readAt;
  if (tab === "mentions") return n.kind === "mention" || n.kind === "comment_mention";
  if (tab === "sent") return n.kind === "sent_to_you" || n.kind === "show" || n.kind === "access_granted";
  return true;
}

/** Today, Yesterday, Last 7 days, Older — calendar days in `timeZone`, in list order (the list is newest first). */
export function dayGroups<T extends { createdAt: string }>(items: T[], timeZone: string, now = new Date()): { label: string; items: T[] }[] {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  const index = (d: Date) => Date.parse(day.format(d)) / 86_400_000; // whole days since 1970 in that zone
  const today = index(now);
  const label = (iso: string) => {
    const ago = today - index(new Date(iso));
    return ago <= 0 ? "Today" : ago === 1 ? "Yesterday" : ago < 7 ? "Last 7 days" : "Older";
  };
  const out: { label: string; items: T[] }[] = [];
  for (const i of items) {
    const l = label(i.createdAt);
    if (out.at(-1)?.label === l) out.at(-1)!.items.push(i);
    else out.push({ label: l, items: [i] });
  }
  return out;
}
