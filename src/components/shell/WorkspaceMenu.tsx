"use client";
/*
 * Notion-style workspace switcher (7.0/7.6): the workspace name at the top of the sidebar opens a menu with the
 * signed-in email, each of its workspaces (member count, a check on the current one), Create workspace and Log out.
 * Switching sets pbs_ws (src/server/auth-actions.ts) and lands on that workspace's Home.
 * Cmd/Ctrl+Shift+1…9 switch to the nth workspace.
 */
import { DropdownMenu as DM } from "radix-ui";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { createWorkspace, signOut, switchWorkspace } from "@/server/auth-actions";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Input";
import { Kbd } from "@/components/ui/Kbd";
import { TeamspaceIcon } from "@/components/ui/TeamspaceIcon";
import { IconCheck, IconChevronDown, IconPlus } from "@/components/ui/icons";
import { itemClass, menuClass } from "@/components/database/AddMenu";

export type Account = {
  email: string;
  currentId: string;
  /** logoUrl / icon: the organisation's mark (Settings ▸ Organisation ▸ General); its initial when neither is set. */
  workspaces: { id: string; name: string; members: number; logoUrl?: string; icon?: string }[];
  /** The PBS Bugs "Report a bug" form's token, when this workspace has it (the account menu's Report a bug / Send feedback). */
  bugForm: string | null;
  /** The "PBS — Home" page (the account menu's What's new). */
  homeId: string | null;
};
/** Opens the Create workspace dialog from elsewhere (the account menu's Switch workspace submenu). */
export const CREATE_WORKSPACE_EVENT = "pbs:create-workspace";

/** An organisation's logo, else its icon, else its initial. */
export function OrgMark({ name, logoUrl, icon, size = 20 }: { name: string; logoUrl?: string; icon?: string; size?: number }) {
  const initial = (
    <span aria-hidden style={{ width: size, height: size }} className="grid shrink-0 place-items-center rounded-xs bg-active text-xs font-semibold text-ink-2">
      {(name.trim()[0] ?? "?").toUpperCase()}
    </span>
  );
  return <TeamspaceIcon emoji={icon} url={logoUrl} size={size} fallback={initial} />;
}

export function WorkspaceMenu({ account, workspaceName }: { account: Account; workspaceName: string }) {
  const router = useRouter();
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
    const create = () => setCreating(true);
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
        <DM.Trigger className="sb-row h-8! flex-1 text-ink! outline-none hover:bg-hover data-[state=open]:bg-hover" title={workspaceName} aria-busy={pending || undefined}>
          <span className="sb-ico">
            <OrgMark name={workspaceName} logoUrl={current?.logoUrl} icon={current?.icon} />
          </span>
          <span className="sb-label font-semibold">{workspaceName}</span>
          <IconChevronDown size={14} className="sb-label ml-auto shrink-0 text-ink-4" />
        </DM.Trigger>
        <DM.Portal>
          <DM.Content align="start" sideOffset={6} collisionPadding={12} className={`${menuClass} w-72 shadow-md`}>
            <div className="truncate px-2.5 pt-1.5 pb-1 text-xs font-medium text-ink-3" title={account.email}>
              {account.email}
            </div>
            {account.workspaces.map((w, i) => (
              <DM.Item key={w.id} className={itemClass} textValue={w.name} onSelect={() => go(w.id)}>
                <OrgMark name={w.name} logoUrl={w.logoUrl} icon={w.icon} />
                <span className="flex min-w-0 flex-1 flex-col py-1 leading-tight">
                  <span className="truncate text-ink">{w.name}</span>
                  <span className="num text-xs text-ink-3">
                    {w.members} {w.members === 1 ? "member" : "members"}
                  </span>
                </span>
                {w.id === account.currentId ? <IconCheck size={16} className="shrink-0 text-accent" aria-label="Current workspace" /> : i < 9 ? <Kbd className="max-[767px]:hidden">{`${mod}${i + 1}`}</Kbd> : null}
              </DM.Item>
            ))}
            <DM.Separator className="my-1 h-px bg-line" />
            <DM.Item className={itemClass} onSelect={() => setCreating(true)}>
              <IconPlus size={15} /> Create workspace
            </DM.Item>
            <DM.Item className={itemClass} onSelect={() => start(() => signOut())}>
              <span className="w-[15px]" aria-hidden /> Log out
            </DM.Item>
          </DM.Content>
        </DM.Portal>
      </DM.Root>
      {error && !creating ? (
        <p role="alert" className="sb-label px-2 text-xs text-danger-ink">
          {error}
        </p>
      ) : null}
      <Dialog open={creating} onOpenChange={(o) => {
          setCreating(o);
          setError(null);
        }} title="Create workspace">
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
            <span className="text-xs font-medium text-ink-3">Name</span>
            <Input name="name" required maxLength={80} autoFocus placeholder="Acme Inc." />
          </label>
          {error ? <p role="alert" className="text-sm text-danger-ink">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <Button onClick={() => setCreating(false)}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={pending}>
              {pending ? "Creating…" : "Create"}
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
