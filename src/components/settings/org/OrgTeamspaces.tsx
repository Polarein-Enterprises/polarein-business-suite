"use client";

/*
 * Settings ▸ Organisation ▸ Teamspaces (docs/org-settings-spec.md §2.4): every teamspace with its owners, members,
 * access, Default switch and age. Owners and admins rename, change access, archive and restore any of them
 * (updateOrgTeamspace) and pick the default teamspaces everyone joins (setTeamspaceDefault). Members see open ones
 * and their own, read-only. Archived ones sit in a folded section below.
 */
import Link from "next/link";
import { DropdownMenu as DM } from "radix-ui";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import type { OrgTeamspace } from "@/server/org";
import { setTeamspaceDefault, updateOrgTeamspace } from "@/server/org-actions";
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
type Result = { ok: true; message?: string } | { ok: false; error: string };
const created = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric" });
const switchClass =
  "relative block h-5 w-8 shrink-0 cursor-pointer appearance-none rounded-full bg-line-strong transition-colors before:absolute before:top-0.5 before:left-0.5 before:size-4 before:rounded-full before:bg-white before:shadow-xs before:transition-transform checked:bg-accent checked:before:translate-x-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--accent-mark) disabled:cursor-default disabled:opacity-45";

export function OrgTeamspaces({ teamspaces, canManage, canCreate, memberCount }: { teamspaces: OrgTeamspace[]; canManage: boolean; canCreate: boolean; memberCount: number }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  const [renaming, setRenaming] = useState<OrgTeamspace | null>(null);
  const [renameError, setRenameError] = useState<string>();
  const [defaulting, setDefaulting] = useState<OrgTeamspace | null>(null);
  const live = teamspaces.filter((t) => !t.archived);
  const archived = teamspaces.filter((t) => t.archived);

  const act = (fn: () => Promise<Result>, onOk?: () => void, onError = setError) =>
    start(async () => {
      setError(undefined);
      const r = await fn();
      if (!r.ok) return onError(r.error);
      onOk?.();
      router.refresh();
    });
  const update = (id: string, patch: Patch, onOk?: () => void, onError = setError) => act(() => updateOrgTeamspace(id, patch), onOk, onError);

  const th = "h-8 px-2 text-left text-xs font-medium text-ink-3";
  const table = (rows: OrgTeamspace[]) => (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[640px] border-collapse text-sm" aria-busy={pending || undefined}>
        <thead>
          <tr className="border-b border-line">
            <th scope="col" className={th}>Name</th>
            <th scope="col" className={th}>Owners</th>
            <th scope="col" className={cx(th, "text-right")}>Members</th>
            <th scope="col" className={th}>Access</th>
            <th scope="col" className={th}>Default</th>
            <th scope="col" className={th}>Created</th>
            <th scope="col" className={cx(th, "w-10")}>
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((t) => {
            const canOpen = !t.archived && (t.isMember || t.visibility === "open");
            return (
              <tr key={t.id} className={cx("h-10 border-b border-line-faint", t.archived && "text-ink-3")}>
                <td className="max-w-56 px-2">
                  <span className={cx("flex min-w-0 items-center gap-2", t.archived && "opacity-60")}>
                    <TeamspaceIcon
                      emoji={t.iconEmoji}
                      url={t.iconUrl}
                      size={18}
                      fallback={<span aria-hidden className="grid size-[18px] place-items-center rounded-xs bg-active text-xs font-semibold text-ink-2">{(t.name.trim()[0] ?? "?").toUpperCase()}</span>}
                    />
                    {canOpen ? (
                      <Link href={`/t/${t.id}`} className="truncate rounded-xs font-medium text-ink hover:underline focus-visible:outline-2 focus-visible:outline-(--accent-mark)">
                        {t.name}
                      </Link>
                    ) : (
                      <span className="truncate font-medium text-ink">{t.name}</span>
                    )}
                  </span>
                </td>
                <td className="max-w-40 truncate px-2 text-ink-2" title={t.owners.join(", ") || undefined}>
                  {t.owners.join(", ") || "—"}
                </td>
                <td className="num px-2 text-right text-ink-2">{t.members}</td>
                <td className="px-2 text-ink-2">{VISIBILITY[t.visibility as Visibility] ?? t.visibility}</td>
                <td className="px-2">
                  {canManage && !t.archived ? (
                    <input
                      type="checkbox"
                      role="switch"
                      aria-label={`${t.name} is a default teamspace`}
                      checked={t.isDefault}
                      disabled={pending}
                      onChange={(e) => (e.target.checked ? setDefaulting(t) : act(() => setTeamspaceDefault(t.id, false)))}
                      className={switchClass}
                    />
                  ) : (
                    <span className="text-ink-2">{t.isDefault ? "Yes" : "—"}</span>
                  )}
                </td>
                <td className="num px-2 whitespace-nowrap text-ink-2">{created.format(new Date(t.createdAt))}</td>
                <td className="px-1 text-right">
                  {canManage || canOpen ? (
                    <DM.Root>
                      <DM.Trigger asChild>
                        <IconButton label={`Actions for ${t.name}`} noTooltip size="sm" icon={<IconMore size={16} />} />
                      </DM.Trigger>
                      <DM.Portal>
                        <DM.Content align="end" sideOffset={4} collisionPadding={12} className={`${menuClass} shadow-md`}>
                          {canOpen ? (
                            <DM.Item className={itemClass} onSelect={() => router.push(`/t/${t.id}`)}>
                              Open
                            </DM.Item>
                          ) : null}
                          {canManage ? (
                            <>
                              <DM.Item className={itemClass} disabled={t.archived} onSelect={() => (setRenameError(undefined), setRenaming(t))}>
                                Rename…
                              </DM.Item>
                              <DM.Sub>
                                <DM.SubTrigger disabled={t.archived} className={`${itemClass} data-[state=open]:bg-hover data-[state=open]:text-ink`}>
                                  <span className="flex-1">Access</span> <IconChevronRight size={14} className="text-ink-3" />
                                </DM.SubTrigger>
                                <DM.Portal>
                                  <DM.SubContent sideOffset={6} alignOffset={-5} collisionPadding={12} className={`${menuClass} shadow-md`}>
                                    <DM.RadioGroup value={t.visibility} onValueChange={(v) => v !== t.visibility && update(t.id, { visibility: v as Visibility })}>
                                      {(Object.keys(VISIBILITY) as Visibility[]).map((v) => (
                                        <DM.RadioItem key={v} value={v} disabled={t.isDefault && v !== "open"} className={itemClass}>
                                          <span className="w-[15px] text-accent" aria-hidden>
                                            <DM.ItemIndicator>✓</DM.ItemIndicator>
                                          </span>
                                          {VISIBILITY[v]}
                                        </DM.RadioItem>
                                      ))}
                                    </DM.RadioGroup>
                                    {t.isDefault ? <p className="max-w-52 px-2.5 py-1.5 text-xs text-ink-3">A default teamspace stays Open. Turn Default off to change it.</p> : null}
                                  </DM.SubContent>
                                </DM.Portal>
                              </DM.Sub>
                              <DM.Separator className="my-1 h-px bg-line" />
                              <DM.Item className={itemClass} onSelect={() => update(t.id, { archived: !t.archived })}>
                                {t.archived ? "Restore" : "Archive"}
                              </DM.Item>
                            </>
                          ) : null}
                        </DM.Content>
                      </DM.Portal>
                    </DM.Root>
                  ) : null}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );

  const newButton = (primary: boolean) => <NewTeamspace trigger={<Button variant={primary ? "primary" : "secondary"} icon={<IconPlus size={15} />}>New teamspace</Button>} />;

  return (
    <section aria-label="Teamspaces" className="flex flex-col gap-4">
      {live.length || archived.length ? (
        <div className="flex items-end justify-between gap-4">
          <p className="text-sm text-ink-3">
            {canManage ? "New and reactivated members join every default teamspace." : "Open teamspaces and the ones you’re in."}
          </p>
          {canCreate ? newButton(false) : null}
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="text-sm text-danger-ink">
          {error}
        </p>
      ) : null}

      {live.length ? (
        table(live)
      ) : (
        <div className="flex flex-col items-start gap-3 border-t border-line py-6">
          <p className="text-sm text-ink-3">No teamspaces yet.</p>
          {canCreate && !archived.length ? newButton(true) : null}
        </div>
      )}

      {archived.length ? (
        <details className="group flex flex-col gap-2">
          <summary className="flex w-fit cursor-pointer list-none items-center gap-1 rounded-sm px-1 text-sm font-medium text-ink-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-(--accent-mark) [&::-webkit-details-marker]:hidden">
            <IconChevronRight size={14} className="text-ink-3 transition-transform group-open:rotate-90" />
            Archived <span className="num font-normal text-ink-3">{archived.length}</span>
          </summary>
          <div className="pt-2">{table(archived)}</div>
        </details>
      ) : null}

      {defaulting ? (
        <Dialog
          open
          onOpenChange={(o) => !o && setDefaulting(null)}
          title={`Add all ${memberCount} members to ${defaulting.name}?`}
          description={
            defaulting.visibility === "open"
              ? "Everyone who joins later is added too. Nobody is removed if you turn this off."
              : `It becomes Open, so everyone can find it. Everyone who joins later is added too. Nobody is removed if you turn this off.`
          }
          footer={
            <>
              <Button variant="ghost" onClick={() => setDefaulting(null)}>
                Cancel
              </Button>
              <Button variant="primary" disabled={pending} onClick={() => act(() => setTeamspaceDefault(defaulting.id, true), () => setDefaulting(null))}>
                Add everyone
              </Button>
            </>
          }
        />
      ) : null}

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
