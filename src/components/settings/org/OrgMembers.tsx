"use client";

/*
 * Settings ▸ Organisation ▸ People ▸ Members and Guests (docs/org-settings-spec.md §2.4–2.6). Owners and admins change
 * roles, deactivate and remove; the server enforces who may change whom (orgMemberError, Security's Allow guests) and
 * its refusal shows in the alert line. Members see the list read-only.
 */
import { useTranslations } from "next-intl";
import { DropdownMenu as DM } from "radix-ui";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { itemClass, menuClass } from "@/components/database/AddMenu";
import { PersonPanel } from "@/components/people/PersonPanel";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { fieldClass } from "@/components/ui/Input";
import { IconChevronDown, IconMore } from "@/components/ui/icons";
import { chevTrigger, cx } from "@/components/ui/cx";
import { ORG_ROLES, type OrgRole } from "@/lib/org";
import { removeMember, restoreMember, setMemberActive, setMemberRole } from "@/server/org-actions";
import type { OrgPerson } from "@/server/org";
import { TeamChip } from "./TeamChip";
import { Switch } from "@/components/ui/Switch";
import { Avatar } from "@/components/ui/Avatar";
import { ItemMenu } from "@/components/ui/MenuAt";

type Result = { ok: true; message?: string } | { ok: false; error: string };
const RANK: Record<OrgRole, number> = { owner: 3, admin: 2, member: 1, guest: 0 };
/** What demoting yourself to this role takes away (the Demote yourself dialog). */
export const matchesPerson = (p: OrgPerson, needle: string) =>
  !needle || [p.name, p.email, ...p.teams.map((tm) => tm.name), ...p.teamspaces.map((tm) => tm.name)].some((s) => s.toLowerCase().includes(needle));

