"use client";

/*
 * Settings ▸ Organisation ▸ People ▸ Members and Guests (docs/org-settings-spec.md §2.4–2.6). Owners and admins change
 * roles, deactivate and remove; the server enforces who may change whom (orgMemberError, Security's Allow guests) and
 * its refusal shows in the alert line. Members see the list read-only.
 */
import { DropdownMenu as DM } from "radix-ui";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { itemClass, menuClass } from "@/components/database/AddMenu";
import { PersonPanel } from "@/components/people/PersonPanel";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { IconChevronDown, IconMore } from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";
import { ORG_ROLES, ORG_ROLE_HINT, ORG_ROLE_LABEL, type OrgRole } from "@/lib/org";
import { removeMember, setMemberActive, setMemberRole } from "@/server/org-actions";
import type { OrgPerson } from "@/server/org";
import { Avatar, TeamChip } from "./TeamChip";

type Result = { ok: true; message?: string } | { ok: false; error: string };
const RANK: Record<OrgRole, number> = { owner: 3, admin: 2, member: 1, guest: 0 };
/** What demoting yourself to this role takes away (the Demote yourself dialog). */
const LOSES: Record<OrgRole, string> = {
  owner: "",
  admin: "Security, making and removing owners, and deleting the organisation",
  member: "the organisation's settings, people, teams and teamspace admin",
  guest: "everything outside the teamspaces you're in",
};
const GUESTS_OFF = "Guests are turned off in Security.";

