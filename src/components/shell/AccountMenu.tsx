"use client";
/*
 * The account menu (owner, 15 Dec 2026): the person's name at the foot of the sidebar opens it, above the trigger.
 * Settings, profile, appearance, help, workspaces, templates, trash, install, log out. Radix DropdownMenu gives the
 * keyboard (Enter/Space opens, arrows move, → or hover opens a submenu, Esc closes back to the trigger). Phones
 * (the sidebar is the drawer): the same rows in a bottom sheet, submenus listed inline.
 */
import { DropdownMenu as DM } from "radix-ui";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition, type ReactNode } from "react";
import { signOut, switchWorkspace } from "@/server/auth-actions";
import { updateSettings } from "@/server/settings-actions";
import { CHOICES } from "@/lib/appearance";
import { isMac, SHORTCUTS_EVENT } from "@/lib/shortcuts";
import { Button } from "@/components/ui/Button";
import { Dialog, Sheet } from "@/components/ui/Dialog";
import { Tooltip } from "@/components/ui/Tooltip";
import { cx } from "@/components/ui/cx";
import {
  IconArrowUpRight,
  IconBell,
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconDownload,
  IconGear,
  IconLogOut,
  IconMessage,
  IconPlus,
  IconQuestion,
  IconSun,
  IconTemplate,
  IconTrash,
  IconUser,
  IconUserPlus,
  IconWorkspace,
} from "@/components/ui/icons";
import { setDrawer } from "./SidebarCollapse";
import { CREATE_WORKSPACE_EVENT, type Account } from "./WorkspaceMenu";

type Row = { label: string; icon?: ReactNode; hint?: string; href?: string; newTab?: boolean; checked?: boolean; run?: () => void; sub?: Row[] };
type InstallPrompt = Event & { prompt: () => Promise<void> };

const initials = (name: string) =>
  name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0])
    .join("")
    .toUpperCase() || "?";

function Avatar({ name }: { name: string }) {
  return (
    <span aria-hidden className="grid size-5 shrink-0 place-items-center rounded-full bg-accent-soft text-[9px] font-semibold text-accent">
      {initials(name)}
    </span>
  );
}

function Tile({ name }: { name: string }) {
  return (
    <span aria-hidden className="grid size-5 shrink-0 place-items-center rounded-xs bg-active text-xs font-semibold text-ink-2">
      {(name.trim()[0] ?? "?").toUpperCase()}
    </span>
  );
}

/** Icon · label · the right-hand hint (check, shortcut, submenu chevron or external-link arrow). */
function Body({ r, inSheet }: { r: Row; inSheet?: boolean }) {
  return (
    <>
      {r.icon ? <span className="grid size-5 shrink-0 place-items-center text-ink-2">{r.icon}</span> : null}
      <span className="min-w-0 flex-1 truncate">{r.label}</span>
      {r.checked ? <IconCheck size={16} className="shrink-0 text-accent" /> : r.hint && !inSheet ? <span className="num shrink-0 text-xs text-ink-3">{r.hint}</span> : null}
      {r.sub && !inSheet ? <IconChevronRight size={16} className="shrink-0 text-ink-3" /> : null}
      {r.newTab ? <IconArrowUpRight size={16} className="shrink-0 text-ink-3" /> : null}
    </>
  );
}

const panel = "pop-in z-50 flex flex-col rounded-[14px] border border-line bg-overlay/90 p-1.5 text-ink shadow-md backdrop-blur-xl backdrop-saturate-150";
const row = "flex h-10 cursor-default items-center gap-3 rounded-[8px] px-2.5 text-base text-ink outline-none data-[highlighted]:bg-hover data-[state=open]:bg-hover";

function MenuRow({ r }: { r: Row }) {
  if (r.sub)
    return (
      <DM.Sub>
        <DM.SubTrigger className={row}>
          <Body r={r} />
        </DM.SubTrigger>
        <DM.Portal>
          <DM.SubContent sideOffset={8} alignOffset={-6} collisionPadding={12} className={cx(panel, "w-64")}>
            {r.sub.map((s) => (
              <MenuRow key={s.label} r={s} />
            ))}
          </DM.SubContent>
        </DM.Portal>
      </DM.Sub>
    );
  if (r.checked !== undefined)
    return (
      <DM.CheckboxItem checked={r.checked} onSelect={r.run} className={row}>
        <Body r={r} />
      </DM.CheckboxItem>
    );
  if (r.href)
    return (
      <DM.Item asChild className={row}>
        {r.newTab ? (
          <a href={r.href} target="_blank" rel="noopener noreferrer">
            <Body r={r} />
          </a>
        ) : (
          <Link href={r.href}>
            <Body r={r} />
          </Link>
        )}
      </DM.Item>
    );
  return (
    <DM.Item onSelect={r.run} className={row}>
      <Body r={r} />
    </DM.Item>
  );
}

