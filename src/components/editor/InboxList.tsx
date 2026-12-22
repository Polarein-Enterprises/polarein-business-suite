"use client";

/*
 * The Inbox (docs/inbox-design.md): filter tabs, day groups and rich rows — who, what, which page, the line they wrote,
 * when — with an unread dot, hover actions (read / unread, archive) and keyboard triage (j / k, e, u, Enter).
 */
import { motion } from "motion/react";
import Link from "next/link";
import { useEffect, useMemo, useOptimistic, useRef, useState, useSyncExternalStore, useTransition } from "react";
import { Button, IconButton } from "@/components/ui/Button";
import { cx } from "@/components/ui/cx";
import { IconArchive, IconCheck, IconClock, IconDocument, IconEye, IconMeetings, IconMessage, IconShare, IconUndo, IconUnread } from "@/components/ui/icons";
import { Kbd } from "@/components/ui/Kbd";
import { dayGroups, INBOX_EXTRA_TABS, INBOX_TABS, inboxHref, inboxSentence, inTab, isGoogleNotice, type InboxDetail, type InboxTab } from "@/lib/inbox";
import { useMotionTokens } from "@/lib/motion";
import { timeAgo } from "@/lib/teamspace";
import { setNotificationsArchived, setNotificationsRead } from "@/server/editor-actions";
import { completeReview } from "@/server/inbox-actions";
import type { NotifyCategory } from "@/lib/notify/categories";
import { acceptSuggestion, dismissSuggestion, respondRsvp } from "@/server/meeting-actions";
import { resolveRequest } from "@/server/access-actions";
import { resolveTeamspaceRequest } from "@/server/teamspace-join-actions";
import type { Level } from "@/lib/access";
import { Avatar } from "@/components/ui/Avatar";

type Item = { id: string; kind: string; createdAt: string; readAt: string | null; archivedAt: string | null; pageId: string; pageTitle: string; pageIcon: string | null; actorId: string | null; actorName: string | null; detail?: InboxDetail; /* 7.7 (listInbox): absent on rows from the old list */ category?: NotifyCategory; groupCount?: number; reviewState?: "open" | "approved" | "changes_requested" | "cancelled" | null; params?: { event?: string; title?: string | null; outcome?: "approved" | "changes_requested" } };
type Change = { ids: string[] | null; read?: boolean; archived?: boolean };

// The server renders (and hydrates) day groups in the team's zone, then the browser's own takes over.
const noop = () => () => {};
const useTimeZone = () => useSyncExternalStore(noop, () => Intl.DateTimeFormat().resolvedOptions().timeZone, () => "Asia/Kolkata");

const EMPTY: Record<InboxTab, [string, string]> = {
  all: ["Nothing in your Inbox", "Mentions, comments, pages sent to you and reminders land here."],
  unread: ["You're all caught up", "No unread notifications."],
  mentions: ["No mentions", "When someone @mentions you on a page or in a comment, it shows up here."],
  sent: ["Nothing sent to you", "Pages, rows and comments people send or show you land here."],
  archived: ["Nothing archived", "Archive a notification (E) to clear it from your Inbox."],
  assignment: ["Nothing assigned to you", "Tasks people assign you land here."],
  review: ["No reviews waiting", "Pages people ask you to review land here."],
  comment: ["No comments", "Comments on pages you follow land here."],
  other: ["Nothing else", "Reminders, meetings, updates and system notices land here."],
};
const TAB_ORDER: InboxTab[] = ["all", "unread", "mentions", "assignment", "review", "comment", "other", "sent", "archived"];
const TABS = TAB_ORDER.map((id) => [...INBOX_TABS, ...INBOX_EXTRA_TABS].find((t) => t.id === id)!);

