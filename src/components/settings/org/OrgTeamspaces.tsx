"use client";

/*
 * Settings ▸ Organisation ▸ Teamspaces (docs/org-settings-spec.md §2.4): every teamspace with its owners, members,
 * access, Default switch and age. Owners and admins rename, change access, archive and restore any of them
 * (updateOrgTeamspace) and pick the default teamspaces everyone joins (setTeamspaceDefault). Members see open ones
 * and their own, read-only. Archived ones sit in a folded section below.
 */
import { useTranslations } from "next-intl";
import { useUserLocale } from "@/i18n/user-locale";
import { formatDate } from "@/lib/format";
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
const VISIBILITY: Visibility[] = ["open", "closed", "private"];
type Patch = Parameters<typeof updateOrgTeamspace>[1];
type Result = { ok: true; message?: string } | { ok: false; error: string };
/** The browser's own locale and zone: what these dates were printed in before. */
const here = () => Intl.DateTimeFormat().resolvedOptions();

/** 7.8 GP-9: what the owners' and admins' view adds to this screen (TeamspaceAdmin.tsx). Without it, nothing changes. */
export type TeamspaceAdminSlots = {
  filter: (tm: OrgTeamspace) => boolean;
  toolbar: ReactNode;
  /** Shown when the filter leaves no live teamspace. */
  empty: ReactNode;
  selectAll: (rows: OrgTeamspace[]) => ReactNode;
  select: (tm: OrgTeamspace) => ReactNode;
  pagesHead: ReactNode;
  pages: (tm: OrgTeamspace) => ReactNode;
  owners: (tm: OrgTeamspace) => ReactNode;
  actions: (tm: OrgTeamspace) => ReactNode;
};

