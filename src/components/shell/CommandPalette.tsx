"use client";

/*
 * Command palette (workspace-plan §4.7, SN-3 quick search): Cmd/Ctrl+K or +P. Pages by title, recent first,
 * only those the person can open (src/server/search.ts). ">" switches to commands. Cmd+Enter opens a page in
 * a new tab. It also owns the app-wide shortcuts from src/lib/shortcuts.ts and mounts the ? sheet.
 */
import { Dialog as RD } from "radix-ui";
import { usePathname, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useUserLocale } from "@/i18n/user-locale";
import { Fragment, useEffect, useEffectEvent, useMemo, useRef, useState, type ReactNode } from "react";
import { createPage } from "@/server/actions";
import { createDatabase } from "@/server/database-actions";
import { searchPages } from "@/server/search";
import { searchQuick } from "@/server/search-actions"; // 7.7 SN-3: body matches below the title results
import type { SearchItem } from "@/server/search/workspace-search";
import { updateSettings } from "@/server/settings-actions";
import { createQuickEvent } from "@/server/calendar-event-actions";
import { calendarPaletteContext } from "@/server/calendar-palette-actions";
import { parseQuickAdd, parseQuickDate } from "@/lib/calendar/quick-add";
import { CALENDAR_COMMANDS, GO_TO_DATE_PREFIX, calendarDateHref, dateCommandLabel, describeWhen } from "@/components/calendar/palette-commands";
import type { NewItemDraft } from "@/lib/calendar/contracts";
import { CHOICES } from "@/lib/appearance";
import { mayLeave } from "@/lib/leave-guard";
import { SAY_EVENT, type Said } from "@/lib/say";
import type { SearchHit } from "@/lib/search";
import { formatKeys, isMac, keysOf, PALETTE_EVENT, shortcutFor, SHORTCUTS_EVENT, type ShortcutId } from "@/lib/shortcuts";
import { openSend } from "@/components/share/SendDialog";
import { OPEN_SHARE_EVENT } from "@/components/share/SharePopover";
import { COMMENTS_EVENT } from "@/components/editor/CommentsButton";
import { SIDEBAR_ID } from "./SidebarCollapse";
import { ShortcutSheet } from "./ShortcutSheet";
import { Kbd } from "@/components/ui/Kbd";
import { IconButton } from "@/components/ui/Button";
import { UndoStatus, useUndo } from "@/components/ui/UndoStatus";
import { cx } from "@/components/ui/cx";
import { IconCommand, IconDashboard, IconGear, IconInbox, IconLink, IconPage, IconPlay, IconPlus, IconShare, IconSliders, IconSun, IconTable, IconTemplate, IconTrash, IconArrowUpRight, IconCalendar, IconQuestion, IconSearch, IconStar, IconStarFilled } from "@/components/ui/icons";
import { useCopy } from "@/lib/use-copy";

/** `english` is what was always typed to find it; `label` is what is drawn. */
type Command = { id: string; label: string; english?: string; icon: ReactNode; shortcut?: ShortcutId; run: () => void; keepOpen?: boolean };
type Item = { kind: "page"; hit: SearchHit } | { kind: "command"; cmd: Command } | { kind: "quick"; draft: NewItemDraft; when: string }
  | { kind: "body"; hit: SearchItem; first: boolean } | { kind: "all" };

const PAGE_RE = /^\/p\/([0-9a-f-]{36})(?:\/|$)/;
const html = () => document.documentElement;

