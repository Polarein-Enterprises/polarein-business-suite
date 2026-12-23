"use client";

/*
 * The signed-in frame, laid out like Reckon's AppFrame (Reckon DESIGN.md §10):
 * phone < 768 bottom bar, rail 768–1179 (64 px, icons only), full >= 1180 (240 px with the page tree).
 */
import dynamic from "next/dynamic";
import Link from "next/link";
import { motion } from "motion/react";
import { springs } from "@/lib/motion";
import { usePathname, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Fragment, useEffect, useMemo, useOptimistic, useState, useTransition, type ReactNode } from "react";
import { useDndMonitor } from "@dnd-kit/core";
import { SortableContext, arrayMove, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { createTeamspace, moveTeamspace } from "@/server/actions";
import { DndProvider, DragCard, type DragData } from "@/components/dnd/DndProvider";
import { openedPage, saveSidebarSections } from "@/server/sidebar-actions";
import type { RecentItem } from "@/server/workspace";
import { CUSTOMIZE_SIDEBAR_EVENT, openedId, RECENT_SHOWN, type SectionId, type SectionPrefs } from "@/lib/sidebar-prefs";
import { Switch } from "@/components/ui/Switch";
import { sortDrop } from "@/lib/dnd";
import type { Sidebar as MemberSidebar } from "@/server/pages";
import type { ClientNav } from "@/server/client-shell";
import { ClientNavList } from "./ClientNavList";
import { ClientShellContext } from "./ClientContext";
/** 7.6 AC-14: a client's sidebar carries `client` (their shares); every other person's does not. */
type Sidebar = Omit<MemberSidebar, "people"> & { client?: ClientNav };
import { Button, IconButton } from "@/components/ui/Button";
import { Dialog, Sheet } from "@/components/ui/Dialog";
import { Field, Input } from "@/components/ui/Input";
import { Logo } from "@/components/ui/Logo";
import { DisabledReason, Tooltip } from "@/components/ui/Tooltip";
import { ServiceLogo } from "@/components/ui/ServiceLogo";
import { googleConnectUrl } from "@/lib/drive";
import { Kbd } from "@/components/ui/Kbd";
import { cx } from "@/components/ui/cx";
import { IconPicker, type IconValue } from "@/components/ui/IconPicker";
import { TeamspaceIcon } from "@/components/ui/TeamspaceIcon";
import { WorkspaceMenu, type Account } from "./WorkspaceMenu";
import {
  IconCalendar,
  IconInbox,
  IconMeetings,
  IconMenu,
  IconMore,
  IconSearch,
  IconClose,
  IconMyDay,
  IconDashboard,
  IconPage,
  IconTable,
  IconPlus,
  IconTemplate,
  IconTrash,
  IconGear,
  IconGrip,
  IconHome,
} from "@/components/ui/icons";
import { byPosition } from "@/lib/tree";
import { startScrollFadeFallback } from "@/lib/scroll-fade";
import { ExpansionProvider, HomeSection, SectionLabel, SidebarPill, TreeProvider, useTree } from "./PageTree";
import { PageMenuItems, type Prim } from "./RowMenus";
import { ContextMenu as CM } from "radix-ui";
import { menuClass } from "@/components/database/AddMenu";
import { TrashDrop } from "./TrashDrop";
import { ShareRowPrompt } from "@/components/database/ShareRowPrompt";
import { AccountMenu } from "./AccountMenu";
import { UnreadTitle } from "./UnreadTitle";
import { InboxButton, MENU_ID, SIDEBAR_ID, SidebarControls, SidebarResizer, SidebarToggle, setDrawer, useSidebarState } from "./SidebarCollapse";
import { PALETTE_EVENT } from "@/lib/shortcuts";

const noop = () => {};
// Loaded right after hydration instead of in the first-load JS: nothing of it shows until Cmd+K, and it pulled in
// the settings schema (zod), Send and Share. Shortcuts start working a moment after the page does.
const CommandPalette = dynamic(() => import("./CommandPalette").then((m) => m.CommandPalette), { ssr: false });

type NavItem = {
  href: string;
  /** A key of shell.nav. */
  label: "workspace" | "meetings" | "calendar" | "inbox" | "myDay" | "templates" | "trash" | "settings" | "capture";
  icon: (p: { size?: number; className?: string }) => ReactNode;
};

/** The apps, shown side by side at the top of the sidebar (Notion-style switcher). */
const APPS: NavItem[] = [
  { href: "/", label: "workspace", icon: IconHome },
  { href: "/meetings", label: "meetings", icon: IconMeetings },
  { href: "/calendar", label: "calendar", icon: IconCalendar },
];
const INBOX: NavItem = { href: "/inbox", label: "inbox", icon: IconInbox }; /* Phone "More" menu; elsewhere the Inbox is the bell beside the sidebar button. */
const MY_DAY: NavItem = { href: "/my-day", label: "myDay", icon: IconMyDay };
const TEMPLATES: NavItem = { href: "/templates", label: "templates", icon: IconTemplate };
const TRASH: NavItem = { href: "/trash", label: "trash", icon: IconTrash };
const SETTINGS: NavItem = { href: "/settings", label: "settings", icon: IconGear };
const CAPTURE: NavItem = { href: "/capture", label: "capture", icon: IconPlus };

const isActive = (pathname: string, href: string) =>
  href === "/"
    ? pathname === "/" || pathname.startsWith("/p/") || pathname.startsWith("/t/")
    : pathname === href || pathname.startsWith(`${href}/`);

/** A sidebar row: icon box, label, the gliding current-page fill. `pill={false}` for rows that would duplicate it. */
function SidebarLink({ item, pill = true, trailing }: { item: NavItem; pill?: boolean; trailing?: ReactNode }) {
  const t = useTranslations("shell.nav");
  const active = isActive(usePathname(), item.href);
  const Icon = item.icon;
  return (
    <Tooltip content={t(item.label)} side="right">
      <Link href={item.href} aria-current={active ? "page" : undefined} className="sb-row">
        {active && pill ? <SidebarPill /> : null}
        {active && !pill ? <span aria-hidden className="sb-pill" /> : null}
        <span className="sb-ico">
          <Icon size={18} />
        </span>
        <span className="sb-label">{t(item.label)}</span>
        {trailing}
      </Link>
    </Tooltip>
  );
}

/** ⌘K as a sidebar row (Notion's "Search"): opens the command palette. */
function SearchRow() {
  const t = useTranslations("shell.nav");
  return (
    <button type="button" data-tour="search" onClick={() => window.dispatchEvent(new Event(PALETTE_EVENT))} className="sb-row w-full text-left hover:bg-hover hover:text-ink">
      <span className="sb-ico">
        <IconSearch size={18} />
      </span>
      <span className="sb-label">{t("search")}</span>
      <Kbd className="hidden sb-full:inline-flex max-[767px]:hidden!">⌘K</Kbd>
    </button>
  );
}

/** Which app a path belongs to (Meetings and Calendar own their subpaths; everything else is Workspace). */
const appOf = (pathname: string) => APPS.find((a) => a.href !== "/" && isActive(pathname, a.href)) ?? APPS[0];
/** Guests have no Calendar and no My day (7.4 decisions 10 and 18); the server refuses them too, this only hides the doors. */
const appsFor = (guest: boolean) => (guest ? APPS.filter((a) => a.href !== "/calendar") : APPS);
const LAST_KEY = "pbs:last-app-path";
const MotionLink = motion.create(Link);

/**
 * Full sidebar only: Notion-style app switcher. A segmented control whose pill slides to the chosen app the
 * moment you click (before the route loads). Each app reopens where you left it; clicking the active app again
 * goes to its start page.
 */
function AppTabs({ guest }: { guest: boolean }) {
  const t = useTranslations("shell.nav");
  const pathname = usePathname();
  const router = useRouter();
  const current = appOf(pathname);
  const [picked, setPicked] = useState<string | null>(null);
  const shown = picked ?? current.href;
  useEffect(() => setPicked(null), [pathname]);
  useEffect(() => {
    try {
      const last = JSON.parse(sessionStorage.getItem(LAST_KEY) ?? "{}");
      last[current.href] = pathname;
      sessionStorage.setItem(LAST_KEY, JSON.stringify(last));
    } catch {}
  }, [pathname, current.href]);
  const go = (href: string) => {
    let target = href;
    if (href !== current.href) {
      try {
        target = JSON.parse(sessionStorage.getItem(LAST_KEY) ?? "{}")[href] ?? href;
      } catch {}
    }
    setPicked(href);
    router.push(target);
  };
  return (
    <nav aria-label={t("apps")} className="hidden gap-0.5 rounded-full bg-active p-0.5 sb-full:flex">
      {appsFor(guest).map((item) => {
        const active = shown === item.href;
        const Icon = item.icon;
        return (
          <MotionLink
            key={item.href}
            href={item.href}
            layout
            transition={springs.layout}
            aria-current={active ? "page" : undefined}
            title={active ? undefined : t(item.label)}
            onClick={(e: React.MouseEvent) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
              e.preventDefault();
              go(item.href);
            }}
            // The active app grows to fit its name; the others shrink to icons. Width, pill and label all spring together.
            style={active ? { flexGrow: 1, flexBasis: 0 } : { flexGrow: 0, flexBasis: 36 }}
            className={cx(
              "relative flex h-7 min-w-0 shrink-0 items-center justify-center gap-1.5 rounded-sm px-2 text-sm outline-none transition-colors focus-visible:outline-2 focus-visible:outline-(--accent-mark)",
              active ? "font-medium text-ink" : "text-ink-3 hover:bg-hover hover:text-ink",
            )}
          >
            {active && (
              <motion.span
                layoutId="app-tab-pill"
                transition={springs.layout}
                className="absolute inset-0 rounded-full bg-surface-raised shadow-sm dark:bg-line-strong"
              />
            )}
            <motion.span layout="position" transition={springs.layout} className="relative flex shrink-0">
              <Icon size={16} />
            </motion.span>
            {/* Notion shows only the current app's name; the others are icon-only. */}
            {active ? (
              <motion.span
                key="label"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ duration: 0.18, delay: 0.06 }}
                className="relative truncate"
              >
                {t(item.label)}
              </motion.span>
            ) : (
              <span className="sr-only">{t(item.label)}</span>
            )}
          </MotionLink>
        );
      })}
    </nav>
  );
}