export function OrgTeamspaces({ teamspaces, canManage, canCreate, memberCount, admin }: { teamspaces: OrgTeamspace[]; canManage: boolean; canCreate: boolean; memberCount: number; admin?: TeamspaceAdminSlots }) {
  const t = useTranslations("settings.org_teamspaces");
  const loc = useUserLocale();
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  const [renaming, setRenaming] = useState<OrgTeamspace | null>(null);
  const [renameError, setRenameError] = useState<string>();
  const [defaulting, setDefaulting] = useState<OrgTeamspace | null>(null);
  const shown = admin ? teamspaces.filter(admin.filter) : teamspaces;
  const live = shown.filter((tm) => !tm.archived);
  const archived = shown.filter((tm) => tm.archived);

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
            <th scope="col" className={th}>{t("name")}</th>
            <th scope="col" className={th}>{t("owners")}</th>
            <th scope="col" className={cx(th, "text-right")}>{t("members")}</th>
            {admin ? <th scope="col" className={cx(th, "text-right")}>{admin.pagesHead}</th> : null}
            <th scope="col" className={th}>{t("access")}</th>
            <th scope="col" className={th}>{t("default")}</th>
            <th scope="col" className={th}>{t("created")}</th>
            <th scope="col" className={cx(th, "w-10")}>
              <span className="sr-only">{t("actions")}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((tm) => {
            const canOpen = !tm.archived && (tm.isMember || tm.visibility === "open");
            return (
              <Fragment key={tm.id}>
              <tr className={cx("h-10", !admin && "border-b border-line-faint", tm.archived && "text-ink-3")}>
                {admin ? <td className="px-2">{admin.select(tm)}</td> : null}
                <td className={cx("px-2", admin ? "max-w-44" : "max-w-56")}>
                  <span className={cx("flex min-w-0 items-center gap-2", tm.archived && "opacity-60")}>
                    <TeamspaceIcon
                      emoji={tm.iconEmoji}
                      url={tm.iconUrl}
                      size={18}
                      fallback={<span aria-hidden className="grid size-[18px] place-items-center rounded-xs bg-active text-xs font-semibold text-ink-2">{(tm.name.trim()[0] ?? "?").toUpperCase()}</span>}
                    />
                    {canOpen ? (
                      <Link href={`/t/${tm.id}`} className="truncate rounded-xs font-medium text-ink hover:underline focus-visible:outline-2 focus-visible:outline-(--accent-mark)">
                        {tm.name}
                      </Link>
                    ) : (
                      <span className="truncate font-medium text-ink">{tm.name}</span>
                    )}
                  </span>
                </td>
                <td className="max-w-40 truncate px-2 text-ink-2" title={tm.owners.join(", ") || undefined}>
                  {tm.owners.join(", ") || "—"}
                  {admin?.owners(tm)}
                </td>
                <td className="num px-2 text-right text-ink-2">{tm.members}</td>
                {admin ? <td className="num px-2 text-right text-ink-2">{admin.pages(tm)}</td> : null}
                <td className="px-2 text-ink-2">{VISIBILITY.includes(tm.visibility as Visibility) ? t(`visibility.${tm.visibility as Visibility}`) : tm.visibility}</td>
                <td className="px-2">
                  {canManage && !tm.archived ? (
                    <Switch
                      aria-label={t("isDefault", { name: tm.name })}
                      checked={tm.isDefault}
                      disabled={pending}
                      onChange={(e) => (e.target.checked ? setDefaulting(tm) : act(() => setTeamspaceDefault(tm.id, false)))}
                    />
                  ) : (
                    <span className="text-ink-2">{tm.isDefault ? t("yes") : "—"}</span>
                  )}
                </td>
                <td className="num px-2 whitespace-nowrap text-ink-2">{formatDate(tm.createdAt, loc, { locale: "en-IN", timeZone: here().timeZone }, { day: "numeric", month: "short", year: "numeric" })}</td>
                <td className="px-1 text-right">
                  {canManage || canOpen ? (
                    <ItemMenu item="tr" trigger={<IconButton label={t("actionsFor", { name: tm.name })} noTooltip size="sm" className="align-middle pointer-coarse:size-11" icon={<IconMore size={16} />} />} className={`${menuClass} shadow-md`}>
                          {canOpen ? (
                            <DM.Item className={itemClass} onSelect={() => router.push(`/t/${tm.id}`)}>
                              {t("open")}
                            </DM.Item>
                          ) : null}
                          {canManage ? (
                            <>
                              <DM.Item className={itemClass} disabled={tm.archived} onSelect={() => (setRenameError(undefined), setRenaming(tm))}>
                                {t("renameMenu")}
                              </DM.Item>
                              <DM.Sub>
                                <DM.SubTrigger disabled={tm.archived} className={`${itemClass} data-[state=open]:bg-hover data-[state=open]:text-ink`}>
                                  <span className="flex-1">{t("access")}</span> <IconChevronRight size={14} className="text-ink-3" />
                                </DM.SubTrigger>
                                <DM.Portal>
                                  <DM.SubContent sideOffset={6} alignOffset={-5} collisionPadding={12} className={`${menuClass} shadow-md`}>
                                    <DM.RadioGroup value={tm.visibility} onValueChange={(v) => v !== tm.visibility && update(tm.id, { visibility: v as Visibility })}>
                                      {VISIBILITY.map((v) => (
                                        <DM.RadioItem key={v} value={v} disabled={tm.isDefault && v !== "open"} className={itemClass}>
                                          <span className="w-[15px] text-accent-text" aria-hidden>
                                            <DM.ItemIndicator>✓</DM.ItemIndicator>
                                          </span>
                                          {t(`visibility.${v}`)}
                                        </DM.RadioItem>
                                      ))}
                                    </DM.RadioGroup>
                                    {tm.isDefault ? <p className="max-w-52 px-2.5 py-1.5 text-xs text-ink-3">{t("aDefaultTeamspaceStays")}</p> : null}
                                  </DM.SubContent>
                                </DM.Portal>
                              </DM.Sub>
                              <DM.Separator className="my-1 h-px bg-line" />
                              <DM.Item className={itemClass} onSelect={() => update(tm.id, { archived: !tm.archived })}>
                                {tm.archived ? t("restore") : t("archive")}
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
                    <span className="flex flex-wrap items-center gap-x-1">{admin.actions(tm)}</span>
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

  const newButton = (primary: boolean) => <NewTeamspace trigger={<Button variant={primary ? "primary" : "secondary"} icon={<IconPlus size={15} />}>{t("newTeamspace")}</Button>} />;

  return (
    <section aria-label={t("teamspaces")} className="flex flex-col gap-4">
      {teamspaces.length ? (
        <div className="flex items-end justify-between gap-4">
          <p className="text-sm text-ink-3">
            {canManage ? t("newMembersJoin") : t("openAndYours")}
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
      ) : admin && teamspaces.some((tm) => !tm.archived) ? (
        admin.empty
      ) : (
        <div className="flex flex-col items-start gap-3 border-t border-line py-6">
          <p className="text-sm text-ink-3">{t("noTeamspacesYet")}</p>
          {canCreate && !archived.length ? newButton(true) : null}
        </div>
      )}

      {archived.length ? (
        <details className="group flex flex-col gap-2">
          <summary className="flex w-fit cursor-pointer list-none items-center gap-1 rounded-sm px-1 text-sm font-medium text-ink-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-(--accent-mark) [&::-webkit-details-marker]:hidden">
            <IconChevronRight size={14} className="text-ink-3 transition-transform group-open:rotate-90" />
            {t("archived")} <span className="num font-normal text-ink-3">{archived.length}</span>
          </summary>
          <div className="pt-2">{table(archived)}</div>
        </details>
      ) : null}

      {defaulting ? (
        <Dialog
          open
          onOpenChange={(o) => !o && setDefaulting(null)}
          title={t("addAllMembers", { count: String(memberCount), name: defaulting.name })}
          description={
            defaulting.visibility === "open"
              ? t("everyoneLater")
              : t("becomesOpen")
          }
          footer={
            <>
              <Button variant="ghost" onClick={() => setDefaulting(null)}>
                {t("cancel")}
              </Button>
              <Button variant="primary" disabled={pending} onClick={() => act(() => setTeamspaceDefault(defaulting.id, true), () => setDefaulting(null))}>
                {t("addEveryone")}
              </Button>
            </>
          }
        />
      ) : null}

      <Dialog
        open={renaming != null}
        onOpenChange={(o) => !o && setRenaming(null)}
        title={t("renameTeamspace")}
        footer={
          <>
            <Button variant="ghost" onClick={() => setRenaming(null)}>
              {t("cancel")}
            </Button>
            <Button type="submit" form="org-ts-rename" variant="primary" disabled={pending}>
              {pending ? t("saving") : t("rename")}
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
            <Field label={t("name")} error={renameError}>
              {(p) => <Input {...p} name="name" defaultValue={renaming.name} required maxLength={60} autoFocus />}
            </Field>
          </form>
        ) : null}
      </Dialog>
    </section>
  );
}
