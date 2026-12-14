"use client";

/*
 * The signed-in frame, laid out like Reckon's AppFrame (Reckon DESIGN.md §10):
 * phone < 768 bottom bar, rail 768–1179 (64 px, icons only), full >= 1180 (240 px with the page tree).
 */
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useMemo, useOptimistic, useState, useTransition, type ReactNode } from "react";
import { useDndMonitor } from "@dnd-kit/core";
import { SortableContext, arrayMove, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { createTeamspace, moveTeamspace } from "@/server/actions";
import { DndProvider, type DragData } from "@/components/dnd/DndProvider";
import { sortDrop } from "@/lib/dnd";
import type { Sidebar } from "@/server/pages";
import { Button, IconButton } from "@/components/ui/Button";
import { Dialog, Sheet } from "@/components/ui/Dialog";
import { Field, Input } from "@/components/ui/Input";
import { Logo, LogoMark } from "@/components/ui/Logo";
import { Tooltip } from "@/components/ui/Tooltip";
import { cx } from "@/components/ui/cx";
import { IconPicker, type IconValue } from "@/components/ui/IconPicker";
import { TeamspaceIcon } from "@/components/ui/TeamspaceIcon";
import {
  IconCalendar,
  IconInbox,
  IconMeetings,
  IconMore,
  IconMyDay,
  IconPage,
  IconPlus,
  IconTemplate,
  IconTrash,
  IconGear,
  IconUsers,
  IconWorkspace,
} from "@/components/ui/icons";
import { byPosition } from "@/lib/tree";
import { startScrollFadeFallback } from "@/lib/scroll-fade";
import { ExpansionProvider, HomeSection, TreeProvider } from "./PageTree";
import { TrashDrop } from "./TrashDrop";
import { SIDEBAR_ID, SidebarControls, SidebarResizer, SidebarToggle } from "./SidebarCollapse";
import { SidebarPeople } from "@/components/people/SidebarPeople";
import { CommandPalette } from "./CommandPalette";

type NavItem = {
  href: string;
  label: string;
  icon: (p: { size?: number; className?: string }) => ReactNode;
};

/** The apps, shown side by side at the top of the sidebar (Notion-style switcher). */
const APPS: NavItem[] = [
  { href: "/", label: "Workspace", icon: IconWorkspace },
  { href: "/meetings", label: "Meetings", icon: IconMeetings },
  { href: "/calendar", label: "Calendar", icon: IconCalendar },
];
const INBOX: NavItem = { href: "/inbox", label: "Inbox", icon: IconInbox };
const MY_DAY: NavItem = { href: "/my-day", label: "My day", icon: IconMyDay };
const TEMPLATES: NavItem = { href: "/templates", label: "Templates", icon: IconTemplate };
const TRASH: NavItem = { href: "/trash", label: "Trash", icon: IconTrash };
const PEOPLE: NavItem = { href: "/people", label: "People", icon: IconUsers };
const SETTINGS: NavItem = { href: "/settings", label: "Settings", icon: IconGear };
const CAPTURE: NavItem = { href: "/capture", label: "Quick capture", icon: IconPlus };

const isActive = (pathname: string, href: string) =>
  href === "/"
    ? pathname === "/" || pathname.startsWith("/p/") || pathname.startsWith("/t/")
    : pathname === href || pathname.startsWith(`${href}/`);

function SidebarLink({ item, className }: { item: NavItem; className?: string }) {
  const active = isActive(usePathname(), item.href);
  const Icon = item.icon;
  return (
    <Tooltip content={item.label} side="right">
      <Link
        href={item.href}
        aria-current={active ? "page" : undefined}
        className={cx(
          "flex h-9 items-center justify-center gap-3 px-2.5 text-base min-[1180px]:h-7 min-[1180px]:justify-start",
          active ? "font-semibold text-ink" : "text-ink-2 hover:text-ink",
          className,
        )}
      >
        <Icon size={18} className={active ? "text-accent" : undefined} />
        <span className="sr-only min-[1180px]:not-sr-only">{item.label}</span>
      </Link>
    </Tooltip>
  );
}

/** Full sidebar only: the three apps in one row, icon over label; the active one is ink and 600, no underline. */
function AppTabs() {
  const pathname = usePathname();
  return (
    <nav aria-label="Apps" className="hidden grid-cols-3 min-[1180px]:grid">
      {APPS.map((item) => {
        const active = isActive(pathname, item.href);
        const Icon = item.icon;
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? "page" : undefined}
            className={cx(
              "flex h-14 flex-col items-center justify-center gap-1 text-xs transition-colors",
              active ? "font-semibold text-ink" : "text-ink-2 hover:text-ink",
            )}
          >
            <Icon size={18} className={active ? "text-accent" : undefined} />
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}

export function NewTeamspace({ trigger }: { trigger?: ReactNode }) {
  const router = useRouter();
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
            label="New teamspace"
            icon={<IconPlus size={14} />}
            size="sm"
          />
        )
      }
      title="New teamspace"
      footer={
        <>
          <Button variant="ghost" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button variant="primary" onClick={submit} disabled={pending}>
            Create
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
        <Field label="Name" error={error}>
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
              Icon{" "}
              <span className="text-xs font-normal text-ink-3">Optional</span>
            </>
          }
        >
          {(p) => (
            <IconPicker
              value={icon}
              onChange={setIcon}
              trigger={
                <button {...p} type="button" aria-label="Choose icon" className="grid size-10 place-items-center rounded-md border border-line-input text-ink-3 hover:border-ink-3">
                  <TeamspaceIcon emoji={icon.emoji} url={icon.url} size={24} fallback={<IconPlus size={16} />} />
                </button>
              }
            />
          )}
        </Field>
        <fieldset className="flex flex-col gap-1.5">
          <legend className="mb-1.5 text-sm font-medium text-ink-2">
            Access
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
                className="accent-[var(--ink)]"
              />
              {v === "open" ? "Open" : v === "closed" ? "Closed" : "Private"}
            </label>
          ))}
        </fieldset>
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