export const matchesPerson = (p: OrgPerson, needle: string) =>
  !needle || [p.name, p.email, ...p.teams.map((t) => t.name), ...p.teamspaces.map((t) => t.name)].some((s) => s.toLowerCase().includes(needle));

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
}) {
  const router = useRouter();
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const [opened, setOpened] = useState<OrgPerson | null>(null);
  const [removing, setRemoving] = useState<OrgPerson | null>(null);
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
          <input
            type="checkbox"
            role="switch"
            checked={showDeactivated}
            onChange={(e) => setShowDeactivated(e.target.checked)}
            className="relative block h-5 w-8 shrink-0 cursor-pointer appearance-none rounded-full bg-line-strong transition-colors before:absolute before:top-0.5 before:left-0.5 before:size-4 before:rounded-full before:bg-white before:shadow-xs before:transition-transform checked:bg-accent checked:before:translate-x-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--accent-mark)"
          />
          Show deactivated <span className="num text-ink-3">{deactivated}</span>
        </label>
      ) : null}
      {guests && !allowGuests ? <p className="text-sm text-ink-3">{GUESTS_OFF} Existing guests keep their access.</p> : null}

      {error ? (
        <p role="alert" className="text-sm text-danger-ink">
          {error}
        </p>
      ) : null}

      {shown.length ? (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[560px] border-collapse text-sm" aria-busy={pending || undefined}>
            <thead>
              <tr className="border-b border-line">
                <th scope="col" className={th}>
                  {guests ? "Guest" : "Person"}
                </th>
                <th scope="col" className={th}>
                  {guests ? "Teamspaces" : "Teams"}
                </th>
                {guests ? null : (
                  <th scope="col" className={th}>
                    Role
                  </th>
                )}
                <th scope="col" className={cx(th, "w-10")}>
                  <span className="sr-only">Actions</span>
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
                        <Avatar name={p.name} className="size-7 text-[11px]" />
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
                            {me ? <span className="shrink-0 text-ink-3">(you)</span> : null}
                            {p.active ? null : <span className="shrink-0 rounded-xs bg-active px-1.5 text-xs font-medium text-ink-2">Deactivated</span>}
                          </span>
                          {p.email ? <span className="truncate text-xs text-ink-3">{p.email}</span> : null}
                        </span>
                      </span>
                    </td>
                    <td className="max-w-48 pr-3">
                      {guests ? (
                        p.teamspaces.length ? (
                          <span className="block truncate text-ink-2" title={p.teamspaces.map((t) => t.name).join(", ")}>
                            {p.teamspaces.map((t) => t.name).join(", ")}
                          </span>
                        ) : (
                          <span className="text-ink-3">None yet</span>
                        )
                      ) : p.teams.length ? (
                        <span className="flex min-w-0 gap-1 overflow-hidden">
                          {p.teams.map((t) => (
                            <TeamChip key={t.id} team={t} />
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
                          <span title={ORG_ROLE_HINT[p.role]} className="px-2 text-ink-2">
                            {ORG_ROLE_LABEL[p.role]}
                          </span>
                        )}
                      </td>
                    )}
                    <td className="text-right">
                      {editable && !me ? (
                        <DM.Root>
                          <DM.Trigger
                            aria-label={`Actions for ${p.name}`}
                            disabled={pending}
                            className="inline-flex size-7 items-center justify-center rounded-sm text-ink-3 transition-colors hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-(--accent-mark) aria-expanded:bg-hover disabled:opacity-45"
                          >
                            <IconMore size={16} />
                          </DM.Trigger>
                          <DM.Portal>
                            <DM.Content align="end" sideOffset={4} collisionPadding={12} className={menuClass}>
                              {guests ? (
                                <DM.Item className={itemClass} onSelect={() => act(() => setMemberRole(p.id, "member"))}>
                                  Make member
                                </DM.Item>
                              ) : (
                                <>
                                  {onMakeOwner && meRole === "owner" && p.role !== "owner" && p.active ? (
                                    <DM.Item className={itemClass} onSelect={() => onMakeOwner(p)}>
                                      Make owner…
                                    </DM.Item>
                                  ) : null}
                                  <DM.Item className={itemClass} onSelect={() => act(() => setMemberActive(p.id, !p.active))}>
                                    {p.active ? "Deactivate" : "Reactivate"}
                                  </DM.Item>
                                </>
                              )}
                              <DM.Separator className="my-1 h-px bg-line" />
                              <DM.Item className={cx(itemClass, "text-danger-ink data-[highlighted]:text-danger-ink")} onSelect={() => setRemoving(p)}>
                                Remove from organisation…
                              </DM.Item>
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
      ) : (
        <p className="border-t border-line py-6 text-sm text-ink-3">
          {needle && inTab.length
            ? `No one matches “${query.trim()}”.`
            : guests
              ? "No guests. Guests see only the teamspaces they're added to; nothing else in the organisation."
              : "No members yet."}
        </p>
      )}

      {removing ? (
        <Dialog
          open
          onOpenChange={(o) => !o && setRemoving(null)}
          title={`Remove ${removing.name} from ${orgName}?`}
          description="They lose access straight away. Their pages stay, and you can invite them back later."
          footer={
            <>
              <Button variant="ghost" onClick={() => setRemoving(null)}>
                Cancel
              </Button>
              <Button variant="danger" disabled={pending} onClick={() => act(() => removeMember(removing.id), () => setRemoving(null))}>
                Remove
              </Button>
            </>
          }
        />
      ) : null}
      {demoting ? (
        <Dialog
          open
          onOpenChange={(o) => !o && setDemoting(null)}
          title={`Make yourself ${ORG_ROLE_LABEL[demoting].toLowerCase()}?`}
          description={`You'll lose access to ${LOSES[demoting]}. Only an owner can undo this.`}
          footer={
            <>
              <Button variant="ghost" onClick={() => setDemoting(null)}>
                Cancel
              </Button>
              <Button variant="danger" disabled={pending} onClick={() => act(() => setMemberRole(meId, demoting), () => setDemoting(null))}>
                Change my role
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
  return (
    <DM.Root>
      <DM.Trigger
        disabled={disabled}
        aria-label={`Role for ${person.name}: ${ORG_ROLE_LABEL[person.role]}`}
        className="inline-flex h-7 items-center gap-1 rounded-sm px-2 text-sm text-ink-2 transition-colors hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-(--accent-mark) aria-expanded:bg-hover disabled:opacity-45"
      >
        {ORG_ROLE_LABEL[person.role]} <IconChevronDown size={14} className="text-ink-3" />
      </DM.Trigger>
      <DM.Portal>
        <DM.Content align="start" sideOffset={4} collisionPadding={12} className={cx(menuClass, "w-72")}>
          <DM.RadioGroup value={person.role} onValueChange={(v) => v !== person.role && onPick(v as OrgRole)}>
            {ORG_ROLES.filter((r) => r !== "owner" || meRole === "owner").map((r) => {
              const off = r === "guest" && !allowGuests && person.role !== "guest";
              return (
                <DM.RadioItem key={r} value={r} disabled={off} className={cx(itemClass, "items-start py-1.5")}>
                  <span className="mt-0.5 w-4 shrink-0 text-accent" aria-hidden>
                    <DM.ItemIndicator>✓</DM.ItemIndicator>
                  </span>
                  <span className="flex min-w-0 flex-col">
                    <span className="text-ink">{ORG_ROLE_LABEL[r]}</span>
                    <span className="text-xs text-ink-3">{off ? GUESTS_OFF : ORG_ROLE_HINT[r]}</span>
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