export function InboxList({ items }: { items: Item[] }) {
  const [, start] = useTransition();
  const [list, apply] = useOptimistic(items, (cur, c: Change) =>
    cur.map((i) => {
      if (c.ids && !c.ids.includes(i.id)) return i;
      const now = new Date().toISOString();
      if (c.archived !== undefined) return { ...i, archivedAt: c.archived ? now : null, readAt: c.archived ? (i.readAt ?? now) : i.readAt };
      return { ...i, readAt: c.read ? (i.readAt ?? now) : null };
    }),
  );
  const change = (c: Change) =>
    start(async () => {
      apply(c);
      if (c.archived !== undefined) await setNotificationsArchived(c.ids ?? [], c.archived);
      else await setNotificationsRead(c.ids, !!c.read);
    });

  const [tab, setTab] = useState<InboxTab>("all");
  const tz = useTimeZone();
  const shown = useMemo(() => list.filter((i) => inTab(i, tab)), [list, tab]);
  const groups = useMemo(() => dayGroups(shown, tz), [shown, tz]);
  const unread = list.filter((i) => !i.readAt && !i.archivedAt).length;

  /* Keyboard triage: the focused row is the active one. */
  const rows = useRef(new Map<string, HTMLAnchorElement>());
  const [active, setActive] = useState<string | null>(null);
  const refocus = useRef<string | null>(null);
  useEffect(() => {
    if (refocus.current) rows.current.get(refocus.current)?.focus();
    refocus.current = null;
  }, [shown]);

  const toggleRead = (i: Item) => change({ ids: [i.id], read: !i.readAt });
  const archive = (i: Item) => {
    // Keep the keyboard place: the next row (or the one before) takes focus when this one leaves the list.
    const n = shown.findIndex((x) => x.id === i.id);
    if (active === i.id) refocus.current = (shown[n + 1] ?? shown[n - 1])?.id ?? null;
    change({ ids: [i.id], archived: !i.archivedAt });
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest("input, textarea, select, [contenteditable=true], [role=dialog], [role=menu]")) return;
      const inList = !!t?.closest("[data-inbox-list]");
      const at = shown.findIndex((i) => i.id === active && inList);
      const move = (d: number) => {
        const next = shown[at < 0 ? (d > 0 ? 0 : shown.length - 1) : Math.min(shown.length - 1, Math.max(0, at + d))];
        if (next) rows.current.get(next.id)?.focus();
      };
      const k = e.key;
      if (k === "j" || (k === "ArrowDown" && inList)) move(1);
      else if (k === "k" || (k === "ArrowUp" && inList)) move(-1);
      else if (k === "e" && at >= 0) archive(shown[at]);
      else if ((k === "u" || k === "U") && at >= 0) toggleRead(shown[at]);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const { move } = useMotionTokens();
  return (
    <div className="flex flex-col">
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 pb-3">
        <h1 className="text-title font-semibold">Inbox</h1>
        <Button variant="ghost" size="sm" icon={<IconCheck size={14} />} disabled={!unread} onClick={() => change({ ids: null, read: true })}>
          Mark all as read
        </Button>
      </header>

      <div role="tablist" aria-label="Show" className="-mx-1 flex items-center gap-0.5 overflow-x-auto overscroll-x-contain border-b border-line [scrollbar-width:none]">
        {TABS.map((t) => {
          const on = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={on}
              onClick={() => setTab(t.id)}
              className={cx(
                "group/tab relative -mb-px flex h-10 shrink-0 items-center text-sm outline-none max-sm:h-11 focus-visible:[&>span]:outline-1 focus-visible:[&>span]:outline-(--accent-mark)",
                on ? "font-medium text-ink" : "text-ink-3 hover:text-ink-2",
              )}
            >
              <span className="flex h-7 items-center gap-1.5 rounded-sm px-2 transition-colors group-hover/tab:bg-hover">
                {t.label}
                {t.id === "unread" && unread ? <span className="num rounded-full bg-accent-soft px-1.5 text-xs leading-5 font-medium text-accent-text">{unread}</span> : null}
              </span>
              {on ? <motion.span layoutId="inbox-tab" transition={move.layout} aria-hidden className="absolute inset-x-0 -bottom-px h-0.5 bg-accent" /> : null}
            </button>
          );
        })}
      </div>

      {!shown.length ? (
        <div className="flex flex-col items-start gap-1 py-12">
          <p className="text-md font-medium text-ink">{EMPTY[!list.length ? "all" : tab][0]}</p>
          <p className="text-sm text-ink-3">{EMPTY[!list.length ? "all" : tab][1]}</p>
          {tab !== "all" && list.some((i) => !i.archivedAt) ? (
            <Button variant="secondary" size="sm" className="mt-3" onClick={() => setTab("all")}>
              Show all notifications
            </Button>
          ) : null}
        </div>
      ) : (
        <div data-inbox-list className="-mx-2 flex flex-col pb-6">
          {groups.map((g) => (
            <section key={g.label} aria-label={g.label}>
              <h2 className="px-4 pt-5 pb-1 text-xs font-medium text-ink-3">{g.label}</h2>
              <ul className="flex flex-col">
                {g.items.map((i, n) => (
                  <Row
                    key={i.id}
                    i={i}
                    n={n}
                    rowRef={(el) => void (el ? rows.current.set(i.id, el) : rows.current.delete(i.id))}
                    onFocus={() => setActive(i.id)}
                    onOpen={() => !i.readAt && change({ ids: [i.id], read: true })}
                    onRead={() => toggleRead(i)}
                    onArchive={() => archive(i)}
                  />
                ))}
              </ul>
            </section>
          ))}
          <p className="flex items-center gap-1.5 px-4 pt-6 text-xs text-ink-3 max-md:hidden pointer-coarse:hidden">
            <Kbd>J</Kbd>
            <Kbd>K</Kbd> to move <span className="px-1">·</span> <Kbd>↵</Kbd> to open <span className="px-1">·</span> <Kbd>E</Kbd> to archive <span className="px-1">·</span> <Kbd>U</Kbd> read or unread
          </p>
        </div>
      )}
    </div>
  );
}