/** The page trees: Favorites, every teamspace, then My pages (the sidebar). */
export function WorkspaceTree({
  sidebar,
  inSidebar = false,
}: {
  sidebar: Sidebar;
  inSidebar?: boolean;
}) {
  const storageKey = inSidebar ? "pbs.sidebar.expanded" : "pbs.workspace.expanded";
  return (
    <ExpansionProvider storageKey={storageKey} followActive={inSidebar}>
      <div className="flex flex-col gap-4">
        {sidebar.favorites.length ? (
          <div className="flex flex-col">
            <p className="flex h-7 items-center px-2.5 text-sm text-ink-3">
              Favorites
            </p>
            {[...sidebar.favorites].sort(byPosition).map((f) => (
              <Link
                key={f.id}
                href={`/p/${f.id}`}
                className="flex h-7 items-center gap-2 pr-2.5 pl-8 text-base text-ink-2 hover:text-ink"
              >
                <span className="w-4 shrink-0 text-center text-sm">
                  {f.iconEmoji ?? (
                    <IconPage size={15} className="inline text-ink-3" />
                  )}
                </span>
                <span className="truncate">{f.title || "Untitled"}</span>
              </Link>
            ))}
          </div>
        ) : null}
        <div className="flex flex-col gap-2">
          <div className="flex h-7 items-center px-2.5 text-sm text-ink-3">
            <span className="flex-1">Teamspaces</span>
            <NewTeamspace />
          </div>
          <TeamspaceSections teamspaces={sidebar.teamspaces} scope={storageKey} sortable={inSidebar} />
        </div>
        <HomeSection label="My pages" teamspaceId={null} />
        {/* 7.6: pages shared with me from teamspaces I'm not in, or from someone's My pages. */}
        {sidebar.shared.length ? (
          <div className="flex flex-col">
            <p className="flex h-8 items-center px-2.5 text-sm text-ink-3">Shared with me</p>
            {[...sidebar.shared].sort((a, b) => a.title.localeCompare(b.title)).map((p) => (
              <Link key={p.id} href={`/p/${p.id}`} className="flex h-8 items-center gap-2 px-2.5 pl-[34px] text-base text-ink-2 hover:text-ink">
                <span className="w-4 shrink-0 text-center text-sm">{p.iconEmoji ?? <IconPage size={15} className="inline text-ink-3" />}</span>
                <span className="truncate">{p.title || "Untitled"}</span>
              </Link>
            ))}
          </div>
        ) : null}
      </div>
    </ExpansionProvider>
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
            icon={t.iconEmoji || t.iconUrl ? <TeamspaceIcon emoji={t.iconEmoji} url={t.iconUrl} /> : null}
            href={`/t/${t.id}`}
            teamspaceId={t.id}
            showProgress={t.showProgress}
          />
        ) : null;
      })}
    </SortableContext>
  );
}