/** `cant`: why this person can't create teamspaces (Security ▸ Who can create teamspaces); shows the trigger disabled with it. */
export function NewTeamspace({ trigger, cant }: { trigger?: ReactNode; cant?: string | null }) {
  const t = useTranslations("shell.teamspaceDialog");
  if (cant) return <DisabledReason reason={cant}>{trigger ?? <IconButton label={t("title")} noTooltip icon={<IconPlus size={14} />} size="sm" disabled className="size-6 rounded-xs text-ink-3" />}</DisabledReason>;
  return <NewTeamspaceDialog trigger={trigger} />;
}

function NewTeamspaceDialog({ trigger }: { trigger?: ReactNode }) {
  const router = useRouter();
  const t = useTranslations("shell.teamspaceDialog");
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [icon, setIcon] = useState<IconValue>({ emoji: null, url: null });
  const [visibility, setVisibility] = useState<"open" | "closed" | "private">(
    "open",
  );
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const submit = () =>
    start(async () => {
      const r = await createTeamspace({
        name,
        iconEmoji: icon.emoji,
        iconUrl: icon.url,
        visibility,
      });
      if (!r.ok) return setError(r.error);
      setOpen(false);
      setName("");
      setIcon({ emoji: null, url: null });
      router.refresh();
    });
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        setError(undefined);
      }}
      trigger={
        trigger ?? (
          <IconButton
            label={t("title")}
            icon={<IconPlus size={14} />}
            size="sm"
            className="size-6 rounded-xs text-ink-3 hover:text-ink"
          />
        )
      }
      title={t("title")}
      footer={
        <>
          <Button variant="ghost" onClick={() => setOpen(false)}>
            {t("cancel")}
          </Button>
          <Button variant="primary" onClick={submit} disabled={pending}>
            {t("create")}
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <Field label={t("name")} error={error}>
          {(p) => (
            <Input
              {...p}
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={60}
              autoFocus
            />
          )}
        </Field>
        <Field
          label={
            <>
              {t("icon")}{" "}
              <span className="text-xs font-normal text-ink-3">{t("optional")}</span>
            </>
          }
        >
          {(p) => (
            <IconPicker
              value={icon}
              onChange={setIcon}
              trigger={
                <button {...p} type="button" aria-label={t("chooseIcon")} className="grid size-10 place-items-center rounded-sm border border-line-input bg-field text-ink-3 transition-colors hover:border-line-strong hover:bg-hover">
                  <TeamspaceIcon emoji={icon.emoji} url={icon.url} size={24} fallback={<IconPlus size={16} />} />
                </button>
              }
            />
          )}
        </Field>
        <fieldset className="flex flex-col gap-1.5">
          <legend className="mb-1.5 text-sm font-medium text-ink-2">
            {t("access")}
          </legend>
          {(["open", "closed", "private"] as const).map((v) => (
            <label
              key={v}
              className="flex h-7 items-center gap-2 text-base text-ink-2"
            >
              <input
                type="radio"
                name="visibility"
                checked={visibility === v}
                onChange={() => setVisibility(v)}
              />
              {t(`visibility.${v}`)}
            </label>
          ))}
        </fieldset>
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

/** A page outside the tree (Favorites, Shared with me): a row on the grid. Its fill doesn't glide; the tree row's does. */
function PageLinkRow({ page }: { page: { id: string; title: string; iconEmoji?: string | null; kind?: string } }) {
  const href = page.kind === "meeting" ? `/meetings/${page.id}` : `/p/${page.id}`;
  const active = usePathname() === href;
  const t = useTranslations("shell.sidebar");
  const title = page.title || t("untitled");
  const { favIds } = useTree();
  const row = (
    <Link href={href} title={title} aria-current={active ? "page" : undefined} className="sb-row">
      {active ? <span aria-hidden className="sb-pill" /> : null}
      <span className="sb-ico">
        {page.iconEmoji ?? (page.kind === "database" ? <IconTable size={16} /> : page.kind === "dashboard" ? <IconDashboard size={16} /> : page.kind === "meeting" ? <IconMeetings size={16} /> : <IconPage size={16} />)}
      </span>
      <span className="sb-label">{title}</span>
    </Link>
  );
  if (page.kind === "meeting") return row;
  // Right-click (Notion): the tree row's own page menu. Rename, Change icon, Move to and Trash stay on the tree row, where they edit in place.
  return (
    <CM.Root>
      <CM.Trigger asChild>{row}</CM.Trigger>
      <CM.Portal>
        <CM.Content className={menuClass}>
          <PageMenuItems P={CM as unknown as Prim} node={{ id: page.id, title, canEdit: false }} fav={favIds.has(page.id)} onRename={noop} onIcon={noop} onMove={noop} />
        </CM.Content>
      </CM.Portal>
    </CM.Root>
  );
}

/**
 * Recent (Aman, 21 Dec 2026, like Notion): what I opened, newest first. Each page or meeting I open goes to the top
 * (openedPage, which also returns the fresh list); the layout's copy takes over again whenever it re-renders.
 * Runs even while Recent is hidden, so the list is current when it's shown again.
 */
function useRecent(initial: RecentItem[]) {
  const pathname = usePathname();
  const [items, setItems] = useState(initial);
  useEffect(() => setItems(initial), [initial]);
  const first = items[0]?.id;
  useEffect(() => {
    const id = openedId(pathname);
    if (!id || id === first) return;
    let live = true;
    openedPage(id).then((r) => live && setItems(r), () => {});
    return () => void (live = false);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new path records a visit
  }, [pathname]);
  return items;
}

function RecentSection({ items }: { items: RecentItem[] }) {
  const t = useTranslations("shell.sidebar");
  const [more, setMore] = useState(false);
  if (!items.length) return null;
  return (
    <SectionLabel id="recent" label={t("sections.recent")}>
      {(more ? items : items.slice(0, RECENT_SHOWN)).map((p) => (
        <PageLinkRow key={p.id} page={p} />
      ))}
      {items.length > RECENT_SHOWN ? (
        <button type="button" onClick={() => setMore(!more)} className="sb-row w-full text-left text-ink-3 hover:bg-hover hover:text-ink">
          <span className="sb-ico">
            <IconMore size={16} />
          </span>
          <span className="sb-label">{more ? t("less") : t("more")}</span>
        </button>
      ) : null}
    </SectionLabel>
  );
}

/** The sidebar's lists in my order (Customize sidebar): by default Recent, Favorites, Teamspaces, Shared with me, My pages. */
export function WorkspaceTree({ sidebar, workspaceId, recent, sections }: { sidebar: Sidebar; workspaceId: string; recent: RecentItem[]; sections: SectionPrefs }) {
  // Per organisation: open rows and closed sections are remembered for each workspace on its own.
  const storageKey = `pbs.sidebar.expanded:${workspaceId}`;
  const recentItems = useRecent(recent);
  const t = useTranslations("shell.sidebar");
  const blocks: Record<SectionId, ReactNode> = {
    recent: <RecentSection items={recentItems} />,
    favorites: sidebar.favorites.length ? (
      <SectionLabel id="favorites" label={t("sections.favorites")}>
        {[...sidebar.favorites].sort(byPosition).map((f) => (
          <PageLinkRow key={f.id} page={f} />
        ))}
      </SectionLabel>
    ) : null,
    teamspaces: (
      <SectionLabel id="teamspaces" label={t("sections.teamspaces")} actions={sidebar.guest ? null : <><Tooltip content={t("browseTeamspaces")}><Link href="/teamspaces" aria-label={t("browseTeamspaces")} className="inline-grid size-6 place-items-center rounded-xs text-ink-3 hover:text-ink"><IconSearch size={14} /></Link></Tooltip><NewTeamspace cant={sidebar.cantCreateTeamspace} /></>}>
        <TeamspaceSections teamspaces={sidebar.teamspaces} scope={storageKey} sortable />
      </SectionLabel>
    ),
    /* 7.6: pages shared with me from teamspaces I'm not in, or from someone's My pages. */
    shared: sidebar.shared.length ? (
      <SectionLabel id="shared" label={t("sections.shared")}>
        {[...sidebar.shared].sort((a, b) => a.title.localeCompare(b.title)).map((p) => (
          <PageLinkRow key={p.id} page={p} />
        ))}
      </SectionLabel>
    ) : null,
    private: <HomeSection label={t("sections.private")} teamspaceId={null} />,
  };
  return (
    <ExpansionProvider storageKey={storageKey} followActive>
      <div className="flex flex-col gap-3">
        {sections.order.filter((id) => !sections.hidden.includes(id)).map((id) => (
          <Fragment key={id}>{blocks[id]}</Fragment>
        ))}
      </div>
    </ExpansionProvider>
  );
}

const LIST_SPRING = { duration: 400, easing: "var(--ease-spring-list)" }; /* as the home widgets (Home.tsx) */

/** One section in Customize sidebar: drag by the grip to reorder, the switch shows or hides it. */
function SectionRow({ id, label, shown, onToggle }: { id: SectionId; label: string; shown: boolean; onToggle: (shown: boolean) => void }) {
  const t = useTranslations("shell.sidebar");
  const s = useSortable({
    id: `sidebar-section:${id}`,
    transition: LIST_SPRING,
    data: { kind: "widget", id, label, scope: "sidebar-sections", accepts: ["widget"], overlay: () => <DragCard className="h-10 items-center rounded-sm px-3 text-base">{label}</DragCard> } satisfies DragData & { accepts: DragData["kind"][] },
  });
  return (
    <li ref={s.setNodeRef} style={{ transform: s.transform ? `translate3d(0, ${s.transform.y}px, 0)` : undefined, transition: s.transition }} className={cx("flex h-11 items-center gap-2 rounded-sm", s.isDragging && "opacity-0")}>
      <button type="button" ref={s.setActivatorNodeRef} {...s.attributes} {...s.listeners} aria-label={t("move", { name: label })} className="grid size-7 shrink-0 cursor-grab touch-none place-items-center rounded-xs text-ink-3 hover:bg-hover hover:text-ink active:cursor-grabbing">
        <IconGrip size={14} />
      </button>
      <label className="flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-3 text-base text-ink">
        <span className="truncate">{label}</span>
        <Switch checked={shown} onChange={(e) => onToggle(e.target.checked)} />
      </label>
    </li>
  );
}

/** Customize sidebar (Account menu): my sections' order and which show. Each change applies and saves at once. */
function CustomizeSidebar({ sections, onChange }: { sections: SectionPrefs; onChange: (next: SectionPrefs) => void }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener(CUSTOMIZE_SIDEBAR_EVENT, show);
    return () => window.removeEventListener(CUSTOMIZE_SIDEBAR_EVENT, show);
  }, []);
  const t = useTranslations("shell.sidebar");
  useDndMonitor({
    onDragEnd: ({ active, over }) => {
      const a = active.data.current as DragData | undefined;
      const o = over?.data.current as DragData | undefined;
      if (a?.scope !== "sidebar-sections" || !o?.id || a.id === o.id) return;
      const order = sections.order;
      onChange({ ...sections, order: arrayMove(order, order.indexOf(a.id as SectionId), order.indexOf(o.id as SectionId)) });
    },
  });
  return (
    <Dialog open={open} onOpenChange={setOpen} title={t("customize")}>
      <SortableContext items={sections.order.map((id) => `sidebar-section:${id}`)} strategy={verticalListSortingStrategy}>
        <ul className="-mx-1 flex flex-col">
          {sections.order.map((id) => (
            <SectionRow key={id} id={id} label={t(`sections.${id}`)} shown={!sections.hidden.includes(id)} onToggle={(shown) => onChange({ ...sections, hidden: shown ? sections.hidden.filter((h) => h !== id) : [...sections.hidden, id] })} />
          ))}
        </ul>
      </SortableContext>
    </Dialog>
  );
}

