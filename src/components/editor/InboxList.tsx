"use client";

/*
 * The Inbox (docs/inbox-design.md): filter tabs, day groups and rich rows — who, what, which page, the line they wrote,
 * when — with an unread dot, hover actions (read / unread, archive) and keyboard triage (j / k, e, u, Enter).
 */
import { muteAlertRule } from "@/server/alert-actions";
import { motion } from "motion/react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useEffect, useMemo, useOptimistic, useRef, useState, useSyncExternalStore, useTransition } from "react";
import { Button, IconButton } from "@/components/ui/Button";
import { cx } from "@/components/ui/cx";
import { IconArchive, IconBell, IconCheck, IconChevronDown, IconChevronRight, IconClock, IconDocument, IconEye, IconMeetings, IconMessage, IconShare, IconUndo, IconUnread } from "@/components/ui/icons";
import { Kbd } from "@/components/ui/Kbd";
import { dayGroups, INBOX_EXTRA_TABS, INBOX_TABS, inboxHref, inboxSentence, inTab, isGoogleNotice, type InboxTab } from "@/lib/inbox";
import { useMotionTokens } from "@/lib/motion";
import { setNotificationsArchived, setNotificationsRead } from "@/server/editor-actions";
import { completeReview, expandInboxItem, listInbox, markNotificationsRead, type InboxItem, type InboxPage } from "@/server/inbox-actions";
import { acceptSuggestion, dismissSuggestion, respondRsvp } from "@/server/meeting-actions";
import { resolveRequest } from "@/server/access-actions";
import { resolveTeamspaceRequest } from "@/server/teamspace-join-actions";
import type { Level } from "@/lib/access";
import { Avatar } from "@/components/ui/Avatar";
import { useUserLocale } from "@/i18n/user-locale";
import { formatRelative } from "@/lib/format";
import { errorText } from "@/lib/refusal";

type Change = { ids: string[] | null; read?: boolean; archived?: boolean };

type Item = InboxItem;

// The server renders (and hydrates) day groups in the team's zone, then the browser's own takes over.
const noop = () => () => {};
const useTimeZone = () => useSyncExternalStore(noop, () => Intl.DateTimeFormat().resolvedOptions().timeZone, () => "Asia/Kolkata");

// The built tabs keep their places; the 7.7 category tabs come after them.
const TABS = [...INBOX_TABS, ...INBOX_EXTRA_TABS];
// dayGroups names its groups in English; these are their message keys.
const DAY_KEY: Record<string, string> = { Today: "today", Yesterday: "yesterday", "Last 7 days": "week", Older: "older" };

