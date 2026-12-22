"use client";
/*
 * Notion-style organisation switcher (docs/org-settings-spec.md §3.1): the organisation's name at the top of the
 * sidebar opens a menu with a header card (mark, name, members; Settings and Invite members), the signed-in email,
 * each of its organisations (member count, a check on the current one, "Deletes {date}" while pending deletion),
 * Create organisation and Log out. Switching sets pbs_ws (src/server/auth-actions.ts) and lands on that
 * organisation's Home. Cmd/Ctrl+Shift+1…9 switch to the nth one. (In code an organisation is a workspace.)
 */
import { DropdownMenu as DM } from "radix-ui";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useState, useTransition } from "react";
import { createWorkspace, switchWorkspace } from "@/server/auth-actions";
import { canManageOrg, type OrgRole } from "@/lib/org";
import { formatNumber } from "@/lib/format";
import { useUserLocale } from "@/i18n/user-locale";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Input";
import { Kbd } from "@/components/ui/Kbd";
import { TeamspaceIcon } from "@/components/ui/TeamspaceIcon";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconCheck, IconChevronDown, IconGear, IconPlus, IconUserPlus } from "@/components/ui/icons";
import { itemClass, menuClass } from "@/components/database/AddMenu";

export type Account = {
  email: string;
  currentId: string;
  /** My role in the current organisation (the effective one under View as). */
  role: OrgRole;
  /** Invite members is allowed for me here (Security ▸ Who can invite); the invite entries are hidden otherwise. */
  canInvite: boolean;
  /** Create organisation is allowed for me (Security ▸ Who can create new organisations, all my organisations; computed once in the app layout). createWorkspace enforces it. */
  canCreateOrg: boolean;
  /**
   * logoUrl / icon: the organisation's mark (Settings ▸ Organisation ▸ General); its initial when neither is set.
   * deletesOn: set while it's pending deletion (only its owners still see it), e.g. "22 December 2026".
   */
  workspaces: { id: string; name: string; members: number; logoUrl?: string; icon?: string; deletesOn?: string }[];
  /** The PBS Bugs "Report a bug" form's token, when this workspace has it (the account menu's Report a bug / Send feedback). */
  bugForm: string | null;
  /** The "PBS — Home" page (the account menu's What's new). */
  homeId: string | null;
};
/** Opens the Create organisation dialog from elsewhere (the account menu's Switch organisation submenu). */
export const CREATE_WORKSPACE_EVENT = "pbs:create-workspace";
/** Opens the invite dialog, wherever it's mounted. */
export const INVITE_EVENT = "pbs:invite";
export const openInvite = () => window.dispatchEvent(new CustomEvent(INVITE_EVENT));

const smallButton =
  "flex h-7 cursor-default items-center gap-1.5 rounded-sm border border-line-strong px-2.5 text-sm text-ink-2 outline-none data-[highlighted]:bg-hover data-[highlighted]:text-ink";

/** An organisation's logo, else its icon, else its initial. */
export function OrgMark({ name, logoUrl, icon, size = 20 }: { name: string; logoUrl?: string; icon?: string; size?: number }) {
  const initial = (
    <span aria-hidden style={{ width: size, height: size, fontSize: size > 24 ? Math.round(size * 0.45) : undefined }} className="grid shrink-0 place-items-center rounded-xs bg-active text-xs font-semibold text-ink-2">
      {(name.trim()[0] ?? "?").toUpperCase()}
    </span>
  );
  return <TeamspaceIcon emoji={icon} url={logoUrl} size={size} fallback={initial} />;
}