/**
 * The teamspace sections, dragged by their headers to reorder (@dnd-kit/sortable): the others slide aside on the
 * list spring, and the new order shows at once (optimistic) so the dropped header settles into its new place.
 */
function TeamspaceSections({ teamspaces, scope, sortable }: { teamspaces: Sidebar["teamspaces"]; scope: string; sortable: boolean }) {
  const sorted = useMemo(() => [...teamspaces].sort(byPosition), [teamspaces]);
  const byId = new Map(sorted.map((t) => [t.id, t]));
  const [order, setOrder] = useOptimistic(sorted.map((t) => t.id));
  const [, start] = useTransition();
  useDndMonitor({
    onDragEnd: ({ active, over }) => {
      const a = active.data.current as DragData | undefined;
      const o = over?.data.current as DragData | undefined;
      if (a?.kind !== "teamspace" || a.scope !== `${scope}:ts` || !a.id || !o?.id) return;
      const to = sortDrop(order, a.id, o.id);
      if (!to) return;
      const next = arrayMove(order, order.indexOf(a.id), order.indexOf(o.id));
      start(async () => {
        setOrder(next);
        const r = await moveTeamspace(a.id!, to.beforeId, to.afterId);
        if (!r.ok) alert(r.error);
      });
    },
  });
  return (
    <SortableContext items={order.map((id) => `${scope}:ts:${id}`)} strategy={verticalListSortingStrategy}>
      {order.map((id) => {
        const t = byId.get(id);
        return t ? (
          <HomeSection
            key={t.id}
            sortable={sortable}
            label={t.name}
            icon={<TeamspaceIcon emoji={t.iconEmoji} url={t.iconUrl} fallback={<span className="sb-initial">{t.name.trim().charAt(0)}</span>} />}
            href={`/t/${t.id}`}
            teamspaceId={t.id}
            showProgress={t.showProgress}
          />
        ) : null;
      })}
    </SortableContext>
  );
}

