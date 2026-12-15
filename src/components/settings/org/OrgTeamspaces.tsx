"use client";

/*
 * Settings ▸ Organisation ▸ Teamspaces: every teamspace with its access, members and owners. Owners and admins rename,
 * change access, archive and restore any of them (updateOrgTeamspace) and create new ones (NewTeamspace, as in the sidebar).
 */
import Link from "next/link";
import { DropdownMenu as DM } from "radix-ui";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import type { OrgTeamspace } from "@/server/org";
import { updateOrgTeamspace } from "@/server/org-actions";
import { NewTeamspace } from "@/components/shell/Shell";
import { Button, IconButton } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Field, Input } from "@/components/ui/Input";
import { TeamspaceIcon } from "@/components/ui/TeamspaceIcon";
import { IconChevronRight, IconMore, IconPlus } from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";
import { itemClass, menuClass } from "@/components/database/AddMenu";

type Visibility = "open" | "closed" | "private";
const VISIBILITY: Record<Visibility, string> = { open: "Open", closed: "Closed", private: "Private" };
type Patch = Parameters<typeof updateOrgTeamspace>[1];

export function OrgTeamspaces({ teamspaces, canManage }: { teamspaces: OrgTeamspace[]; canManage: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  const [renaming, setRenaming] = useState<OrgTeamspace | null>(null);
  const [renameError, setRenameError] = useState<string>();
  const rows = [...teamspaces].sort((a, b) => Number(a.archived) - Number(b.archived));

  const update = (id: string, patch: Patch, onOk?: () => void, onError = setError) =>
    start(async () => {
      setError(undefined);
      const r = await updateOrgTeamspace(id, patch);
      if (!r.ok) return onError(r.error);
      onOk?.();
      router.refresh();
    });

  const th = "h-8 px-2 text-left text-xs font-medium text-ink-3";
  return (
    <section aria-labelledby="org-teamspaces" className="flex flex-col gap-4">
      <div className="flex items-end justify-between gap-4">
        <div className="flex flex-col gap-0.5">
          <h2 id="org-teamspaces" className="text-md font-semibold text-ink">
            Teamspaces <span className="num text-sm font-normal text-ink-3">{teamspaces.length}</span>
          </h2>
          <p className="text-sm text-ink-3">{canManage ? "Every teamspace in this organisation, archived ones last." : "Open teamspaces and the ones you’re in."}</p>
        </div>
        {canManage ? <NewTeamspace trigger={<Button icon={<IconPlus size={15} />}>New teamspace</Button>} /> : null}
      </div>

      {error ? (
        <p role="alert" className="text-sm text-danger-ink">
          {error}
        </p>
      ) : null}

      {rows.length ? (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[560px] border-collapse text-sm" aria-busy={pending || undefined}>
            <thead>
              <tr className="border-b border-line">
                <th scope="col" className={th}>Name</th>
                <th scope="col" className={th}>Access</th>
                <th scope="col" className={cx(th, "text-right")}>Members</th>
                <th scope="col" className={th}>Owners</th>
                {canManage ? <th scope="col" className={cx(th, "w-10")}><span className="sr-only">Actions</span></th> : null}
              </tr>
            </thead>
            <tbody>
              {rows.map((t) => (
                <tr key={t.id} className={cx("h-10 border-b border-line-faint", t.archived && "text-ink-3")}>
                  <td className="px-2">
                    <span className={cx("flex min-w-0 items-center gap-2", t.archived && "opacity-60")}>
                      <TeamspaceIcon emoji={t.iconEmoji} url={t.iconUrl} size={18} fallback={<span aria-hidden className="grid size-[18px] place-items-center rounded-xs bg-active text-xs font-semibold text-ink-2">{(t.name.trim()[0] ?? "?").toUpperCase()}</span>} />
                      {t.isMember ? (
                        <Link href={`/t/${t.id}`} className="truncate rounded-xs font-medium text-ink hover:underline focus-visible:outline-2 focus-visible:outline-(--accent-mark)">
                          {t.name}
                        </Link>
                      ) : (
                        <span className="truncate font-medium text-ink">{t.name}</span>
                      )}
                      {t.archived ? <span className="shrink-0 rounded-xs bg-active px-1.5 text-xs font-medium text-ink-2">Archived</span> : null}
                    </span>
                  </td>
                  <td className="px-2 text-ink-2">{VISIBILITY[t.visibility as Visibility] ?? t.visibility}</td>
                  <td className="num px-2 text-right text-ink-2">{t.members}</td>
                  <td className="max-w-56 truncate px-2 text-ink-2" title={t.owners.join(", ") || undefined}>
                    {t.owners.join(", ") || "—"}
                  </td>
                  {canManage ? (
                    <td className="px-1 text-right">
                      <DM.Root>
                        <DM.Trigger asChild>
                          <IconButton label={`Actions for ${t.name}`} noTooltip size="sm" icon={<IconMore size={16} />} />
                        </DM.Trigger>
                        <DM.Portal>
                          <DM.Content align="end" sideOffset={4} collisionPadding={12} className={`${menuClass} shadow-md`}>
                            <DM.Item className={itemClass} disabled={t.archived} onSelect={() => (setRenameError(undefined), setRenaming(t))}>
                              Rename…
                            </DM.Item>
                            <DM.Sub>
                              <DM.SubTrigger className={`${itemClass} data-[state=open]:bg-hover data-[state=open]:text-ink`}>
                                <span className="flex-1">Access</span> <IconChevronRight size={14} className="text-ink-3" />
                              </DM.SubTrigger>
                              <DM.Portal>
                                <DM.SubContent sideOffset={6} alignOffset={-5} collisionPadding={12} className={`${menuClass} shadow-md`}>
                                  <DM.RadioGroup value={t.visibility} onValueChange={(v) => v !== t.visibility && update(t.id, { visibility: v as Visibility })}>
                                    {(Object.keys(VISIBILITY) as Visibility[]).map((v) => (
                                      <DM.RadioItem key={v} value={v} className={itemClass}>
                                        <span className="w-[15px] text-accent" aria-hidden>
                                          <DM.ItemIndicator>✓</DM.ItemIndicator>
                                        </span>
                                        {VISIBILITY[v]}
                                      </DM.RadioItem>
                                    ))}
                                  </DM.RadioGroup>
                                </DM.SubContent>
                              </DM.Portal>
                            </DM.Sub>
                            <DM.Separator className="my-1 h-px bg-line" />
                            <DM.Item className={itemClass} onSelect={() => update(t.id, { archived: !t.archived })}>
                              {t.archived ? "Restore" : "Archive"}
                            </DM.Item>
                          </DM.Content>
                        </DM.Portal>
                      </DM.Root>
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="border-t border-line pt-4 text-sm text-ink-3">{canManage ? "No teamspaces yet. Create one to group pages for a team or project." : "No teamspaces you can see yet."}</p>
      )}

      <Dialog
        open={renaming != null}
        onOpenChange={(o) => !o && setRenaming(null)}
        title="Rename teamspace"
        footer={
          <>
            <Button variant="ghost" onClick={() => setRenaming(null)}>
              Cancel
            </Button>
            <Button type="submit" form="org-ts-rename" variant="primary" disabled={pending}>
              {pending ? "Saving…" : "Rename"}
            </Button>
          </>
        }
      >
        {renaming ? (
          <form
            id="org-ts-rename"
            onSubmit={(e) => {
              e.preventDefault();
              const name = String(new FormData(e.currentTarget).get("name") ?? "");
              update(renaming.id, { name }, () => setRenaming(null), setRenameError);
            }}
          >
            <Field label="Name" error={renameError}>
              {(p) => <Input {...p} name="name" defaultValue={renaming.name} required maxLength={60} autoFocus />}
            </Field>
          </form>
        ) : null}
      </Dialog>
    </section>
  );
}