function Row({ i, n, rowRef, onFocus, onOpen, onRead, onArchive }: { i: Item; n: number; rowRef: (el: HTMLAnchorElement | null) => void; onFocus: () => void; onOpen: () => void; onRead: () => void; onArchive: () => void }) {
  const s = inboxSentence(i);
  const unread = !i.readAt;
  // Swipe left to archive on a touch screen: only a clear, mostly horizontal swipe counts, so scrolling and taps are untouched.
  const from = useRef<{ x: number; y: number } | null>(null);
  const ago = <span suppressHydrationWarning>{/* relative to the reader's clock */}{timeAgo(new Date(i.createdAt))}</span>;
  return (
    <li
      style={{ "--i": Math.min(n, 8) } as React.CSSProperties}
      className="enter group relative flex flex-wrap items-start"
      onTouchStart={(e) => void (from.current = { x: e.touches[0].clientX, y: e.touches[0].clientY })}
      onTouchEnd={(e) => {
        const f = from.current;
        from.current = null;
        const t = e.changedTouches[0];
        if (f && !i.archivedAt && f.x - t.clientX > 96 && Math.abs(t.clientY - f.y) < 24) onArchive();
      }}
    >
      <Link
        ref={rowRef}
        href={inboxHref(i)}
        onClick={onOpen}
        onFocus={onFocus}
        className="flex min-w-0 flex-1 items-start gap-3 rounded-md py-3 pr-3 pl-4 outline-none transition-colors hover:bg-hover focus-visible:bg-hover focus-visible:shadow-[inset_0_0_0_1px_var(--accent-mark)] pointer-coarse:pr-0"
      >
        <span aria-hidden className={cx("absolute top-[26px] left-1.5 size-2 rounded-full transition-opacity", unread ? "bg-accent" : "opacity-0")} />
        <Who i={i} />
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className={cx("text-base", unread ? "text-ink" : "text-ink-2")}>
            {s.actor ? <span className={cx(unread ? "font-semibold" : "font-medium", "text-ink")}>{s.actor} </span> : null}
            {s.verb}
            {s.page ? (
              <>
                {" "}
                <span className={cx("text-ink", unread ? "font-semibold" : "font-medium")}>
                  {i.pageIcon ? <span className="mr-1">{i.pageIcon}</span> : null}
                  {i.pageTitle || "Untitled"}
                </span>
              </>
            ) : null}
            <span className="num ml-2 text-xs whitespace-nowrap text-ink-3 sm:hidden">{ago}</span>
          </span>
          {i.detail?.message && i.detail.message !== i.pageTitle ? <span className="line-clamp-2 border-l-2 border-line-strong pl-2.5 text-sm text-ink-2">{i.detail.message}</span> : null}
        </span>
        <span className="num shrink-0 pt-0.5 text-xs whitespace-nowrap text-ink-3 transition-opacity max-sm:hidden pointer-fine:group-focus-within:opacity-0 pointer-fine:group-hover:opacity-0">{ago}</span>
        <span className="sr-only">{unread ? "Unread" : "Read"}</span>
      </Link>
      {/* Hover actions: a small floating toolbar on desktop; always there on touch screens. */}
      <div className="flex shrink-0 items-center gap-0.5 pointer-coarse:self-center pointer-fine:absolute pointer-fine:top-2 pointer-fine:right-2 pointer-fine:rounded-md pointer-fine:border pointer-fine:border-line pointer-fine:bg-surface-raised pointer-fine:p-0.5 pointer-fine:opacity-0 pointer-fine:shadow-xs pointer-fine:transition-opacity pointer-fine:group-focus-within:opacity-100 pointer-fine:group-hover:opacity-100">
        <IconButton size="sm" label={unread ? "Mark as read" : "Mark as unread"} shortcut="U" icon={unread ? <IconCheck size={14} /> : <IconUnread size={14} />} onClick={onRead} />
        <IconButton size="sm" label={i.archivedAt ? "Move to Inbox" : "Archive"} shortcut="E" icon={i.archivedAt ? <IconUndo size={14} /> : <IconArchive size={14} />} onClick={onArchive} />
      </div>
      {i.kind === "review" && i.reviewState && !i.archivedAt ? <ReviewReply id={i.id} state={i.reviewState} onAnswered={onOpen} /> : null}
      {i.kind === "meeting" && i.detail?.invite && !i.archivedAt ? <InviteReply meetingId={i.pageId} /> : null}
      {i.kind === "meeting" && i.detail?.suggestion && !i.archivedAt ? <SuggestionReply itemId={i.detail.suggestion} /> : null}
      {i.kind === "access_request" && i.detail?.requestId && !i.archivedAt ? <AccessReply requestId={i.detail.requestId} /> : null}
      {i.kind === "teamspace_request" && i.detail?.requestId && !i.archivedAt ? <TeamspaceReply requestId={i.detail.requestId} /> : null}
    </li>
  );
}