/** Connect Google (7.5, Aman 22 Dec): one click, one Google screen for Meet, Calendar, Gmail and Drive. Shown only while there is no working connection. */
function ConnectGoogle({ mode }: { mode: "connect" | "reconnect" }) {
  const t = useTranslations("shell.sidebar");
  const label = mode === "reconnect" ? t("reconnectGoogle") : t("connectGoogle");
  return (
    <Tooltip content={label} side="right">
      <a href="/api/connections/google" onClick={(e) => { e.preventDefault(); window.location.href = googleConnectUrl({ returnTo: window.location.pathname + window.location.search }); }} className="sb-row max-[767px]:min-h-11" data-google-connect>
        <span className="sb-ico"><ServiceLogo id="google" size={20} decorative /></span>
        <span className="sb-label">{label}</span>
      </a>
    </Tooltip>
  );
}

function SidebarPanel({
  googleConnect,
  sidebar,
  recent,
  sections,
  workspaceName,
  userName,
  account,
}: {
  googleConnect: "connect" | "reconnect" | null;
  sidebar: Sidebar;
  recent: RecentItem[];
  sections: SectionPrefs;
  workspaceName: string;
  userName: string;
  account: Account;
}) {
  const t = useTranslations("shell.sidebar");
  return (
    <aside
      id={SIDEBAR_ID}
      data-tour="sidebar"
      data-sidebar
      aria-label={t("primary")}
      className="sticky top-0 flex h-dvh flex-col gap-3 border-r border-line py-2.5"
    >
      <SidebarResizer />
      {/* Workspace header: the mark in the icon column, the name on the text column (opens the workspace switcher), collapse at the right edge. */}
      <div className="flex flex-col items-center gap-1 sb-full:flex-row sb-full:items-center sb-full:gap-0.5">
        <WorkspaceMenu account={account} workspaceName={workspaceName} />
        <span className="hidden min-[768px]:contents">
          <InboxButton />
          <SidebarToggle />
        </span>
        {/* Phones: the drawer's own close button (the collapse toggle is a desktop control). */}
        <IconButton id={`${SIDEBAR_ID}-close`} label={t("closeMenu")} noTooltip icon={<IconClose size={16} />} onClick={() => setDrawer(false)} className="text-ink-3 min-[768px]:hidden max-[767px]:size-11" />
      </div>
      {sidebar.client ? <ClientNavList nav={sidebar.client} /> : null}
      {sidebar.client ? null : <AppTabs guest={sidebar.guest} />}
      {sidebar.client ? null : <nav aria-label={t("main")} className="flex flex-col gap-px">
        {/* Rail (768–1179): no room for a row, so the apps stack as icons. */}
        {appsFor(sidebar.guest).map((item) => (
          <span key={item.href} className="sb-full:hidden">
            <SidebarLink item={item} pill={false} />
          </span>
        ))}
        <SearchRow />
        {sidebar.guest ? null : <SidebarLink item={MY_DAY} />}
      </nav>}
      {/* layoutScroll: the gliding current-page fill measures rows correctly while the tree is scrolled. */}
      {sidebar.client ? null : <motion.div layoutScroll className="-mx-(--sb-x) hidden min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-(--sb-x) sb-full:block">
        <WorkspaceTree sidebar={sidebar} workspaceId={account.currentId} recent={recent} sections={sections} />
      </motion.div>}
      <div className="mt-auto flex flex-col gap-px sb-full:mt-0">
        <div aria-hidden className="sb-rule mb-2 hidden sb-full:block" />
        {/* Templates, Trash and Settings live in the account menu; Trash shows here only as a drop zone while a page is dragged. */}
        {googleConnect && !sidebar.client ? <ConnectGoogle mode={googleConnect} /> : null}
        {sidebar.client ? null : (
          <TrashDrop whileDragging>
            <SidebarLink item={TRASH} />
          </TrashDrop>
        )}
        <AccountMenu account={account} userName={userName} workspaceName={workspaceName} />
      </div>
    </aside>
  );
}