export function OrgMembers({
  people,
  guests = false,
  query = "",
  canManage,
  allowGuests,
  meId,
  meRole,
  orgName,
  onMakeOwner,
  removed = [],
  teamspaces = [],
}: {
  people: OrgPerson[];
  /** The Guests tab: guests with their teamspaces; otherwise owners, admins and members. */
  guests?: boolean;
  query?: string;
  canManage: boolean;
  allowGuests: boolean;
  meId: string;
  meRole: OrgRole;
  orgName: string;
  /** ⋯ ▸ Make owner (owners only); the item is hidden without it. */
  onMakeOwner?: (person: OrgPerson) => void;
  /** Removed people (admins only) and the teamspaces a leaver's My pages can move to. */
  removed?: { id: string; name: string; email: string; role: OrgRole }[];
  teamspaces?: { id: string; name: string }[];
}) {
  const t = useTranslations("settings.org_members");
  const ts = useTranslations("settings");
  const router = useRouter();
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const [opened, setOpened] = useState<OrgPerson | null>(null);
  const [removing, setRemoving] = useState<OrgPerson | null>(null);
  const [moveTo, setMoveTo] = useState("");
  const [demoting, setDemoting] = useState<OrgRole | null>(null);
  const [showDeactivated, setShowDeactivated] = useState(false);

  const act = (fn: () => Promise<Result>, after?: () => void) =>
    start(async () => {
      setError(undefined);
      const r = await fn();
      if (!r.ok) return setError(r.error);
      after?.();
      router.refresh();
    });

  const inTab = people.filter((p) => (guests ? p.role === "guest" : p.role !== "guest"));
  const deactivated = inTab.filter((p) => !p.active).length;
  const needle = query.trim().toLowerCase();
  const shown = inTab.filter((p) => (guests || showDeactivated || p.active) && matchesPerson(p, needle));
  const pickRole = (p: OrgPerson, r: OrgRole) => (p.id === meId && RANK[r] < RANK[p.role] ? setDemoting(r) : act(() => setMemberRole(p.id, r)));
  const th = "h-8 pr-3 text-left text-xs font-medium text-ink-3";

  return (
    <div className="flex flex-col gap-3">
      {!guests && deactivated ? (
        <label className="flex w-fit cursor-pointer items-center gap-2 text-sm text-ink-2">
          <Switch
            checked={showDeactivated}
            onChange={(e) => setShowDeactivated(e.target.checked)}
          />
          {t("showDeactivated")} <span className="num text-ink-3">{deactivated}</span>
        </label>
      ) : null}
      {guests && !allowGuests ? <p className="text-sm text-ink-3">{t("guestsAreOff")} {t("existingGuests")}</p> : null}

      {error ? (
        <p role="alert" className="text-sm text-danger-ink">
          {error}
        </p>
      ) : null}

      {shown.length ? (
        <div className="relative overflow-x-auto">
          <table className="w-full min-w-[560px] border-collapse text-sm" aria-busy={pending || undefined}>
            <thead>
              <tr className="border-b border-line">
                <th scope="col" className={th}>
                  {guests ? t("guest") : t("person")}
                </th>
                <th scope="col" className={th}>
                  {guests ? t("teamspaces") : t("teams")}
                </th>
                {guests ? null : (
                  <th scope="col" className={th}>
                    {t("role")}
                  </th>
                )}
                <th scope="col" className={cx(th, "w-10")}>
                  <span className="sr-only">{t("actions")}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.map((p) => {
                const me = p.id === meId;
                const lockedOwner = p.role === "owner" && meRole !== "owner";
                const editable = canManage && !lockedOwner;
                return (
                  <tr key={p.id} className="h-12 border-b border-line-faint align-middle">
                    <td className="max-w-64 pr-3">
                      <span className={cx("flex min-w-0 items-center gap-2.5", !p.active && "opacity-60")}>
                        <Avatar name={p.name} size="md" />
                        <span className="flex min-w-0 flex-col">
                          <span className="flex min-w-0 items-center gap-1.5">
                            <a
                              href={`/people/${p.id}`}
                              onClick={(e) => {
                                if (e.metaKey || e.ctrlKey || e.shiftKey) return;
                                e.preventDefault();
                                setOpened(p);
                              }}
                              className="truncate rounded-xs font-medium text-ink hover:underline hover:decoration-ink-3 hover:underline-offset-4 focus-visible:outline-2 focus-visible:outline-(--accent-mark)"
                            >
                              {p.name}
                            </a>
                            {me ? <span className="shrink-0 text-ink-3">{t("you")}</span> : null}
                            {p.active ? null : <span className="shrink-0 rounded-xs bg-active px-1.5 text-xs font-medium text-ink-2">{t("deactivated")}</span>}
                          </span>
                          {p.email ? <span className="truncate text-xs text-ink-3">{p.email}</span> : null}
                        </span>
                      </span>
                    </td>
                    <td className="max-w-48 pr-3">
                      {guests ? (
                        p.teamspaces.length ? (
                          <span className="block truncate text-ink-2" title={p.teamspaces.map((tm) => tm.name).join(", ")}>
                            {p.teamspaces.map((tm) => tm.name).join(", ")}
                          </span>
                        ) : (
                          <span className="text-ink-3">{t("noneYet")}</span>
                        )
                      ) : p.teams.length ? (
                        <span className="flex min-w-0 gap-1 overflow-hidden">
                          {p.teams.map((tm) => (
                            <TeamChip key={tm.id} team={tm} />
                          ))}
                        </span>
                      ) : (
                        <span className="text-ink-3">—</span>
                      )}
                    </td>
                    {guests ? null : (
                      <td className="pr-3 whitespace-nowrap">
                        {editable ? (
                          <RoleMenu person={p} meRole={meRole} allowGuests={allowGuests} disabled={pending} onPick={(r) => pickRole(p, r)} />
                        ) : (
                          <span title={ts(`roleHint.${p.role}`)} className="px-2 text-ink-2">
                            {ts(`role.${p.role}`)}
                          </span>
                        )}
                      </td>
                    )}
                    <td className="text-right">
                      {editable && !me ? (
                        <ItemMenu item="tr" trigger={<button type="button"
                            aria-label={t("actionsFor", { name: p.name })}
                            disabled={pending}
                            className="inline-flex size-7 items-center justify-center rounded-sm text-ink-3 transition-colors hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-(--accent-mark) aria-expanded:bg-hover disabled:opacity-45"
                          ><IconMore size={16} /></button>} className={menuClass}>
                              {guests ? (
                                <DM.Item className={itemClass} onSelect={() => act(() => setMemberRole(p.id, "member"))}>
                                  {t("makeMember")}
                                </DM.Item>
                              ) : (
                                <>
                                  {onMakeOwner && meRole === "owner" && p.role !== "owner" && p.active ? (
                                    <DM.Item className={itemClass} onSelect={() => onMakeOwner(p)}>
                                      {t("makeOwner")}
                                    </DM.Item>
                                  ) : null}
                                  <DM.Item className={itemClass} onSelect={() => act(() => setMemberActive(p.id, !p.active))}>
                                    {p.active ? t("deactivate") : t("reactivate")}
                                  </DM.Item>
                                </>
                              )}
                              <DM.Separator className="my-1 h-px bg-line" />
                              <DM.Item className={cx(itemClass, "text-danger-ink data-[highlighted]:text-danger-ink")} onSelect={() => (setMoveTo(""), setRemoving(p))}>
                                {t("removeFromOrganisation")}
                              </DM.Item>
                            </ItemMenu>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="border-t border-line py-6 text-sm text-ink-3">
          {needle && inTab.length
            ? t("noOneMatches", { query: query.trim() })
            : guests
              ? t("noGuests")
              : t("noMembersYet")}
        </p>
      )}

      {canManage && removed.some((p) => (p.role === "guest") === guests) ? (
        <section className="flex flex-col gap-1">
          <h2 className="text-sm font-medium text-ink-2">{t("removedPeople")}</h2>
          <ul className="flex flex-col divide-y divide-line-faint">
            {removed
              .filter((p) => (p.role === "guest") === guests && (!needle || `${p.name} ${p.email}`.toLowerCase().includes(needle)))
              .map((p) => (
                <li key={p.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
                  <span className="min-w-0 flex-1 truncate text-ink">
                    {p.name} <span className="text-ink-3">{p.email}</span>
                  </span>
                  <Button variant="ghost" size="sm" className="max-[767px]:h-11" disabled={pending} onClick={() => act(() => restoreMember(p.id))}>
                    {t("restore")}
                  </Button>
                </li>
              ))}
          </ul>
        </section>
      ) : null}
      {removing ? (
        <Dialog
          open
          onOpenChange={(o) => !o && setRemoving(null)}
          title={t("removeFrom", { name: removing.name, org: orgName })}
          description={t("theyLoseAccessStraight")}
          footer={
            <>
              <Button variant="ghost" onClick={() => setRemoving(null)}>
                {t("cancel")}
              </Button>
              <Button variant="danger" disabled={pending} onClick={() => act(() => removeMember(removing.id, moveTo || null), () => setRemoving(null))}>
                {t("remove")}
              </Button>
            </>
          }
        >
          {teamspaces.length ? (
            <label className="flex flex-wrap items-center gap-2 text-sm text-ink-2">
              {t("movePagesTo")}
              <select value={moveTo} onChange={(e) => setMoveTo(e.target.value)} className={cx(fieldClass, "border-line-input h-11 w-auto px-2.5 text-base min-[768px]:h-8 min-[768px]:text-sm")}>
                <option value="">{t("movePagesNone")}</option>
                {teamspaces.map((tm) => (
                  <option key={tm.id} value={tm.id}>
                    {tm.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
        </Dialog>
      ) : null}
      {demoting ? (
        <Dialog
          open
          onOpenChange={(o) => !o && setDemoting(null)}
          title={t("makeYourself", { role: ts(`role.${demoting}`).toLowerCase() })}
          description={t("youllLose", { what: demoting === "owner" ? "" : t(`loses.${demoting}`) })}
          footer={
            <>
              <Button variant="ghost" onClick={() => setDemoting(null)}>
                {t("cancel")}
              </Button>
              <Button variant="danger" disabled={pending} onClick={() => act(() => setMemberRole(meId, demoting), () => setDemoting(null))}>
                {t("changeMyRole")}
              </Button>
            </>
          }
        />
      ) : null}
      {opened ? <PersonPanel key={opened.id} userId={opened.id} name={opened.name} open onOpenChange={(o) => !o && setOpened(null)} /> : null}
    </div>
  );
}

/** The role dropdown: each role with its ORG_ROLE_HINT line; Owner only for owners; Guest off when Security turns guests off. */
function RoleMenu({ person, meRole, allowGuests, disabled, onPick }: { person: OrgPerson; meRole: OrgRole; allowGuests: boolean; disabled: boolean; onPick: (r: OrgRole) => void }) {
  const t = useTranslations("settings.org_members");
  const ts = useTranslations("settings");
  return (
    <DM.Root>
      <DM.Trigger
        disabled={disabled}
        aria-label={t("roleFor", { name: person.name, role: ts(`role.${person.role}`) })}
        className={cx(chevTrigger, "inline-flex h-7 items-center rounded-sm pl-2 text-sm text-ink-2 transition-colors hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-(--accent-mark) aria-expanded:bg-hover disabled:opacity-45")}
      >
        <span className="truncate">{ts(`role.${person.role}`)}</span> <IconChevronDown size={16} className="shrink-0 text-ink-3" />
      </DM.Trigger>
      <DM.Portal>
        <DM.Content align="start" sideOffset={4} collisionPadding={12} className={cx(menuClass, "w-72")}>
          <DM.RadioGroup value={person.role} onValueChange={(v) => v !== person.role && onPick(v as OrgRole)}>
            {ORG_ROLES.filter((r) => r !== "owner" || meRole === "owner").map((r) => {
              const off = r === "guest" && !allowGuests && person.role !== "guest";
              return (
                <DM.RadioItem key={r} value={r} disabled={off} className={cx(itemClass, "items-start py-1.5")}>
                  <span className="mt-0.5 w-4 shrink-0 text-accent-text" aria-hidden>
                    <DM.ItemIndicator>✓</DM.ItemIndicator>
                  </span>
                  <span className="flex min-w-0 flex-col">
                    <span className="text-ink">{ts(`role.${r}`)}</span>
                    <span className="text-xs text-ink-3">{off ? t("guestsAreOff") : ts(`roleHint.${r}`)}</span>
                  </span>
                </DM.RadioItem>
              );
            })}
          </DM.RadioGroup>
        </DM.Content>
      </DM.Portal>
    </DM.Root>
  );
}