/** 7.7 SN-14: a review request is answered right in the Inbox: Approve or Ask for changes (completeReview). */
function ReviewReply({ id, state, onAnswered }: { id: string; state: "open" | "approved" | "changes_requested" | "cancelled"; onAnswered: () => void }) {
  const [done, setDone] = useState<string | null>(state === "approved" ? "Approved" : state === "changes_requested" ? "Asked for changes" : state === "cancelled" ? "Cancelled" : null);
  const [error, setError] = useState<string | null>(null);
  const go = async (outcome: "approved" | "changes_requested") => {
    setError(null);
    try {
      await completeReview(id, outcome);
      setDone(outcome === "approved" ? "Approved" : "Asked for changes");
      onAnswered();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not send your answer.");
    }
  };
  return (
    <div role="group" aria-label="Answer the review request" className="flex basis-full flex-wrap items-center gap-2 pr-3 pb-2.5 pl-[60px]">
      {done ? (
        <span role="status" className="text-sm text-ink-3">{done}</span>
      ) : (
        <>
          <Button size="sm" variant="secondary" className="pointer-coarse:h-11" onClick={() => void go("approved")}>Approve</Button>
          <Button size="sm" variant="ghost" className="pointer-coarse:h-11" onClick={() => void go("changes_requested")}>Ask for changes</Button>
        </>
      )}
      {error ? <span role="alert" className="text-sm text-danger-ink">{error}</span> : null}
    </div>
  );
}

/** A suggested task from a meeting (7.3 phase D): the person who can edit that team's table adds it or turns it down. */
function SuggestionReply({ itemId }: { itemId: string }) {
  const [state, setState] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const go = async (accept: boolean) => {
    setError(null);
    const r = accept ? await acceptSuggestion(itemId) : await dismissSuggestion(itemId);
    if (r.ok) setState(accept ? "Task added." : "Not added.");
    else setError(r.error);
  };
  return (
    <div role="group" aria-label="Suggested task" className="flex basis-full flex-wrap items-center gap-2 pr-3 pb-2.5 pl-[60px]">
      {state ? (
        <span role="status" className="text-sm text-ink-3">{state}</span>
      ) : (
        <>
          <Button size="sm" variant="secondary" onClick={() => void go(true)}>Accept</Button>
          <Button size="sm" variant="ghost" onClick={() => void go(false)}>Dismiss</Button>
        </>
      )}
      {error ? <span role="alert" className="text-sm text-danger-ink">{error}</span> : null}
    </div>
  );
}