/**
 * The current view's name from <title> ("Inbox · PBS" → "Inbox"; Next swaps the title on every navigation), once the
 * view's own heading has scrolled away; until then the bar shows the logo, so the name isn't on screen twice.
 */
function useViewTitle(always: boolean) {
  const [title, setTitle] = useState("");
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const read = () => setTitle(document.title.replace(/\s·\s[^·]*$/, ""));
    const onScroll = () => setScrolled(window.scrollY > 96);
    read();
    onScroll();
    const mo = new MutationObserver(read);
    mo.observe(document.head, { childList: true, subtree: true, characterData: true });
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      mo.disconnect();
      window.removeEventListener("scroll", onScroll);
    };
  }, []);
  return scrolled || always ? title : "";
}

/** Phones: a page (PageView) portals its Comments, Share and ••• buttons into this slot of the top bar, so they stay on screen. */
export const PAGE_BAR_ID = "pbs-page-bar";

/** Phones (< 768 px): menu (the sidebar as a drawer), the view's name (always on a page), search (the command palette), then the page's own buttons. */
function TopBar() {
  const t = useTranslations("shell.topBar");
  const title = useViewTitle(usePathname().startsWith("/p/"));
  const { drawer } = useSidebarState();
  return (
    <header className="sticky top-0 z-30 flex h-14 shrink-0 items-center gap-1 border-b border-line-faint bg-canvas pt-[env(safe-area-inset-top)] pr-[max(8px,env(safe-area-inset-right))] pl-[max(8px,env(safe-area-inset-left))] box-content min-[768px]:hidden">
      <IconButton id={MENU_ID} data-tour="sidebar" label={t("openMenu")} noTooltip icon={<IconMenu size={20} />} aria-expanded={drawer} aria-controls={SIDEBAR_ID} onClick={() => setDrawer(true)} className="size-11" />
      <p className="min-w-0 flex-1 truncate px-1 text-md font-semibold text-ink">
        {title || (
          <Link href="/" aria-label={t("home")} className="inline-flex h-11 items-center">
            <Logo />
          </Link>
        )}
      </p>
      <IconButton data-tour="search" label={t("search")} noTooltip icon={<IconSearch size={20} />} onClick={() => window.dispatchEvent(new Event(PALETTE_EVENT))} className="size-11" />
      {/* The ••• trigger belongs to PageMenu; the slot sizes it to the bar's 44px. */}
      <div id={PAGE_BAR_ID} className="flex shrink-0 items-center empty:hidden [&>button]:size-11" />
    </header>
  );
}

