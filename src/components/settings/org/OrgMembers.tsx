"use client";

/*
 * Settings ▸ Organisation ▸ Members: everyone in the organisation with their org role and status. Owners and admins
 * invite, change roles, deactivate and remove; the server enforces who may change whom (orgMemberError) and its
 * refusal shows in the alert line.
 */
import { DropdownMenu as DM } from "radix-ui";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { itemClass, menuClass } from "@/components/database/AddMenu";
import { PersonPanel } from "@/components/people/PersonPanel";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Field, Input, fieldClass } from "@/components/ui/Input";
import { IconMore, IconPlus, IconSearch } from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";
import { ORG_ROLES, ORG_ROLE_HINT, ORG_ROLE_LABEL, type OrgRole } from "@/lib/org";
import { inviteMember, removeMember, setMemberActive, setMemberRole } from "@/server/org-actions";
import type { OrgPerson } from "@/server/org";
import { Avatar, TeamChip } from "./TeamChip";

type Result = { ok: true; message?: string } | { ok: false; error: string };

export function OrgMembers({ people, canManage, meId, meRole }: { people: OrgPerson[]; canManage: boolean; meId: string; meRole: OrgRole }) {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const [opened, setOpened] = useState<OrgPerson | null>(null);
  const [removing, setRemoving] = useState<OrgPerson | null>(null);

  const act = (fn: () => Promise<Result>, after?: () => void) =>
    start(async () => {
      setError(undefined);
      const r = await fn();
      if (!r.ok) return setError(r.error);
      after?.();
      router.refresh();
    });

  const needle = q.trim().toLowerCase();
  const shown = needle
    ? people.filter((p) => [p.name, p.email, ...p.teams.map((t) => t.name)].some((s) => s.toLowerCase().includes(needle)))
    : people;
  const th = "py-2 pr-3 text-left text-xs font-medium text-ink-3";

  return (
    <section aria-labelledby="org-members" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <h2 id="org-members" className="text-md font-semibold text-ink">
          Members
        </h2>
        <span className="num text-sm text-ink-3">{people.length}</span>
        <div className="ml-auto flex items-center gap-2">
          <label className="relative">
            <span className="sr-only">Search members</span>
            <IconSearch size={14} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-ink-3" />
            <Input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, email or team" className="w-56 pl-8 min-[768px]:pl-8" />
          </label>
          {canManage ? <InviteDialog meRole={meRole} onInvited={() => router.refresh()} /> : null}
        </div>
      </div>

      {error ? (
        <p role="alert" className="text-sm text-danger-ink">
          {error}
        </p>
      ) : null}

      <div className="overflow-x-auto">
        <table className="w-full min-w-[720px] border-collapse text-sm">
          <thead>
            <tr className="border-b border-line">
              <th scope="col" className={th}>Name</th>
              <th scope="col" className={th}>Email</th>
              <th scope="col" className={th}>Job title</th>
              <th scope="col" className={th}>Teams</th>
              <th scope="col" className={th}>Role</th>
              <th scope="col" className={th}>Status</th>
              {canManage ? <th scope="col" className={th}><span className="sr-only">Actions</span></th> : null}
            </tr>
          </thead>
          <tbody>
            {shown.map((p) => {
              const me = p.id === meId;
              const lockedOwner = p.role === "owner" && meRole !== "owner";
              return (
                <tr key={p.id} className={cx("border-b border-line align-middle", !p.active && "text-ink-3")}>
                  <td className="max-w-56 py-2 pr-3">
                    <span className="flex min-w-0 items-center gap-2">
                      <Avatar name={p.name} />
                      <a
                        href={`/people/${p.id}`}
                        onClick={(e) => {
                          if (e.metaKey || e.ctrlKey || e.shiftKey) return;
                          e.preventDefault();
                          setOpened(p);
                        }}
                        className={cx("truncate rounded-xs font-medium hover:underline hover:decoration-ink-3 hover:underline-offset-4", p.active ? "text-ink" : "text-ink-2")}
                      >
                        {p.name}
                      </a>
                      {me ? <span className="shrink-0 text-ink-3">You</span> : null}
                    </span>
                  </td>
                  <td className="max-w-56 truncate py-2 pr-3 text-ink-2">{p.email}</td>
                  <td className="max-w-40 truncate py-2 pr-3 text-ink-2">{p.jobTitle ?? "—"}</td>
                  <td className="max-w-48 py-2 pr-3">
                    {p.teams.length ? (
                      <span className="flex min-w-0 gap-1 overflow-hidden">
                        {p.teams.map((t) => (
                          <TeamChip key={t.id} team={t} />
                        ))}
                      </span>
                    ) : (
                      <span className="text-ink-3">—</span>
                    )}
                  </td>
                  <td className="py-2 pr-3">
                    {canManage ? (
                      <select
                        aria-label={`Role for ${p.name}`}
                        title={ORG_ROLE_HINT[p.role]}
                        value={p.role}
                        disabled={pending || lockedOwner}
                        onChange={(e) => act(() => setMemberRole(p.id, e.target.value as OrgRole))}
                        className={cx(fieldClass, "border-line-input h-7 w-28 px-1.5 text-sm")}
                      >
                        {ORG_ROLES.map((r) => (
                          <option key={r} value={r} disabled={r === "owner" && meRole !== "owner"} title={ORG_ROLE_HINT[r]}>
                            {ORG_ROLE_LABEL[r]}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <span title={ORG_ROLE_HINT[p.role]} className="text-ink-2">{ORG_ROLE_LABEL[p.role]}</span>
                    )}
                  </td>
                  <td className="py-2 pr-3 whitespace-nowrap">{p.active ? <span className="text-ink-2">Active</span> : <span className="text-ink-3">Deactivated</span>}</td>
                  {canManage ? (
                    <td className="w-8 py-2 text-right">
                      {me ? null : (
                        <DM.Root>
                          <DM.Trigger
                            aria-label={`Actions for ${p.name}`}
                            disabled={pending || lockedOwner}
                            className="inline-flex size-7 items-center justify-center rounded-sm text-ink-3 transition-colors hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-accent aria-expanded:bg-hover disabled:opacity-45"
                          >
                            <IconMore size={16} />
                          </DM.Trigger>
                          <DM.Portal>
                            <DM.Content align="end" sideOffset={4} className={menuClass}>
                              <DM.Item className={itemClass} onSelect={() => act(() => setMemberActive(p.id, !p.active))}>
                                {p.active ? "Deactivate" : "Reactivate"}
                              </DM.Item>
                              <DM.Item className={cx(itemClass, "text-danger-ink data-[highlighted]:text-danger-ink")} onSelect={() => setRemoving(p)}>
                                Remove from organisation
                              </DM.Item>
                            </DM.Content>
                          </DM.Portal>
                        </DM.Root>
                      )}
                    </td>
                  ) : null}
                </tr>
              );
            })}
          </tbody>
        </table>
        {shown.length ? null : <p className="py-6 text-sm text-ink-3">{people.length ? `No one matches “${q.trim()}”.` : "No members yet."}</p>}
      </div>

      {removing ? (
        <Dialog
          open
          onOpenChange={(o) => !o && setRemoving(null)}
          title={`Remove ${removing.name}?`}
          description="They leave this organisation's teams and teamspaces and can no longer sign in to it."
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
        >
          <p className="text-sm text-ink-2">Their pages stay where they are. You can invite them again later with the same email.</p>
        </Dialog>
      ) : null}
      {opened ? <PersonPanel key={opened.id} userId={opened.id} name={opened.name} open onOpenChange={(o) => !o && setOpened(null)} /> : null}
    </section>
  );
}

function InviteDialog({ meRole, onInvited }: { meRole: OrgRole; onInvited: () => void }) {
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [role, setRole] = useState<OrgRole>("member");
  const [status, setStatus] = useState<string>();
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    start(async () => {
      setError(undefined);
      setStatus(undefined);
      const r = await inviteMember({ email: email.trim(), name: name.trim() || undefined, role });
      if (!r.ok) return setError(r.error);
      setStatus(r.message ?? `Invited ${email.trim()}.`);
      setEmail("");
      setName("");
      onInvited();
    });
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) (setStatus(undefined), setError(undefined));
      }}
      trigger={
        <Button variant="primary" icon={<IconPlus size={14} />}>
          Invite
        </Button>
      }
      title="Invite to the organisation"
      description="They get a sign-in link by email."
    >
      <form onSubmit={submit} className="flex flex-col gap-4">
        <Field label="Email" error={error}>
          {(f) => <Input {...f} type="email" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@company.com" />}
        </Field>
        <Field label="Name" hint="Optional. They can change it later.">
          {(f) => <Input {...f} value={name} onChange={(e) => setName(e.target.value)} />}
        </Field>
        <Field label="Role" hint={ORG_ROLE_HINT[role]}>
          {(f) => (
            <select {...f} value={role} onChange={(e) => setRole(e.target.value as OrgRole)} className={cx(fieldClass, "border-line-input h-11 px-2.5 text-base min-[768px]:h-8")}>
              {ORG_ROLES.filter((r) => r !== "owner" || meRole === "owner").map((r) => (
                <option key={r} value={r}>
                  {ORG_ROLE_LABEL[r]}
                </option>
              ))}
            </select>
          )}
        </Field>
        <p role="status" aria-live="polite" className="min-h-5 text-sm text-ink-2">
          {status}
        </p>
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
            {status ? "Done" : "Cancel"}
          </Button>
          <Button type="submit" variant="primary" disabled={pending || !email.trim()}>
            {pending ? "Inviting…" : "Send invite"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