export function CommandPalette() {
  const copy = useCopy();
  const router = useRouter();
  const t = useTranslations("shell.palette");
  const loc = useUserLocale();
  const choiceName = useTranslations("settings.choices");
  const pageId = PAGE_RE.exec(usePathname())?.[1];
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [res, setRes] = useState<{ q: string; hits: SearchHit[] }>({ q: "\u0000", hits: [] });
  const [fav, setFav] = useState(false);
  const [body, setBody] = useState<{ q: string; items: SearchItem[]; slow?: boolean }>({ q: "\u0000", items: [] });
  const bodyCache = useRef(new Map<string, { at: number; items: SearchItem[] }>()); // 7.7: answers kept 30 s per query
  const [active, setActive] = useState(0);
  const [queued, setQueued] = useState<{ newTab: boolean } | null>(null);
  const toast = useUndo(2500);
  const said = useUndo(); // other menus' messages: long enough to reach Undo
  const sayIt = useEffectEvent((e: Event) => {
    const { text, undo } = (e as CustomEvent<Said>).detail;
    said.show(text, undo);
  });
  useEffect(() => {
    window.addEventListener(SAY_EVENT, sayIt);
    return () => window.removeEventListener(SAY_EVENT, sayIt);
  }, []);
  // The calendar part of the palette: null for guests (and until the answer arrives), else the zone typed times are read in.
  const [cal, setCal] = useState<{ zone: string } | null>(null);
  const commandMode = q.startsWith(">");

  const go = (href: string) => void (mayLeave() && router.push(href));
  const make = async (kind: "page" | "table") => {
    const r = kind === "page" ? await createPage({}) : await createDatabase({ template: "blank" });
    if (!r.ok) return toast.show(r.error);
    go(`/p/${r.data}`);
  };
  /** Theme and density, through 2B's settings action; the <html> attribute changes at once, the refresh keeps it. */
  const setUi = async (key: "ui.theme" | "ui.density", value: string) => {
    html().setAttribute(key === "ui.theme" ? "data-theme" : "data-density", value);
    const r = await updateSettings({ [key]: value });
    if (!r.ok) return toast.show(r.error);
    toast.show(key === "ui.theme" ? t("theme", { name: choiceName(`ui.theme.${value}`) }) : t("density", { name: choiceName(`ui.density.${value}`) }));
    router.refresh();
  };
  const nextTheme = () => {
    const list = CHOICES["ui.theme"];
    const i = list.findIndex(([v]) => v === (html().dataset.theme ?? list[0][0]));
    void setUi("ui.theme", list[(i + 1) % list.length][0]);
  };
  const copyLink = () =>
    void copy(location.origin + location.pathname).then((ok) => toast.show(ok ? t("linkCopied") : t("copyFailed")));
  const parent = () => {
    const links = document.querySelectorAll<HTMLAnchorElement>('nav[aria-label="Breadcrumb"] a');
    const href = links[links.length - 1]?.getAttribute("href");
    if (href) go(href);
  };

  /** Typed quick-add (decision 6): creates the event through T8's action and says what happened. */
  const quickCreate = async (draft: NewItemDraft) => {
    const r = await createQuickEvent(draft);
    if (r.ok) window.dispatchEvent(new Event("pbs-calendar-changed")); // an open Calendar page reads its range again
    toast.show(r.ok ? t("eventCreated", { title: draft.title }) : r.error);
  };

  const commands: Command[] = [
    { id: "new-page", label: t("newPage"), english: "New page", icon: <IconPlus size={16} />, shortcut: "newPage", run: () => void make("page") },
    { id: "new-table", label: t("newTable"), english: "New table", icon: <IconTable size={16} />, run: () => void make("table") },
    ...(pageId
      ? [
          { id: "send", label: t("send"), english: "Send…", icon: <IconArrowUpRight size={16} />, run: () => openSend() },
          { id: "share", label: t("share"), english: "Share", icon: <IconShare size={16} />, run: () => window.dispatchEvent(new Event(OPEN_SHARE_EVENT)) },
          { id: "present", label: t("present"), english: "Present", icon: <IconPlay size={16} />, shortcut: "present" as const, run: () => go(`/p/${pageId}/present`) },
          { id: "copy-link", label: t("copyLink"), english: "Copy link to the page", icon: <IconLink size={16} />, shortcut: "copyLink" as const, run: copyLink },
        ]
      : []),
    ...(cal
      ? [
          ...CALENDAR_COMMANDS.map((c) => ({ id: c.id, label: t(`calendar.${c.id}`), english: c.label, icon: <IconCalendar size={16} />, run: () => go(c.href) })),
          { id: "cal-date", label: t("goToDate"), english: "Go to date…", icon: <IconCalendar size={16} />, keepOpen: true, run: () => setQ(`>${GO_TO_DATE_PREFIX} `) },
        ]
      : []),
    { id: "templates", label: t("goTemplates"), english: "Go to Templates", icon: <IconTemplate size={16} />, run: () => go("/templates") },
    { id: "inbox", label: t("goInbox"), english: "Go to Inbox", icon: <IconInbox size={16} />, run: () => go("/inbox") },
    { id: "settings", label: t("goSettings"), english: "Go to Settings", icon: <IconGear size={16} />, shortcut: "settings", run: () => go("/settings") },
    { id: "trash", label: t("goTrash"), english: "Go to Trash", icon: <IconTrash size={16} />, run: () => go("/trash") },
    { id: "sidebar", label: t("toggleSidebar"), english: "Show or hide the sidebar", icon: <IconCommand size={16} />, shortcut: "sidebar", run: () => document.getElementById(`${SIDEBAR_ID}-toggle`)?.click() },
    ...CHOICES["ui.density"].map(([v, label]) => ({ id: `density-${v}`, label: t("density", { name: choiceName(`ui.density.${v}`) }), english: `Density: ${label}`, icon: <IconSliders size={16} />, run: () => void setUi("ui.density", v) })),
    ...CHOICES["ui.theme"].map(([v, label]) => ({ id: `theme-${v}`, label: t("theme", { name: choiceName(`ui.theme.${v}`) }), english: `Theme: ${label}`, icon: <IconSun size={16} />, run: () => void setUi("ui.theme", v) })),
    { id: "shortcuts", label: t("shortcuts"), english: "Keyboard shortcuts", icon: <IconQuestion size={16} />, shortcut: "shortcuts", run: () => window.dispatchEvent(new Event(SHORTCUTS_EVENT)) },
  ];

  const words = q.slice(1).trim().toLowerCase().split(/\s+/).filter(Boolean);
  // ">go to date 24 dec" (or ">date fri") offers the day itself.
  const dateText = commandMode && cal ? /^\s*(?:go to )?date\b\s*(.*)$/i.exec(q.slice(1))?.[1].trim() : "";
  const goTo = useMemo(() => {
    const ymd = dateText && cal ? parseQuickDate(dateText, cal.zone, new Date()) : null;
    return ymd ? ({ id: "cal-go", label: dateCommandLabel(ymd, loc, (day) => t("goToDay", { day })), icon: <IconCalendar size={16} />, run: () => go(calendarDateHref(ymd)) } satisfies Command) : null;
  }, [dateText, cal]);
  const quick = useMemo(() => {
    const draft = !commandMode && cal && q.trim() ? parseQuickAdd(q, cal.zone, new Date()) : null;
    return draft && cal ? ({ kind: "quick", draft, when: describeWhen(draft, cal.zone, loc, (day) => t("allDayOn", { day })) } satisfies Item) : null;
  }, [q, commandMode, cal]);
  // Body matches (7.7): only for the query the title results are for, minus pages the titles already show.
  const titleIds = new Set(res.hits.map((h) => h.id));
  const extra = !fav && q.trim() && body.q === q && res.q === q ? body.items.filter((b) => !titleIds.has(b.pageId ?? b.id)) : [];
  const bodyItems: Item[] = q.trim() && !fav && body.q === q && res.q === q && !body.slow ? [...extra.map((hit, i): Item => ({ kind: "body", hit, first: i === 0 })), { kind: "all" }] : [];
  const items: Item[] = commandMode
    ? [...(goTo ? [goTo] : []), ...commands.filter((c) => [c.label, c.english ?? ""].some((s) => words.every((w) => s.toLowerCase().includes(w))))].map((cmd) => ({ kind: "command", cmd }))
    : [...(quick ? [quick] : []), ...res.hits.map((hit): Item => ({ kind: "page", hit })), ...bodyItems];

  // Who sees calendar commands is the server's call (guests have no Calendar); asked once, the first time the palette opens.
  useEffect(() => {
    if (!open || cal) return;
    void calendarPaletteContext().then((r) => r.ok && setCal(r.data));
  }, [open, cal]);

  // Search as you type; the server filters by access. A late answer for an older query is dropped.
  useEffect(() => {
    if (!open || commandMode) return;
    let live = true;
    const timer = setTimeout(() => void searchPages(q, fav).then((hits) => live && (setRes({ q, hits }), setActive(0))), q ? 120 : 0);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [open, q, fav, commandMode]);

  useEffect(() => {
    const text = q.trim();
    if (!open || commandMode || fav || !text) return;
    const hit = bodyCache.current.get(text);
    if (hit && Date.now() - hit.at < 30_000) return setBody({ q, items: hit.items });
    let live = true;
    const timer = setTimeout(() => void searchQuick(text).then((r) => {
      if (!live) return;
      if (!r.slow) bodyCache.current.set(text, { at: Date.now(), items: r.items });
      setBody({ q, items: r.items, slow: r.slow });
    }), 200);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [open, q, fav, commandMode]);

  const close = () => setOpen(false);
  const choose = (item: Item | undefined, newTab = false) => {
    if (!item) return;
    if (item.kind === "command" && item.cmd.keepOpen) return (item.cmd.run(), setActive(0));
    close();
    if (item.kind === "quick") return void quickCreate(item.draft);
    if (item.kind === "all") return go(`/search?q=${encodeURIComponent(q.trim())}`);
    if (item.kind === "command") return setTimeout(item.cmd.run, 0); // after the palette lets go of focus
    const href = item.hit.href ?? `/p/${item.hit.id}`;
    if (newTab) window.open(href, "_blank", "noopener");
    else go(href);
  };
  // Enter before the results for what was typed arrive waits for them, so "sal" + Enter opens the salary table.
  useEffect(() => {
    if (queued && res.q === q) {
      setQueued(null);
      choose(items[0], queued.newTab);
    }
  });

  const onShortcut = useEffectEvent((id: ShortcutId): boolean => {
    switch (id) {
      case "palette":
        setOpen((o) => !o);
        setQ("");
        return true;
      case "newPage":
        void make("page");
        return true;
      case "back":
        router.back();
        return true;
      case "forward":
        router.forward();
        return true;
      case "theme":
        nextTheme();
        return true;
      case "parent":
        if (!pageId) return false;
        parent();
        return true;
      case "copyLink":
        if (!pageId) return false;
        copyLink();
        return true;
      case "comments":
        if (!pageId) return false;
        window.dispatchEvent(new Event(COMMENTS_EVENT));
        return true;
      case "present":
        if (!pageId) return false;
        go(`/p/${pageId}/present`);
        return true;
      default:
        return false; // ?, Cmd+\ and Cmd+, have their own listeners; editor keys are BlockNote's
    }
  });
  useEffect(() => {
    const mac = isMac();
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat) return; // the editor handled it (BlockNote's own keys win)
      const id = shortcutFor(e, mac);
      if (id && onShortcut(id)) e.preventDefault();
    };
    const onOpen = () => (setQ(""), setOpen(true));
    window.addEventListener("keydown", onKey);
    window.addEventListener(PALETTE_EVENT, onOpen);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener(PALETTE_EVENT, onOpen);
    };
  }, []);

  const mac = open && isMac();
  const optionId = (i: number) => `palette-option-${i}`;
  return (
    <>
      <RD.Root open={open} onOpenChange={setOpen}>
        <RD.Portal>
          <RD.Overlay className="backdrop-fade fixed inset-0 z-40 bg-scrim backdrop-blur-sm backdrop-saturate-150" />
          <RD.Content
            aria-describedby={undefined}
            onCloseAutoFocus={(e) => e.preventDefault()}
            className="pop-in fixed inset-x-0 top-[max(8px,env(safe-area-inset-top))] z-50 mx-auto flex max-h-[calc(100dvh-16px)] w-[calc(100%-16px)] max-w-xl flex-col min-[640px]:top-[12dvh] min-[640px]:max-h-[70dvh] min-[640px]:w-[calc(100%-2rem)] overflow-hidden rounded-lg bg-overlay shadow-lg"
          >
            <RD.Title className="sr-only">{t("title")}</RD.Title>
            <div className="flex h-13 shrink-0 items-center gap-3 border-b border-line px-4">
            <IconSearch size={18} className="shrink-0 text-ink-3" />
            <input
              autoFocus
              role="combobox"
              aria-expanded
              aria-controls="palette-options"
              aria-activedescendant={items[active] ? optionId(active) : undefined}
              aria-label={t("search")}
              placeholder={t("search")}
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
                setActive(0);
              }}
              onKeyDown={(e) => {
                const n = items.length;
                if (e.key === "ArrowDown" && n) (e.preventDefault(), setActive((active + 1) % n));
                else if (e.key === "ArrowUp" && n) (e.preventDefault(), setActive((active - 1 + n) % n));
                else if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  const newTab = e.metaKey || e.ctrlKey;
                  if (e.shiftKey && !commandMode && q.trim()) return (close(), go(`/search?q=${encodeURIComponent(q.trim())}`));
                  if (!commandMode && res.q !== q) setQueued({ newTab });
                  else choose(items[active], newTab);
                }
              }}
              className="h-full min-w-0 flex-1 bg-transparent text-md text-ink outline-none placeholder:text-ink-4"
            />
            {commandMode ? null : (
              <IconButton label={fav ? t("showingFavorites") : t("favoritesOnly")} icon={fav ? <IconStarFilled size={16} /> : <IconStar size={16} />} aria-pressed={fav} onClick={() => (setFav((v) => !v), setActive(0))} className={fav ? "text-accent-text" : "text-ink-3"} />
            )}
            </div>
            <ul id="palette-options" role="listbox" aria-label={commandMode ? t("commands") : t("pages")} className="flex min-h-0 flex-col overflow-y-auto p-1.5">
              {items.length === 0 ? (
                <li className="px-2.5 py-6 text-center text-sm text-ink-3">{commandMode ? t("noCommands") : res.q === q ? (fav ? t("noFavorites") : q ? t("noPages") : t("noPagesYet")) : t("searching")}</li>
              ) : (
                <li role="presentation" aria-hidden className="flex h-7 shrink-0 items-center px-2.5 text-xs font-medium text-ink-3">
                  {commandMode ? t("commands") : q ? t("pages") : t("recent")}
                </li>
              )}
              {items.map((item, i) => {
                const shortcut = item.kind === "command" && item.cmd.shortcut ? formatKeys(keysOf(item.cmd.shortcut), mac) : null;
                return (
                  <Fragment key={item.kind === "page" ? item.hit.id : item.kind === "quick" ? "quick-add" : item.kind === "body" ? `body-${item.hit.type}-${item.hit.id}` : item.kind === "all" ? "show-all" : item.cmd.id}>
                  {item.kind === "body" && item.first ? (
                    <li role="presentation" aria-hidden className="flex h-7 shrink-0 items-center px-2.5 pt-1 text-xs font-medium text-ink-3">{t("inPageText")}</li>
                  ) : null}
                  <li
                    id={optionId(i)}
                    role="option"
                    aria-selected={i === active}
                    ref={i === active ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined}
                    onMouseMove={() => i !== active && setActive(i)}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={(e) => choose(item, e.metaKey || e.ctrlKey)}
                    className={cx(
                      "flex h-9 shrink-0 cursor-default items-center gap-2.5 rounded-sm px-2.5 text-base text-ink-2 pointer-coarse:h-11",
                      i === active && "bg-hover text-ink",
                    )}
                  >
                    <span className="grid w-4 shrink-0 place-items-center text-sm text-ink-3">
                      {item.kind === "all" ? <IconSearch size={16} /> : item.kind === "body" ? item.hit.iconEmoji ?? (item.hit.type === "row" ? <IconTable size={16} /> : <IconPage size={16} />) : item.kind === "quick" ? <IconCalendar size={16} /> : item.kind === "command" ? item.cmd.icon : item.hit.iconEmoji ?? (item.hit.kind === "database" ? <IconTable size={16} /> : item.hit.kind === "dashboard" ? <IconDashboard size={16} /> : <IconPage size={16} />)}
                    </span>
                    <span className={item.kind === "body" ? "max-w-[55%] shrink-0 truncate" : "truncate"}>{item.kind === "all" ? t("showAll") : item.kind === "body" ? item.hit.title || t("untitled") : item.kind === "page" ? item.hit.title || t("untitled") : item.kind === "quick" ? <><span className="max-[639px]:sr-only">{t("createEvent")}</span>{item.draft.title}</> : item.cmd.label}</span>
                    {item.kind === "quick" ? <span className="shrink-0 text-sm text-ink-3">· {item.when}</span> : null}
                    {item.kind === "page" && item.hit.parent ? <span className="truncate text-sm text-ink-3">{item.hit.parent}</span> : null}
                    {item.kind === "body" ? <span className="truncate text-sm text-ink-3">{item.hit.snippet.text}</span> : null}
                    {shortcut ? <Kbd className="ml-auto">{shortcut}</Kbd> : null}
                  </li>
                  </Fragment>
                );
              })}
            </ul>
          </RD.Content>
        </RD.Portal>
      </RD.Root>
      <ShortcutSheet />
      <UndoStatus status={toast.status} toast />
      <UndoStatus status={said.status} toast />
    </>
  );
}