/** 7.1 Request access: approve as Viewer, Commenter or Editor, or deny (src/server/access-actions.ts resolveRequest). */
function AccessReply({ requestId }: { requestId: string }) {
  const [state, setState] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const go = async (level: Level | null, label: string) => {
    setError(null);
    const r = await resolveRequest(requestId, level);
    if (r.ok) setState(label);
    else setError(r.error);
  };
  return (
    <div role="group" aria-label="Answer the access request" className="flex basis-full flex-wrap items-center gap-2 pr-3 pb-2.5 pl-[60px]">
      {state ? (
        <span role="status" className="text-sm text-ink-3">{state}</span>
      ) : (
        <>
          <Button size="sm" variant="secondary" onClick={() => void go("view", "Gave Viewer access.")}>Viewer</Button>
          <Button size="sm" variant="secondary" onClick={() => void go("comment", "Gave Commenter access.")}>Commenter</Button>
          <Button size="sm" variant="secondary" onClick={() => void go("edit", "Gave Editor access.")}>Editor</Button>
          <Button size="sm" variant="ghost" onClick={() => void go(null, "Denied.")}>Deny</Button>
        </>
      )}
      {error ? <span role="alert" className="text-sm text-danger-ink">{error}</span> : null}
    </div>
  );
}

/** 7.6 AC-2: a teamspace owner lets the person in (Grant) or turns the request down (Dismiss). */
function TeamspaceReply({ requestId }: { requestId: string }) {
  const [state, setState] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const go = async (grant: boolean) => {
    setError(null);
    const r = await resolveTeamspaceRequest(requestId, grant);
    if (r.ok) setState(grant ? "Granted." : "Dismissed.");
    else setError(r.error);
  };
  return (
    <div role="group" aria-label="Answer the teamspace request" className="flex basis-full flex-wrap items-center gap-2 pr-3 pb-2.5 pl-[60px]">
      {state ? (
        <span role="status" className="text-sm text-ink-3">{state}</span>
      ) : (
        <>
          <Button size="sm" variant="secondary" className="pointer-coarse:h-11" onClick={() => void go(true)}>Grant</Button>
          <Button size="sm" variant="ghost" className="pointer-coarse:h-11" onClick={() => void go(false)}>Dismiss</Button>
        </>
      )}
      {error ? <span role="alert" className="text-sm text-danger-ink">{error}</span> : null}
    </div>
  );
}

/** An invitation's reply (RSVP): Yes, Maybe or No, next to the row (a meeting page has the same buttons). */
function InviteReply({ meetingId }: { meetingId: string }) {
  const [state, setState] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reply = async (v: "accepted" | "tentative" | "declined", label: string) => {
    setError(null);
    const r = await respondRsvp(meetingId, v);
    if (r.ok) setState(label);
    else setError(r.error);
  };
  return (
    <div role="group" aria-label="Reply to the invitation" className="flex basis-full flex-wrap items-center gap-2 pr-3 pb-2.5 pl-[60px]">
      {state ? (
        <span role="status" className="text-sm text-ink-3">You replied {state}.</span>
      ) : (
        <>
          <Button size="sm" variant="secondary" onClick={() => void reply("accepted", "Yes")}>Yes</Button>
          <Button size="sm" variant="secondary" onClick={() => void reply("tentative", "Maybe")}>Maybe</Button>
          <Button size="sm" variant="ghost" onClick={() => void reply("declined", "No")}>No</Button>
        </>
      )}
      {error ? <span role="alert" className="text-sm text-danger-ink">{error}</span> : null}
    </div>
  );
}

/* Who: the actor's initials on a tint picked from their id; a small badge says what kind of notification it is. */
const BADGE: Record<string, React.ReactNode> = {
  mention: <span className="text-xs leading-none font-semibold">@</span>,
  comment_mention: <IconMessage size={10} />,
  sent_to_you: <IconShare size={10} />,
  show: <IconEye size={10} />,
  meeting: <IconMeetings size={10} />,
};

function Who({ i }: { i: Item }) {
  if (!i.actorName) {
    return (
      <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-full bg-hover text-ink-2">
        {i.kind === "meeting" ? <IconMeetings size={16} /> : i.kind === "reminder" || isGoogleNotice(i.kind) ? <IconClock size={16} /> : <IconDocument size={16} />}
      </span>
    );
  }
  return (
    <Avatar name={i.actorName} seed={i.actorId ?? i.actorName} size="lg">
      {BADGE[i.kind] ? <span className="absolute -right-1 -bottom-1 grid size-4 place-items-center rounded-full bg-canvas text-ink-2 ring-2 ring-canvas">{BADGE[i.kind]}</span> : null}
    </Avatar>
  );
}
