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
import { Fragment, useState, useTransition, type ReactNode } from "react";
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
import { Switch } from "@/components/ui/Switch";
import { ItemMenu } from "@/components/ui/MenuAt";

type Visibility = "open" | "closed" | "private";
const VISIBILITY: Record<Visibility, string> = { open: "Open", closed: "Closed", private: "Private" };
type Patch = Parameters<typeof updateOrgTeamspace>[1];
type Result = { ok: true; message?: string } | { ok: false; error: string };
const created = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric" });

/** 7.8 GP-9: what the owners' and admins' view adds to this screen (TeamspaceAdmin.tsx). Without it, nothing changes. */
export type TeamspaceAdminSlots = {
  filter: (t: OrgTeamspace) => boolean;
  toolbar: ReactNode;
  /** Shown when the filter leaves no live teamspace. */
  empty: ReactNode;
  selectAll: (rows: OrgTeamspace[]) => ReactNode;
  select: (t: OrgTeamspace) => ReactNode;
  pagesHead: ReactNode;
  pages: (t: OrgTeamspace) => ReactNode;
  owners: (t: OrgTeamspace) => ReactNode;
  actions: (t: OrgTeamspace) => ReactNode;
};

export function OrgTeamspaces({ teamspaces, canManage, canCreate, memberCount, admin }: { teamspaces: OrgTeamspace[]; canManage: boolean; canCreate: boolean; memberCount: number; admin?: TeamspaceAdminSlots }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  const [renaming, setRenaming] = useState<OrgTeamspace | null>(null);
  const [renameError, setRenameError] = useState<string>();
  const [defaulting, setDefaulting] = useState<OrgTeamspace | null>(null);
  const shown = admin ? teamspaces.filter(admin.filter) : teamspaces;
  const live = shown.filter((t) => !t.archived);
  const archived = shown.filter((t) => t.archived);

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
    // relative: the screen-reader "Actions" header must scroll with the table, not widen the page on phones.
    <div className="relative overflow-x-auto">
      <table className={cx("w-full border-collapse text-sm", "min-w-[640px]", admin && "[&_td]:px-1.5 [&_th]:px-1.5")} aria-busy={pending || undefined}>
        <thead>
          <tr className="border-b border-line">
            {admin ? <th scope="col" className={cx(th, "w-8")}>{admin.selectAll(rows)}</th> : null}
            <th scope="col" className={th}>Name</th>
            <th scope="col" className={th}>Owners</th>
            <th scope="col" className={cx(th, "text-right")}>Members</th>
            {admin ? <th scope="col" className={cx(th, "text-right")}>{admin.pagesHead}</th> : null}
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
              <Fragment key={t.id}>
              <tr className={cx("h-10", !admin && "border-b border-line-faint", t.archived && "text-ink-3")}>
                {admin ? <td className="px-2">{admin.select(t)}</td> : null}
                <td className={cx("px-2", admin ? "max-w-44" : "max-w-56")}>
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
                  {admin?.owners(t)}
                </td>
                <td className="num px-2 text-right text-ink-2">{t.members}</td>
                {admin ? <td className="num px-2 text-right text-ink-2">{admin.pages(t)}</td> : null}
                <td className="px-2 text-ink-2">{VISIBILITY[t.visibility as Visibility] ?? t.visibility}</td>
                <td className="px-2">
                  {canManage && !t.archived ? (
                    <Switch
                      aria-label={`${t.name} is a default teamspace`}
                      checked={t.isDefault}
                      disabled={pending}
                      onChange={(e) => (e.target.checked ? setDefaulting(t) : act(() => setTeamspaceDefault(t.id, false)))}
                    />
                  ) : (
                    <span className="text-ink-2">{t.isDefault ? "Yes" : "—"}</span>
                  )}
                </td>
                <td className="num px-2 whitespace-nowrap text-ink-2">{created.format(new Date(t.createdAt))}</td>
                <td className="px-1 text-right">
                  {canManage || canOpen ? (
                    <ItemMenu item="tr" trigger={<IconButton label={`Actions for ${t.name}`} noTooltip size="sm" className="align-middle pointer-coarse:size-11" icon={<IconMore size={16} />} />} className={`${menuClass} shadow-md`}>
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
                                          <span className="w-[15px] text-accent-text" aria-hidden>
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
                        </ItemMenu>
                  ) : null}
                </td>
              </tr>
              {admin ? (
                <tr className="border-b border-line-faint">
                  <td />
                  <td colSpan={8} className="pb-1">
                    <span className="flex flex-wrap items-center gap-x-1">{admin.actions(t)}</span>
                  </td>
                </tr>
              ) : null}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );

  const newButton = (primary: boolean) => <NewTeamspace trigger={<Button variant={primary ? "primary" : "secondary"} icon={<IconPlus size={15} />}>New teamspace</Button>} />;

  return (
    <section aria-label="Teamspaces" className="flex flex-col gap-4">
      {teamspaces.length ? (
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

      {admin?.toolbar}

      {live.length ? (
        table(live)
      ) : admin && teamspaces.some((t) => !t.archived) ? (
        admin.empty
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