function BottomBar({ guest }: { guest: boolean }) {
  const t = useTranslations("shell.nav");
  const pathname = usePathname();
  const [more, setMore] = useState(false);
  const items = guest ? [APPS[0], APPS[1]] : [MY_DAY, APPS[0], APPS[1]];
  return (
    <nav
      aria-label={t("main")}
      data-bottom-bar
      className="fixed inset-x-0 bottom-0 z-30 flex border-t border-line bg-[color-mix(in_oklch,var(--sb-bg)_82%,transparent)] px-2 pb-[env(safe-area-inset-bottom)] backdrop-blur-xl backdrop-saturate-150 min-[768px]:hidden"
    >
      {items.map((item) => {
        const active = isActive(pathname, item.href);
        const Icon = item.icon;
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? "page" : undefined}
            className="press flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 text-xs font-medium [--press-scale:0.94]"
          >
            <span className={cx("relative flex h-7 w-12 items-center justify-center rounded-full transition-colors", active ? "text-accent-text" : "text-ink-3")}>
              {/* The active pill glides between tabs. */}
              {active ? <motion.span layoutId="bottom-bar-pill" transition={springs.layout} aria-hidden className="absolute inset-0 rounded-full bg-accent-soft" /> : null}
              <Icon size={19} className="relative" />
            </span>
            <span className={active ? "text-ink" : "text-ink-3"}>
              {t(item.label)}
            </span>
          </Link>
        );
      })}
      <button
        type="button"
        onClick={() => setMore(true)}
        data-tour="settings"
        className="press flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 text-xs font-medium text-ink-3 [--press-scale:0.94]"
      >
        <span className="flex h-7 w-12 items-center justify-center rounded-full">
          <IconMore size={19} />
        </span>
        {t("more")}
      </button>
      <Sheet open={more} onOpenChange={setMore} title={t("more")}>
        <nav aria-label={t("more")} className="flex flex-col gap-1">
          {[CAPTURE, ...(guest ? [] : [APPS[2]]), INBOX, TEMPLATES, TRASH, SETTINGS].map((item) => {
            const Icon = item.icon;
            return (
              <Link
                key={item.href}
                href={item.href}
                data-tour={item === INBOX ? "inbox" : undefined}
                onClick={() => setMore(false)}
                className="press flex h-12 items-center gap-3 rounded-sm px-3 text-base text-ink [--press-scale:0.98] active:bg-active"
              >
                <Icon size={19} className="text-ink-3" />
                {t(item.label)}
              </Link>
            );
          })}
        </nav>
      </Sheet>
    </nav>
  );
}

