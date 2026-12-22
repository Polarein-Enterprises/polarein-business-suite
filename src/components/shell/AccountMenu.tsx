"use client";
/*
 * The account menu (owner, 15 Dec 2026): the person's name at the foot of the sidebar opens it, above the trigger.
 * Settings, profile, appearance, help, organisations, invite, templates, trash, log out (guests: no invite or templates). Radix DropdownMenu gives the
 * keyboard (Enter/Space opens, arrows move, → or hover opens a submenu, Esc closes back to the trigger). Phones
 * (the sidebar is the drawer): the same rows in a bottom sheet, submenus listed inline.
 */
import { DropdownMenu as DM } from "radix-ui";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState, useTransition, type ReactNode } from "react";
import { clearForSignOut } from "@/components/meetings/live/safety-store";
import { signOut } from "@/server/auth-actions";
import { updateSettings } from "@/server/settings-actions";
import { CHOICES } from "@/lib/appearance";
import { isMac, SHORTCUTS_EVENT } from "@/lib/shortcuts";
import { CUSTOMIZE_SIDEBAR_EVENT } from "@/lib/sidebar-prefs";
import { Sheet } from "@/components/ui/Dialog";
import { Tooltip } from "@/components/ui/Tooltip";
import { cx } from "@/components/ui/cx";
import {
  IconArrowUpRight,
  IconBell,
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconGear,
  IconLogOut,
  IconMessage,
  IconQuestion,
  IconSliders,
  IconSun,
  IconTemplate,
  IconTrash,
  IconUser,
} from "@/components/ui/icons";
import { setDrawer } from "./SidebarCollapse";
import type { Account } from "./WorkspaceMenu";
import { Avatar } from "@/components/ui/Avatar";

type Row = { label: string; icon?: ReactNode; hint?: string; href?: string; newTab?: boolean; checked?: boolean; run?: () => void; sub?: Row[] };

/** Icon · label · the right-hand hint (check, shortcut, submenu chevron or external-link arrow). */
function Body({ r, inSheet }: { r: Row; inSheet?: boolean }) {
  return (
    <>
      {r.icon ? <span className="grid size-5 shrink-0 place-items-center text-ink-2">{r.icon}</span> : null}
      <span className="min-w-0 flex-1 truncate">{r.label}</span>
      {r.checked ? <IconCheck size={16} className="shrink-0 text-accent-text" /> : r.hint && !inSheet ? <span className="num shrink-0 text-xs text-ink-3">{r.hint}</span> : null}
      {r.sub && !inSheet ? <IconChevronRight size={16} className="shrink-0 text-ink-3" /> : null}
      {r.newTab ? <IconArrowUpRight size={16} className="shrink-0 text-ink-3" /> : null}
    </>
  );
}

const panel = "pop-in z-50 flex flex-col rounded-md border border-line bg-overlay/90 p-1.5 text-ink shadow-md backdrop-blur-xl backdrop-saturate-150";
const row = "flex h-10 cursor-default items-center gap-3 rounded-sm px-2.5 text-base text-ink outline-none data-[highlighted]:bg-hover data-[state=open]:bg-hover";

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

export function AccountMenu({ account, userName, workspaceName }: { account: Account; userName: string; workspaceName: string }) {
  const router = useRouter();
  const t = useTranslations("shell.account");
  const themes = useTranslations("settings.choices.ui.theme");
  const [, start] = useTransition();
  const [open, setOpen] = useState(false);
  const [sheet, setSheet] = useState(false);

  const mac = isMac();
  const theme = typeof document === "undefined" ? undefined : document.documentElement.dataset.theme;
  const bug = account.bugForm ? `/f/${account.bugForm}` : null;
  const guest = account.role === "guest";
  const after = (p: Promise<{ ok: true } | { ok: false; error: string }>, then?: () => void) =>
    start(async () => {
      const r = await p;
      if (!r.ok) return alert(r.error);
      then?.();
      router.refresh();
    });

  const groups: Row[][] = [
    [
      { label: t("settings"), icon: <IconGear size={20} />, hint: mac ? "⌘," : "Ctrl+,", href: "/settings" },
      { label: t("profile"), icon: <IconUser size={20} />, href: "/settings/account" },
      {
        label: t("appearance"),
        icon: <IconSun size={20} />,
        sub: CHOICES["ui.theme"].map(([v]) => ({
          label: themes(v).replace(/\s*\(.*\)$/, ""),
          checked: (theme ?? "system") === v,
          run: () => (document.documentElement.setAttribute("data-theme", v), after(updateSettings({ "ui.theme": v }))),
        })),
      },
      { label: t("notifications"), icon: <IconBell size={20} />, href: "/settings/notifications" },
      { label: t("customizeSidebar"), icon: <IconSliders size={20} />, run: () => window.dispatchEvent(new Event(CUSTOMIZE_SIDEBAR_EVENT)) },
      {
        label: t("help"),
        icon: <IconQuestion size={20} />,
        sub: [
          { label: t("shortcuts"), hint: isMac() ? "⌘/" : "Ctrl+/", run: () => window.dispatchEvent(new Event(SHORTCUTS_EVENT)) },
          ...(account.homeId ? [{ label: t("whatsNew"), href: `/p/${account.homeId}` }] : []),
        ],
      },
      ...(bug ? [{ label: t("sendFeedback"), icon: <IconMessage size={20} />, href: bug, newTab: true }] : []),
    ],
    [
      ...(guest ? [] : [{ label: t("templates"), icon: <IconTemplate size={20} />, href: "/templates" }]),
      { label: t("trash"), icon: <IconTrash size={20} />, href: "/trash" },
    ],
    [{ label: t("logOut"), icon: <IconLogOut size={20} />, run: () => void clearForSignOut().catch(() => 0).then((unsent) => (!unsent || window.confirm(t("unsentAudio"))) && start(() => signOut())) }],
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
          <DM.Trigger data-tour="settings" className="sb-row h-10! w-full rounded-sm! pr-4 outline-none hover:bg-hover focus-visible:outline-2 focus-visible:outline-(--accent-mark) data-[state=open]:bg-hover">
            <span className="sb-ico">
              <Avatar name={userName} size="xs" />
            </span>
            <span className="sb-label text-left">
              <span className="font-medium text-ink">{userName}</span>
              {workspaceName ? <span className="text-ink-3"> · {workspaceName}</span> : null}
            </span>
            <IconChevronDown size={16} className="sb-label ml-2! flex-none! text-ink-4" />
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
        <nav aria-label={t("account")} className="flex flex-col">
          {groups.map((g, i) => (
            <div key={i} className={cx("flex flex-col", i && "mt-2 border-t border-line pt-2")}>
              {g.map((r) => (
                <SheetRow key={r.label} r={r} done={() => setSheet(false)} />
              ))}
            </div>
          ))}
        </nav>
      </Sheet>
    </>
  );
}