export function InboxList({ initial, userId }: { initial: InboxPage; userId: string }) {
  const t = useTranslations("editor.inbox");
  const [, start] = useTransition();
  const [data, setData] = useState(initial);
  const [tab, setTab] = useState<InboxTab>("all");
  // What is on screen, for reading the list again (after an action, or when the server sends a fresh page).
  const want = useRef({ tab: "all" as InboxTab, limit: 30 });
  const load = async () => {
    const asked = want.current;
    const next = await listInbox(asked);
    if (want.current === asked) setData(next);
  };
  const seen = useRef(initial);
  useEffect(() => {
    if (seen.current === initial) return;
    seen.current = initial;
    void load();
  });
  const show = (id: InboxTab) => {
    want.current = { tab: id, limit: 30 };
    setTab(id);
    void load();
  };
  // SN-5: the open tab is kept in this browser, per person.
  const store = `pbs:inbox:${userId}`;
  const keep = (id: InboxTab) => {
    try {
      localStorage.setItem(store, JSON.stringify({ tab: id }));
    } catch {}
    show(id);
  };
  useEffect(() => {
    try {
      const v = JSON.parse(localStorage.getItem(store) ?? "null") as { tab?: InboxTab } | null;
      const id = TABS.some((x) => x.id === v?.tab) ? v!.tab! : "all";
      if (id !== "all") show(id);
    } catch {}
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store]);
  const more = async () => {
    const asked = want.current;
    const next = await listInbox({ tab: asked.tab, cursor: data.nextCursor });
    if (want.current !== asked) return;
    asked.limit = Math.min(500, data.items.length + next.items.length);
    setData((d) => ({ ...next, items: [...d.items, ...next.items.filter((i) => !d.items.some((x) => x.id === i.id))] }));
  };

  const loaded = useMemo(() => (data.tab === tab ? data.items.map((i) => ({ ...i, createdAt: i.at })) : []), [data, tab]);
  const [list, apply] = useOptimistic(loaded, (cur, c: Change) =>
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
      else if (c.ids) await setNotificationsRead(c.ids, !!c.read);
      else await markNotificationsRead(null, { all: true, category: tab });
      await load();
    });

  const tz = useTimeZone();
  const shown = useMemo(() => list.filter((i) => inTab(i, tab)), [list, tab]);
  const groups = useMemo(() => dayGroups(shown, tz), [shown, tz]);
  const count: Partial<Record<InboxTab, number>> = { unread: data.unread, review: data.reviews };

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
      const el = e.target as HTMLElement | null;
      if (el?.closest("input, textarea, select, [contenteditable=true], [role=dialog], [role=menu]")) return;
      const inList = !!el?.closest("[data-inbox-list]");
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
        <h1 className="text-title font-semibold">{t("title")}</h1>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button variant="ghost" size="sm" icon={<IconCheck size={14} />} disabled={data.tab !== tab || !data.tabUnread} onClick={() => change({ ids: null, read: true })}>
          {t("markAll")}
        </Button>
        </div>
      </header>

      <div role="tablist" aria-label={t("show")} className="-mx-1 flex items-center gap-0.5 overflow-x-auto overscroll-x-contain border-b border-line [scrollbar-width:none]">
        {TABS.map(({ id }) => {
          const on = tab === id;
          return (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={on}
              onClick={() => keep(id)}
              className={cx(
                "group/tab relative -mb-px flex h-10 shrink-0 items-center text-sm outline-none max-sm:h-11 pointer-coarse:min-w-11 pointer-coarse:justify-center focus-visible:[&>span]:outline-1 focus-visible:[&>span]:outline-(--accent-mark)",
                on ? "font-medium text-ink" : "text-ink-3 hover:text-ink-2",
              )}
            >
              <span className="flex h-7 items-center gap-1.5 rounded-sm px-2 transition-colors group-hover/tab:bg-hover">
                {t(`tabs.${id}`)}
                {count[id] ? <span className="num rounded-full bg-accent-soft px-1.5 text-xs leading-5 font-medium text-accent-text">{count[id]! > 99 ? "99+" : count[id]}</span> : null}
              </span>
              {on ? <motion.span layoutId="inbox-tab" transition={move.layout} aria-hidden className="absolute inset-x-0 -bottom-px h-0.5 bg-accent" /> : null}
            </button>
          );
        })}
      </div>

      {data.tab !== tab ? null : !shown.length && !data.nextCursor ? (
        <div className="flex flex-col items-start gap-1 py-12">
          <p className="text-md font-medium text-ink">{t(`empty.${!data.total && tab !== "archived" ? "all" : tab}.title`)}</p>
          <p className="text-sm text-ink-3">{t(`empty.${!data.total && tab !== "archived" ? "all" : tab}.body`)}</p>
          {tab !== "all" && data.total ? (
            <Button variant="secondary" size="sm" className="mt-3" onClick={() => keep("all")}>
              {t("showAll")}
            </Button>
          ) : null}
        </div>
      ) : (
        <div data-inbox-list className="-mx-2 flex flex-col pb-6">
          {groups.map((g) => (
            <section key={g.label} aria-label={t(`days.${DAY_KEY[g.label]}`)}>
              <h2 className="px-4 pt-5 pb-1 text-xs font-medium text-ink-3">{t(`days.${DAY_KEY[g.label]}`)}</h2>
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
          {data.nextCursor ? (
            <Button variant="ghost" size="sm" className="mx-4 mt-3 self-start pointer-coarse:h-11" onClick={() => void more()}>
              {t("showMore")}
            </Button>
          ) : null}
          <p className="flex items-center gap-1.5 px-4 pt-6 text-xs text-ink-3 max-md:hidden pointer-coarse:hidden">
            <Kbd>J</Kbd>
            <Kbd>K</Kbd> {t("toMove")} <span className="px-1">·</span> <Kbd>↵</Kbd> {t("toOpen")} <span className="px-1">·</span> <Kbd>E</Kbd> {t("toArchive")} <span className="px-1">·</span> <Kbd>U</Kbd> {t("readOrUnread")}
          </p>
        </div>
      )}
    </div>
  );
}

function Row({ i, n, rowRef, onFocus, onOpen, onRead, onArchive }: { i: Item; n: number; rowRef: (el: HTMLAnchorElement | null) => void; onFocus: () => void; onOpen: () => void; onRead: () => void; onArchive: () => void }) {
  const t = useTranslations("editor.inbox");
  const loc = useUserLocale();
  const s = inboxSentence(i, useTranslations("events"));
  const unread = !i.readAt;
  const [targets, setTargets] = useState<Awaited<ReturnType<typeof expandInboxItem>> | null>(null);
  const [open, setOpen] = useState(false);
  const toggle = async () => {
    setOpen(!open);
    if (!open) setTargets(await expandInboxItem(i.id));
  };
  // Swipe left to archive on a touch screen: only a clear, mostly horizontal swipe counts, so scrolling and taps are untouched.
  const from = useRef<{ x: number; y: number } | null>(null);
  const ago = <span suppressHydrationWarning>{/* relative to the reader's clock */}{formatRelative(i.createdAt, loc, Date.now())}</span>;
  return (
    <li
      style={{ "--i": Math.min(n, 8) } as React.CSSProperties}
      className="enter group relative flex flex-wrap items-start"
      onTouchStart={(e) => void (from.current = { x: e.touches[0].clientX, y: e.touches[0].clientY })}
      onTouchEnd={(e) => {
        const f = from.current;
        from.current = null;
        const end = e.changedTouches[0];
        if (f && !i.archivedAt && f.x - end.clientX > 96 && Math.abs(end.clientY - f.y) < 24) onArchive();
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
                  {i.pageTitle || t("untitled")}
                </span>
              </>
            ) : null}
            {i.trashed ? <span className="ml-2 rounded-sm bg-hover px-1.5 py-0.5 text-xs whitespace-nowrap text-ink-3">{t("inTrash")}</span> : null}
            <span className="num ml-2 text-xs whitespace-nowrap text-ink-3 sm:hidden">{ago}</span>
          </span>
          {i.detail?.message && i.detail.message !== i.pageTitle ? <span className="line-clamp-2 border-l-2 border-line-strong pl-2.5 text-sm text-ink-2">{i.detail.message}</span> : null}
        </span>
        <span className="num shrink-0 pt-0.5 text-xs whitespace-nowrap text-ink-3 transition-opacity max-sm:hidden pointer-fine:group-focus-within:opacity-0 pointer-fine:group-hover:opacity-0">{ago}</span>
        <span className="sr-only">{unread ? t("unread") : t("read")}</span>
      </Link>
      {i.expandable ? (
        <IconButton size="sm" className="self-center pointer-coarse:size-11" aria-expanded={open} label={open ? t("collapse") : t("expand")} icon={open ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />} onClick={() => void toggle()} />
      ) : null}
      {/* Hover actions: a small floating toolbar on desktop; always there on touch screens. */}
      <div className={cx("flex shrink-0 items-center gap-0.5 pointer-coarse:self-center pointer-fine:absolute pointer-fine:top-2 pointer-fine:rounded-md pointer-fine:border pointer-fine:border-line pointer-fine:bg-surface-raised pointer-fine:p-0.5 pointer-fine:opacity-0 pointer-fine:shadow-xs pointer-fine:transition-opacity pointer-fine:group-focus-within:opacity-100 pointer-fine:group-hover:opacity-100", i.expandable ? "pointer-fine:right-10" : "pointer-fine:right-2")}>
        <IconButton size="sm" className="pointer-coarse:size-11" label={unread ? t("markRead") : t("markUnread")} shortcut="U" icon={unread ? <IconCheck size={14} /> : <IconUnread size={14} />} onClick={onRead} />
        {i.params?.event === "alert.fired" && i.params.ruleId ? <MuteRule ruleId={i.params.ruleId} muted={Boolean(i.params.muted)} /> : null}
        <IconButton size="sm" className="pointer-coarse:size-11" label={i.archivedAt ? t("moveToInbox") : t("archive")} shortcut="E" icon={i.archivedAt ? <IconUndo size={14} /> : <IconArchive size={14} />} onClick={onArchive} />
      </div>
      {open && targets ? (
        <ul className="order-last flex basis-full flex-col pb-2 pl-[60px]">
          {targets.map((x) => (
            <li key={x.id}>
              <Link href={x.href} onClick={onOpen} className="flex min-h-8 items-center gap-2 rounded-sm px-2 text-sm text-ink-2 transition-colors hover:bg-hover hover:text-ink pointer-coarse:min-h-11">
                {x.icon ? <span aria-hidden>{x.icon}</span> : <IconDocument size={14} />}
                <span className="min-w-0 truncate">{x.title || t("untitled")}</span>
                {x.trashed ? <span className="shrink-0 text-xs text-ink-3">{t("inTrash")}</span> : null}
              </Link>
            </li>
          ))}
          {!targets.length ? <li className="px-2 py-1 text-sm text-ink-3">{t("noTargets")}</li> : null}
        </ul>
      ) : null}
      {i.kind === "review" && i.reviewState && !i.archivedAt ? <ReviewReply id={i.id} state={i.reviewState} onAnswered={onOpen} /> : null}
      {i.kind === "meeting" && i.detail?.invite && !i.archivedAt ? <InviteReply meetingId={i.pageId} /> : null}
      {i.kind === "meeting" && i.detail?.suggestion && !i.archivedAt ? <SuggestionReply itemId={i.detail.suggestion} /> : null}
      {i.kind === "access_request" && i.detail?.requestId && !i.archivedAt ? <AccessReply requestId={i.detail.requestId} /> : null}
      {i.kind === "teamspace_request" && i.detail?.requestId && !i.archivedAt ? <TeamspaceReply requestId={i.detail.requestId} /> : null}
    </li>
  );
}

/** 7.7 SN-14: a review request is answered right in the Inbox: Approve or Ask for changes (completeReview). */
/** 7.9 AU-4: "Mute this rule for me", on any alert. */
function MuteRule({ ruleId, muted: initial }: { ruleId: string; muted: boolean }) {
  const t = useTranslations("alerts.inbox");
  const [muted, setMuted] = useState(initial);
  const [busy, start] = useTransition();
  return (
    <IconButton
      size="sm"
      className={cx("pointer-coarse:size-11", muted && "text-ink-3 opacity-60")}
      label={muted ? t("unmute") : t("mute")}
      aria-pressed={muted}
      disabled={busy}
      icon={<IconBell size={14} />}
      onClick={() =>
        start(async () => {
          const r = await muteAlertRule(ruleId, !muted).catch(() => ({ ok: false as const, error: t("failed") }));
          if (r.ok) setMuted(!muted);
          else alert(r.error);
        })
      }
    />
  );
}

function ReviewReply({ id, state, onAnswered }: { id: string; state: "open" | "approved" | "changes_requested" | "cancelled"; onAnswered: () => void }) {
  const t = useTranslations("editor.inbox.review");
  const [done, setDone] = useState<"approved" | "changes_requested" | "cancelled" | null>(state === "open" ? null : state);
  const [error, setError] = useState<string | null>(null);
  const go = async (outcome: "approved" | "changes_requested") => {
    setError(null);
    try {
      await completeReview(id, outcome);
      setDone(outcome);
      onAnswered();
    } catch (e) {
      setError(errorText(e, t("failed")));
    }
  };
  return (
    <div role="group" aria-label={t("label")} className="flex basis-full flex-wrap items-center gap-2 pr-3 pb-2.5 pl-[60px]">
      {done ? (
        <span role="status" className="text-sm text-ink-3">{t(`done.${done}`)}</span>
      ) : (
        <>
          <Button size="sm" variant="secondary" className="pointer-coarse:h-11" onClick={() => void go("approved")}>{t("approve")}</Button>
          <Button size="sm" variant="ghost" className="pointer-coarse:h-11" onClick={() => void go("changes_requested")}>{t("ask")}</Button>
        </>
      )}
      {error ? <span role="alert" className="text-sm text-danger-ink">{error}</span> : null}
    </div>
  );
}

/** A suggested task from a meeting (7.3 phase D): the person who can edit that team's table adds it or turns it down. */
function SuggestionReply({ itemId }: { itemId: string }) {
  const t = useTranslations("editor.inbox.suggestion");
  const [state, setState] = useState<"added" | "notAdded" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const go = async (accept: boolean) => {
    setError(null);
    const r = accept ? await acceptSuggestion(itemId) : await dismissSuggestion(itemId);
    if (r.ok) setState(accept ? "added" : "notAdded");
    else setError(r.error);
  };
  return (
    <div role="group" aria-label={t("label")} className="flex basis-full flex-wrap items-center gap-2 pr-3 pb-2.5 pl-[60px]">
      {state ? (
        <span role="status" className="text-sm text-ink-3">{t(`done.${state}`)}</span>
      ) : (
        <>
          <Button size="sm" variant="secondary" onClick={() => void go(true)}>{t("accept")}</Button>
          <Button size="sm" variant="ghost" onClick={() => void go(false)}>{t("dismiss")}</Button>
        </>
      )}
      {error ? <span role="alert" className="text-sm text-danger-ink">{error}</span> : null}
    </div>
  );
}

/** 7.1 Request access: approve as Viewer, Commenter or Editor, or deny (src/server/access-actions.ts resolveRequest). */
function AccessReply({ requestId }: { requestId: string }) {
  const t = useTranslations("editor.inbox.access");
  const [state, setState] = useState<"gaveView" | "gaveComment" | "gaveEdit" | "denied" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const go = async (level: Level | null, done: "gaveView" | "gaveComment" | "gaveEdit" | "denied") => {
    setError(null);
    const r = await resolveRequest(requestId, level);
    if (r.ok) setState(done);
    else setError(r.error);
  };
  return (
    <div role="group" aria-label={t("label")} className="flex basis-full flex-wrap items-center gap-2 pr-3 pb-2.5 pl-[60px]">
      {state ? (
        <span role="status" className="text-sm text-ink-3">{t(`done.${state}`)}</span>
      ) : (
        <>
          <Button size="sm" variant="secondary" onClick={() => void go("view", "gaveView")}>{t("viewer")}</Button>
          <Button size="sm" variant="secondary" onClick={() => void go("comment", "gaveComment")}>{t("commenter")}</Button>
          <Button size="sm" variant="secondary" onClick={() => void go("edit", "gaveEdit")}>{t("editor")}</Button>
          <Button size="sm" variant="ghost" onClick={() => void go(null, "denied")}>{t("deny")}</Button>
        </>
      )}
      {error ? <span role="alert" className="text-sm text-danger-ink">{error}</span> : null}
    </div>
  );
}

/** 7.6 AC-2: a teamspace owner lets the person in (Grant) or turns the request down (Dismiss). */
function TeamspaceReply({ requestId }: { requestId: string }) {
  const t = useTranslations("editor.inbox.teamspace");
  const [state, setState] = useState<"granted" | "dismissed" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const go = async (grant: boolean) => {
    setError(null);
    const r = await resolveTeamspaceRequest(requestId, grant);
    if (r.ok) setState(grant ? "granted" : "dismissed");
    else setError(r.error);
  };
  return (
    <div role="group" aria-label={t("label")} className="flex basis-full flex-wrap items-center gap-2 pr-3 pb-2.5 pl-[60px]">
      {state ? (
        <span role="status" className="text-sm text-ink-3">{t(`done.${state}`)}</span>
      ) : (
        <>
          <Button size="sm" variant="secondary" className="pointer-coarse:h-11" onClick={() => void go(true)}>{t("grant")}</Button>
          <Button size="sm" variant="ghost" className="pointer-coarse:h-11" onClick={() => void go(false)}>{t("dismiss")}</Button>
        </>
      )}
      {error ? <span role="alert" className="text-sm text-danger-ink">{error}</span> : null}
    </div>
  );
}

/** An invitation's reply (RSVP): Yes, Maybe or No, next to the row (a meeting page has the same buttons). */
function InviteReply({ meetingId }: { meetingId: string }) {
  const t = useTranslations("editor.inbox.invite");
  const [state, setState] = useState<"yes" | "maybe" | "no" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reply = async (v: "accepted" | "tentative" | "declined", answer: "yes" | "maybe" | "no") => {
    setError(null);
    const r = await respondRsvp(meetingId, v);
    if (r.ok) setState(answer);
    else setError(r.error);
  };
  return (
    <div role="group" aria-label={t("label")} className="flex basis-full flex-wrap items-center gap-2 pr-3 pb-2.5 pl-[60px]">
      {state ? (
        <span role="status" className="text-sm text-ink-3">{t("replied", { reply: t(state) })}</span>
      ) : (
        <>
          <Button size="sm" variant="secondary" onClick={() => void reply("accepted", "yes")}>{t("yes")}</Button>
          <Button size="sm" variant="secondary" onClick={() => void reply("tentative", "maybe")}>{t("maybe")}</Button>
          <Button size="sm" variant="ghost" onClick={() => void reply("declined", "no")}>{t("no")}</Button>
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