export function Shell({
  googleConnect = null,
  sidebar,
  recent,
  sections: savedSections,
  workspaceName,
  userName,
  account,
  children,
}: {
  googleConnect?: "connect" | "reconnect" | null;
  sidebar: Sidebar;
  recent: RecentItem[];
  sections: SectionPrefs;
  workspaceName: string;
  userName: string;
  account: Account;
  children: ReactNode;
}) {
  const t = useTranslations("shell.sidebar");
  useEffect(startScrollFadeFallback, []);
  const { drawer } = useSidebarState();
  const [sections, setSections] = useState(savedSections);
  const changeSections = (next: SectionPrefs) => {
    setSections(next);
    void saveSidebarSections(next).catch(() => alert(t("saveFailed")));
  };
  return (
    <ClientShellContext.Provider value={Boolean(sidebar.client)}>
    <TreeProvider sidebar={sidebar}>
      <DndProvider>
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:bg-canvas focus:px-3 focus:py-2 focus:text-base"
      >
        {t("skip")}
      </a>
      <div className="app-frame min-h-dvh min-[768px]:grid min-[768px]:grid-cols-[64px_minmax(0,1fr)] min-[1180px]:grid-cols-[240px_minmax(0,1fr)]">
        <SidebarPanel
          googleConnect={googleConnect}
          sidebar={sidebar}
          recent={recent}
          sections={sections}
          workspaceName={workspaceName}
          userName={userName}
          account={account}
        />
        <div className="flex min-w-0 flex-col" inert={drawer || undefined}>
          <TopBar />
          <main
            id="main"
            className="@container mx-auto w-full max-w-[1244px] has-[[data-page-width=full]]:max-w-none px-4 pt-6 pb-[calc(96px+env(safe-area-inset-bottom))] min-[768px]:px-5 min-[768px]:pt-10 min-[768px]:pb-12 min-[1180px]:px-8"
          >
            {children}
          </main>
        </div>
      </div>
      {sidebar.client ? null : (
        <div inert={drawer || undefined}>
          <BottomBar guest={sidebar.guest} />
        </div>
      )}
      <SidebarControls />
      <CustomizeSidebar sections={sections} onChange={changeSections} />
      <CommandPalette />
      <UnreadTitle />
      {sidebar.client ? null : <ShareRowPrompt />}
      </DndProvider>
    </TreeProvider>
    </ClientShellContext.Provider>
  );
}