function SheetRow({ r, done }: { r: Row; done: () => void }) {
  const cls = "press flex h-12 w-full items-center gap-3 rounded-sm px-3 text-left text-base text-ink [--press-scale:0.98] active:bg-active";
  if (r.sub)
    return (
      <div className="flex flex-col">
        <p className="px-3 pt-2 pb-1 text-xs font-medium text-ink-3">{r.label}</p>
        {r.sub.map((s) => (
          <SheetRow key={s.label} r={s} done={done} />
        ))}
      </div>
    );
  if (r.href)
    return r.newTab ? (
      <a href={r.href} target="_blank" rel="noopener noreferrer" onClick={done} className={cls}>
        <Body r={r} inSheet />
      </a>
    ) : (
      <Link href={r.href} onClick={() => (done(), setDrawer(false))} className={cls}>
        <Body r={r} inSheet />
      </Link>
    );
  return (
    <button type="button" onClick={() => (done(), r.run?.())} className={cls}>
      <Body r={r} inSheet />
    </button>
  );
}

/** Get the app: the browser's own install prompt when it offers one (src/app/manifest.ts), else how to install. */
function InstallDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const [prompt, setPrompt] = useState<InstallPrompt | null>(null);
  useEffect(() => {
    const keep = (e: Event) => (e.preventDefault(), setPrompt(e as InstallPrompt));
    window.addEventListener("beforeinstallprompt", keep);
    return () => window.removeEventListener("beforeinstallprompt", keep);
  }, []);
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Install PBS"
      description="Open PBS in its own window, from the Dock, taskbar or home screen."
      footer={
        prompt ? (
          <Button variant="primary" onClick={() => void prompt.prompt().then(() => (setPrompt(null), onOpenChange(false)))}>
            Install
          </Button>
        ) : (
          <Button onClick={() => onOpenChange(false)}>Done</Button>
        )
      }
    >
      {prompt ? null : (
        <ul className="flex flex-col gap-2 text-base text-ink-2">
          <li>
            <span className="font-medium text-ink">Chrome or Edge:</span> the install icon at the right of the address bar, or ⋮ › Cast, save and share › Install page as app.
          </li>
          <li>
            <span className="font-medium text-ink">Safari on Mac:</span> File › Add to Dock.
          </li>
          <li>
            <span className="font-medium text-ink">iPhone or iPad:</span> Share › Add to Home Screen.
          </li>
          <li>
            <span className="font-medium text-ink">Android:</span> ⋮ › Install app (or Add to Home screen).
          </li>
        </ul>
      )}
    </Dialog>
  );
}