function SidebarPanel({
  sidebar,
  workspaceName,
  userName,
}: {
  sidebar: Sidebar;
  workspaceName: string;
  userName: string;
}) {
  return (
    <aside
      id={SIDEBAR_ID}
      aria-label="Primary"
      className="sticky top-0 hidden h-dvh flex-col gap-4 border-r border-line px-3 py-4 min-[768px]:flex"
    >
      <SidebarResizer />
      <div className="flex flex-col gap-3">
        <div className="flex flex-col items-center gap-2 min-[1180px]:flex-row">
        <Link
          href="/"
          aria-label="PBS, workspace"
          className="flex h-8 items-center justify-center px-1 min-[1180px]:flex-1 min-[1180px]:justify-start"
        >
          <span className="min-[1180px]:hidden">
            <LogoMark />
          </span>
          <span className="hidden min-[1180px]:inline-flex">
            <Logo />
          </span>
        </Link>
        <SidebarToggle />
        </div>
        <p
          className="hidden truncate px-2.5 text-sm text-ink-2 min-[1180px]:block"
          title={workspaceName}
        >
          {workspaceName}
        </p>
      </div>
      <AppTabs />
      <nav aria-label="Main" className="flex flex-col gap-0.5">
        {/* Rail (768–1179): no room for a row, so the apps stack as icons. */}
        {APPS.map((item) => (
          <span key={item.href} className="min-[1180px]:hidden">
            <SidebarLink item={item} />
          </span>
        ))}
        <SidebarLink item={MY_DAY} />
        <SidebarLink item={INBOX} />
      </nav>
      <div className="-mx-1 hidden min-h-0 flex-1 overflow-y-auto px-1 min-[1180px]:block">
        <WorkspaceTree sidebar={sidebar} inSidebar />
        <div className="mt-4">
          <SidebarPeople people={sidebar.people} teamspaces={[...sidebar.teamspaces].sort(byPosition)} />
        </div>
      </div>
      <div className="mt-auto flex flex-col gap-0.5 min-[1180px]:mt-0">
        {/* Full sidebar: People is the expandable row above (link + draggable list); the rail keeps the plain link. */}
        <span className="min-[1180px]:hidden">
          <SidebarLink item={PEOPLE} />
        </span>
        <div className="flex flex-col gap-0.5 min-[1180px]:flex-row min-[1180px]:items-center min-[1180px]:justify-between min-[1180px]:gap-1">
          <div className="min-w-0 min-[1180px]:flex-1">
            <TrashDrop>
              <SidebarLink item={TRASH} className="min-[1180px]:gap-2 min-[1180px]:pr-2" />
            </TrashDrop>
          </div>
          <div className="min-w-0 shrink-0">
            <SidebarLink item={TEMPLATES} className="min-[1180px]:gap-2 min-[1180px]:px-2" />
          </div>
        </div>
        <SidebarLink item={SETTINGS} />
        <p className="hidden truncate px-2.5 pt-2 text-sm text-ink-3 min-[1180px]:block">
          {userName}
        </p>
      </div>
    </aside>
  );
}

function BottomBar() {
  const pathname = usePathname();
  const [more, setMore] = useState(false);
  const items = [MY_DAY, APPS[0], APPS[1]];
  return (
    <nav
      aria-label="Main"
      className="fixed inset-x-0 bottom-0 z-30 flex border-t border-line bg-canvas px-2 pb-[env(safe-area-inset-bottom)] min-[768px]:hidden"
    >
      {items.map((item) => {
        const active = isActive(pathname, item.href);
        const Icon = item.icon;
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? "page" : undefined}
            className="flex min-h-14 flex-1 flex-col items-center justify-center gap-1 text-xs font-semibold"
          >
            <span
              className={cx(
                "flex h-7 w-12 items-center justify-center",
                active ? "text-accent" : "text-ink-2",
              )}
            >
              <Icon size={19} />
            </span>
            <span className={active ? "text-ink" : "text-ink-2"}>
              {item.label}
            </span>
          </Link>
        );
      })}
      <button
        type="button"
        onClick={() => setMore(true)}
        className="flex min-h-14 flex-1 flex-col items-center justify-center gap-1 text-xs font-semibold text-ink-2"
      >
        <span className="flex h-7 w-12 items-center justify-center">
          <IconMore size={19} />
        </span>
        More
      </button>
      <Sheet open={more} onOpenChange={setMore} title="More">
        <nav aria-label="More" className="flex flex-col gap-1">
          {[CAPTURE, APPS[2], INBOX, PEOPLE, TEMPLATES, TRASH, SETTINGS].map((item) => {
            const Icon = item.icon;
            return (
              <Link
                key={item.href}
                href={item.href}
                onClick={() => setMore(false)}
                className="flex h-12 items-center gap-3 px-3 text-base text-ink"
              >
                <Icon size={19} className="text-ink-2" />
                {item.label}
              </Link>
            );
          })}
        </nav>
      </Sheet>
    </nav>
  );
}

export function Shell({
  sidebar,
  workspaceName,
  userName,
  children,
}: {
  sidebar: Sidebar;
  workspaceName: string;
  userName: string;
  children: ReactNode;
}) {
  useEffect(startScrollFadeFallback, []);
  return (
    <TreeProvider sidebar={sidebar}>
      <DndProvider>
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:bg-canvas focus:px-3 focus:py-2 focus:text-base"
      >
        Skip to content
      </a>
      <div className="app-frame min-h-dvh min-[768px]:grid min-[768px]:grid-cols-[64px_minmax(0,1fr)] min-[1180px]:grid-cols-[240px_minmax(0,1fr)]">
        <SidebarPanel
          sidebar={sidebar}
          workspaceName={workspaceName}
          userName={userName}
        />
        <div className="flex min-w-0 flex-col">
          <header className="sticky top-0 z-30 flex h-14 items-center border-b border-line bg-canvas px-4 min-[768px]:hidden">
            <Link href="/" aria-label="PBS, workspace">
              <Logo />
            </Link>
          </header>
          <main
            id="main"
            className="@container mx-auto w-full max-w-[1244px] px-4 pt-6 pb-[calc(96px+env(safe-area-inset-bottom))] min-[768px]:px-5 min-[768px]:pt-10 min-[768px]:pb-12 min-[1180px]:px-8"
          >
            {children}
          </main>
        </div>
      </div>
      <BottomBar />
      <SidebarControls />
      <CommandPalette />
      </DndProvider>
    </TreeProvider>
  );
}