export function WorkspaceMenu({ account, workspaceName }: { account: Account; workspaceName: string }) {
  const router = useRouter();
  const t = useTranslations("shell.workspaceMenu");
  const loc = useUserLocale();
  const memberCount = (n: number) => t("members", { count: n, formatted: formatNumber(n, loc, "en-IN") });
  const [pending, start] = useTransition();
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const go = (id: string) => {
    if (id === account.currentId) return;
    start(async () => {
      const r = await switchWorkspace(id);
      if (!r.ok) return setError(r.error);
      router.push("/");
      router.refresh();
    });
  };

  useEffect(() => {
    const create = () => account.canCreateOrg && setCreating(true);
    window.addEventListener(CREATE_WORKSPACE_EVENT, create);
    return () => window.removeEventListener(CREATE_WORKSPACE_EVENT, create);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || !e.shiftKey) return;
      const n = Number(e.code.replace("Digit", ""));
      const ws = Number.isInteger(n) && n >= 1 ? account.workspaces[n - 1] : undefined;
      if (!ws) return;
      e.preventDefault();
      go(ws.id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const current = account.workspaces.find((w) => w.id === account.currentId);
  const mod = typeof navigator !== "undefined" && /Mac|iP/.test(navigator.platform) ? "⌘⇧" : "Ctrl+Shift+";
  return (
    <>
      <DM.Root>
        {/* The rail shows only the mark; the tooltip names it. */}
        <Tooltip content={workspaceName} side="right">
          <DM.Trigger className="sb-row h-8! flex-1 pr-4 text-ink! outline-none hover:bg-hover data-[state=open]:bg-hover" aria-label={t("switch", { name: workspaceName })} aria-busy={pending || undefined}>
            <span className="sb-ico">
              <OrgMark name={workspaceName} logoUrl={current?.logoUrl} icon={current?.icon} />
            </span>
            <span className="sb-label font-semibold">{workspaceName}</span>
            <IconChevronDown size={16} className="sb-label ml-auto shrink-0 text-ink-4" />
          </DM.Trigger>
        </Tooltip>
        <DM.Portal>
          <DM.Content align="start" sideOffset={6} collisionPadding={12} className={`${menuClass} w-72 shadow-md`}>
            <div className="flex flex-col gap-2.5 p-2">
              <div className="flex min-w-0 items-center gap-2.5">
                <OrgMark name={workspaceName} logoUrl={current?.logoUrl} icon={current?.icon} size={32} />
                <div className="flex min-w-0 flex-col leading-tight">
                  <span className="truncate font-semibold text-ink">{workspaceName}</span>
                  <span className="num truncate text-xs text-ink-3">
                    {canManageOrg(account.role) ? `${t(`roles.${account.role}`)} · ` : ""}
                    {memberCount(current?.members ?? 0)}
                  </span>
                </div>
              </div>
              <div className="flex gap-1.5">
                <DM.Item asChild className={smallButton}>
                  <Link href={account.role === "guest" ? "/settings/account" : "/settings/organisation/general"}>
                    <IconGear size={14} /> {t("settings")}
                  </Link>
                </DM.Item>
                {account.canInvite ? (
                  <DM.Item className={smallButton} onSelect={openInvite}>
                    <IconUserPlus size={14} /> {t("invite")}
                  </DM.Item>
                ) : null}
              </div>
            </div>
            <DM.Separator className="my-1 h-px bg-line" />
            <div className="truncate px-2.5 pt-1 pb-1 text-xs text-ink-3" title={account.email}>
              {account.email}
            </div>
            {account.workspaces.map((w, i) => (
              <DM.Item key={w.id} className={itemClass} textValue={w.name} onSelect={() => go(w.id)}>
                <span className={w.deletesOn ? "opacity-50" : undefined}>
                  <OrgMark name={w.name} logoUrl={w.logoUrl} icon={w.icon} />
                </span>
                <span className="flex min-w-0 flex-1 flex-col py-1 leading-tight">
                  <span className={w.deletesOn ? "truncate text-ink-3" : "truncate text-ink"}>{w.name}</span>
                  <span className="num text-xs text-ink-3">{w.deletesOn ? t("deletes", { date: w.deletesOn }) : memberCount(w.members)}</span>
                </span>
                {w.id === account.currentId ? <IconCheck size={16} className="shrink-0 text-accent-text" aria-label={t("current")} /> : i < 9 ? <Kbd className="max-[767px]:hidden">{`${mod}${i + 1}`}</Kbd> : null}
              </DM.Item>
            ))}
            {account.canCreateOrg ? (
              <>
                <DM.Separator className="my-1 h-px bg-line" />
                <DM.Item className={itemClass} onSelect={() => setCreating(true)}>
                  <IconPlus size={15} /> {t("create")}
                </DM.Item>
              </>
            ) : null}
          </DM.Content>
        </DM.Portal>
      </DM.Root>
      {error && !creating ? (
        <p role="alert" className="sb-label px-2 text-xs text-danger-ink">
          {error}
        </p>
      ) : null}
      <Dialog
        open={creating}
        onOpenChange={(o) => {
          setCreating(o);
          setError(null);
        }}
        title={t("create")}
        description={t("createDescription")}
      >
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            const name = String(new FormData(e.currentTarget).get("name") ?? "");
            start(async () => {
              const r = await createWorkspace(name);
              if (!r.ok) return setError(r.error);
              setCreating(false);
              router.push("/");
              router.refresh();
            });
          }}
        >
          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-ink-3">{t("name")}</span>
            <Input name="name" required maxLength={80} autoFocus placeholder={t("namePlaceholder")} />
          </label>
          {error ? <p role="alert" className="text-sm text-danger-ink">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <Button onClick={() => setCreating(false)}>{t("cancel")}</Button>
            <Button type="submit" variant="primary" disabled={pending}>
              {pending ? t("creating") : t("createButton")}
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
