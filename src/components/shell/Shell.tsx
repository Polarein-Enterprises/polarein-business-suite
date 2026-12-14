"use client";

/*
 * The signed-in frame, laid out like Reckon's AppFrame (Reckon DESIGN.md §10):
 * phone < 768 bottom bar, rail 768–1179 (64 px, icons only), full >= 1180 (240 px with the page tree).
 */
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState, useTransition, type ReactNode } from "react";
import { createTeamspace } from "@/server/actions";
import type { Sidebar } from "@/server/pages";
import { Button, IconButton } from "@/components/ui/Button";
import { Dialog, Sheet } from "@/components/ui/Dialog";
import { Field, Input } from "@/components/ui/Input";
import { Logo, LogoMark } from "@/components/ui/Logo";
import { Tooltip } from "@/components/ui/Tooltip";
import { cx } from "@/components/ui/cx";
import {
  IconCalendar,
  IconInbox,
  IconMeetings,
  IconMore,
  IconMyDay,
  IconPage,
  IconPlus,
  IconTrash,
  IconUsers,
  IconWorkspace,
} from "@/components/ui/icons";
import { byPosition } from "@/lib/tree";
import {
  ExpansionProvider,
  HomeSection,
  TreeProvider,
  useTrees,
} from "./PageTree";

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
const TRASH: NavItem = { href: "/trash", label: "Trash", icon: IconTrash };
const PEOPLE: NavItem = { href: "/people", label: "People", icon: IconUsers };

const isActive = (pathname: string, href: string) =>
  href === "/"
    ? pathname === "/" || pathname.startsWith("/p/") || pathname.startsWith("/t/")
    : pathname === href || pathname.startsWith(`${href}/`);

function SidebarLink({ item }: { item: NavItem }) {
  const active = isActive(usePathname(), item.href);
  const Icon = item.icon;
  return (
    <Tooltip content={item.label} side="right">
      <Link
        href={item.href}
        aria-current={active ? "page" : undefined}
        className={cx(
          "flex h-9 items-center justify-center gap-3 px-2.5 text-base transition-colors min-[1180px]:justify-start",
          active ? "font-semibold text-ink" : "text-ink-2 hover:text-ink",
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
  const [icon, setIcon] = useState("");
  const [visibility, setVisibility] = useState<"open" | "closed" | "private">(
    "open",
  );
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const submit = () =>
    start(async () => {
      const r = await createTeamspace({
        name,
        iconEmoji: icon.trim() || null,
        visibility,
      });
      if (!r.ok) return setError(r.error);
      setOpen(false);
      setName("");
      setIcon("");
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
            <Input
              {...p}
              value={icon}
              onChange={(e) => setIcon(e.target.value)}
              maxLength={16}
              placeholder="🏢"
              className="w-20"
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

/** The page trees: Favorites, every teamspace, then My pages. Used in the sidebar and on the Workspace page. */
export function WorkspaceTree({
  sidebar,
  inSidebar = false,
}: {
  sidebar: Sidebar;
  inSidebar?: boolean;
}) {
  const trees = useTrees(sidebar);
  return (
    <ExpansionProvider
      storageKey={inSidebar ? "pbs.sidebar.expanded" : "pbs.workspace.expanded"}
      followActive={inSidebar}
    >
      <div className="flex flex-col gap-4">
        {sidebar.favorites.length ? (
          <div className="flex flex-col">
            <p className="flex h-8 items-center px-2.5 text-sm text-ink-3">
              Favorites
            </p>
            {[...sidebar.favorites].sort(byPosition).map((f) => (
              <Link
                key={f.id}
                href={`/p/${f.id}`}
                className="flex h-8 items-center gap-2 px-2.5 pl-[34px] text-base text-ink-2 hover:text-ink"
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
          <div className="flex h-8 items-center px-2.5 text-sm text-ink-3">
            <span className="flex-1">Teamspaces</span>
            <NewTeamspace />
          </div>
          {[...sidebar.teamspaces].sort(byPosition).map((t) => (
            <HomeSection
              key={t.id}
              label={t.name}
              icon={t.iconEmoji}
              href={`/t/${t.id}`}
              teamspaceId={t.id}
              roots={trees.get(`ts:${t.id}`) ?? []}
            />
          ))}
        </div>
        <HomeSection
          label="My pages"
          teamspaceId={null}
          roots={trees.get("mine") ?? []}
        />
      </div>
    </ExpansionProvider>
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
      aria-label="Primary"
      className="sticky top-0 hidden h-dvh flex-col gap-4 border-r border-line px-3 py-4 min-[768px]:flex"
    >
      <div className="flex flex-col gap-3">
        <Link
          href="/"
          aria-label="PBS, workspace"
          className="flex h-8 items-center justify-center px-1 min-[1180px]:justify-start"
        >
          <span className="min-[1180px]:hidden">
            <LogoMark />
          </span>
          <span className="hidden min-[1180px]:inline-flex">
            <Logo />
          </span>
        </Link>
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
      </div>
      <div className="mt-auto flex flex-col gap-0.5 min-[1180px]:mt-0">
        <SidebarLink item={PEOPLE} />
        <SidebarLink item={TRASH} />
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
          {[APPS[2], INBOX, PEOPLE, TRASH].map((item) => {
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
  return (
    <TreeProvider sidebar={sidebar}>
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:bg-canvas focus:px-3 focus:py-2 focus:text-base"
      >
        Skip to content
      </a>
      <div className="min-h-dvh min-[768px]:grid min-[768px]:grid-cols-[64px_minmax(0,1fr)] min-[1180px]:grid-cols-[240px_minmax(0,1fr)]">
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
            className="mx-auto w-full max-w-[1244px] px-4 pt-6 pb-[calc(96px+env(safe-area-inset-bottom))] min-[768px]:px-5 min-[768px]:pt-10 min-[768px]:pb-12 min-[1180px]:px-8"
          >
            {children}
          </main>
        </div>
      </div>
      <BottomBar />
    </TreeProvider>
  );
}