export function AccountMenu({ account, userName, workspaceName }: { account: Account; userName: string; workspaceName: string }) {
  const router = useRouter();
  const [, start] = useTransition();
  const [open, setOpen] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [install, setInstall] = useState(false);

  const mac = isMac();
  const theme = typeof document === "undefined" ? undefined : document.documentElement.dataset.theme;
  const bug = account.bugForm ? `/f/${account.bugForm}` : null;
  const after = (p: Promise<{ ok: true } | { ok: false; error: string }>, then?: () => void) =>
    start(async () => {
      const r = await p;
      if (!r.ok) return alert(r.error);
      then?.();
      router.refresh();
    });

  const groups: Row[][] = [
    [
      { label: "Settings", icon: <IconGear size={20} />, hint: mac ? "⌘," : "Ctrl+,", href: "/settings" },
      { label: "Profile", icon: <IconUser size={20} />, href: "/settings#profile" },
      {
        label: "Appearance",
        icon: <IconSun size={20} />,
        sub: CHOICES["ui.theme"].map(([v, label]) => ({
          label: label.replace(/\s*\(.*\)$/, ""),
          checked: (theme ?? "system") === v,
          run: () => (document.documentElement.setAttribute("data-theme", v), after(updateSettings({ "ui.theme": v }))),
        })),
      },
      { label: "Notifications", icon: <IconBell size={20} />, href: "/settings#notifications" },
      {
        label: "Help",
        icon: <IconQuestion size={20} />,
        sub: [
          { label: "Keyboard shortcuts", hint: "?", run: () => window.dispatchEvent(new Event(SHORTCUTS_EVENT)) },
          ...(account.homeId ? [{ label: "What’s new", href: `/p/${account.homeId}` }] : []),
          ...(bug ? [{ label: "Report a bug", href: bug }] : []),
        ],
      },
      ...(bug ? [{ label: "Send feedback", icon: <IconMessage size={20} />, href: bug, newTab: true }] : []),
    ],
    [
      {
        label: "Switch workspace",
        icon: <IconWorkspace size={20} />,
        sub: [
          ...account.workspaces.map((w, i) => ({
            label: w.name,
            icon: <Tile name={w.name} />,
            checked: w.id === account.currentId,
            hint: i < 9 ? `${mac ? "⌘⇧" : "Ctrl+Shift+"}${i + 1}` : undefined,
            run: () => w.id !== account.currentId && after(switchWorkspace(w.id), () => router.push("/")),
          })),
          { label: "Create workspace", icon: <IconPlus size={16} />, run: () => window.dispatchEvent(new Event(CREATE_WORKSPACE_EVENT)) },
        ],
      },
      { label: "Invite teammates", icon: <IconUserPlus size={20} />, href: "/people" },
      { label: "Templates", icon: <IconTemplate size={20} />, href: "/templates" },
      { label: "Trash", icon: <IconTrash size={20} />, href: "/trash" },
      { label: "Get the app", icon: <IconDownload size={20} />, run: () => setInstall(true) },
    ],
    [{ label: "Log out", icon: <IconLogOut size={20} />, run: () => start(() => signOut()) }],
  ];

  return (
    <>
      <DM.Root
        open={open}
        onOpenChange={(o) => {
          // Phones: the sidebar is the drawer, so the menu is a bottom sheet instead.
          if (o && window.matchMedia("(width < 768px)").matches) return setSheet(true);
          setOpen(o);
        }}
      >
        <Tooltip content={userName} side="right">
          <DM.Trigger className="sb-row h-10! w-full rounded-[10px]! outline-none hover:bg-hover focus-visible:outline-2 focus-visible:outline-(--accent-mark) data-[state=open]:bg-hover">
            <span className="sb-ico">
              <Avatar name={userName} />
            </span>
            <span className="sb-label text-left">
              <span className="font-medium text-ink">{userName}</span>
              {workspaceName ? <span className="text-ink-3"> · {workspaceName}</span> : null}
            </span>
            <IconChevronDown size={14} className="sb-label ml-1.5! flex-none! text-ink-4" />
          </DM.Trigger>
        </Tooltip>
        <DM.Portal>
          <DM.Content
            side="top"
            align="start"
            sideOffset={6}
            collisionPadding={12}
            className={cx(panel, "w-(--radix-dropdown-menu-trigger-width) max-w-[calc(100vw-24px)] min-w-[260px]")}
          >
            <p className="truncate px-2.5 pt-1.5 pb-2 text-xs text-ink-3" title={account.email}>
              {account.email}
            </p>
            {groups.map((g, i) => (
              <DM.Group key={i}>
                {i ? <DM.Separator className="-mx-1.5 my-1.5 h-px bg-line" /> : null}
                {g.map((r) => (
                  <MenuRow key={r.label} r={r} />
                ))}
              </DM.Group>
            ))}
          </DM.Content>
        </DM.Portal>
      </DM.Root>
      <Sheet open={sheet} onOpenChange={setSheet} title={userName} description={account.email}>
        <nav aria-label="Account" className="flex flex-col">
          {groups.map((g, i) => (
            <div key={i} className={cx("flex flex-col", i && "mt-2 border-t border-line pt-2")}>
              {g.map((r) => (
                <SheetRow key={r.label} r={r} done={() => setSheet(false)} />
              ))}
            </div>
          ))}
        </nav>
      </Sheet>
      <InstallDialog open={install} onOpenChange={setInstall} />
    </>
  );
}
