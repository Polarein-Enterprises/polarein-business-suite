"use client";

/*
 * Invite members (docs/org-settings-spec.md §2.4): emails, a role, optional teams and teamspaces (the default ones
 * ticked and locked on). The server (inviteMembers → inviteInto) re-checks every rule. InviteDialogHost opens it from
 * anywhere: window.dispatchEvent(new Event(INVITE_EVENT)).
 */
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Field, Textarea, fieldClass, checkClass } from "@/components/ui/Input";
import { TeamspaceIcon } from "@/components/ui/TeamspaceIcon";
import { cx } from "@/components/ui/cx";
import { ORG_ROLE_HINT, ORG_ROLE_LABEL, type OrgRole } from "@/lib/org";
import { INVITE_STATUS_LABEL, MAX_INVITES, parseInviteEmails, type InviteResult } from "@/lib/org-invite";
import { getInviteOptions, inviteMembers } from "@/server/org-actions";
import type { InviteOptions } from "@/server/org";
import { TeamChip } from "./TeamChip";

export const INVITE_EVENT = "pbs:invite";

const checkbox = checkClass;
const pickRow = "flex min-h-8 cursor-pointer items-center gap-2.5 rounded-sm px-2 text-sm text-ink hover:bg-hover has-focus-visible:bg-hover has-disabled:cursor-default";

export function InviteDialog({ open, onOpenChange, options }: { open: boolean; onOpenChange: (open: boolean) => void; options: InviteOptions }) {
  const t = useTranslations("settings.org_invite");
  const ts = useTranslations("settings");
  const router = useRouter();
  const [text, setText] = useState("");
  const [role, setRole] = useState<OrgRole>("member");
  const [teamIds, setTeamIds] = useState<string[]>([]);
  const [spaceIds, setSpaceIds] = useState<string[]>([]);
  const [results, setResults] = useState<InviteResult[] | null>(null);
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();

  const emails = parseInviteEmails(text);
  const tooMany = emails.length > MAX_INVITES;
  // Guests don't join default teamspaces (the server skips them), so the lock is for everyone else.
  const locked = (tm: InviteOptions["teamspaces"][number]) => tm.isDefault && role !== "guest";
  const toggle = (list: string[], id: string, on: boolean) => (on ? [...list, id] : list.filter((x) => x !== id));

  const reset = () => (setText(""), setTeamIds([]), setSpaceIds([]), setResults(null), setError(undefined));
  const close = (o: boolean) => (onOpenChange(o), o || reset());

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    start(async () => {
      setError(undefined);
      const r = await inviteMembers({ emails, role, teamIds, teamspaceIds: spaceIds.filter((id) => !options.teamspaces.some((tm) => tm.id === id && locked(tm))) });
      if (!r.ok) return setError(r.error);
      setResults(r.results);
      router.refresh();
    });
  };

  if (results) {
    const invited = results.filter((r) => r.status === "invited").length;
    return (
      <Dialog
        open={open}
        onOpenChange={close}
        title={invited ? t("invitedPeople", { people: t("people", { count: invited }) }) : t("noOneWasInvited")}
        description={invited ? t("theyGetALink") : undefined}
        footer={
          <>
            <Button variant="ghost" onClick={() => (setResults(null), setText(""))}>
              {t("inviteMore")}
            </Button>
            <Button variant="primary" onClick={() => close(false)}>
              {t("done")}
            </Button>
          </>
        }
      >
        <ul role="status" className="flex max-h-72 flex-col overflow-y-auto border-t border-line text-sm">
          {results.map((r) => (
            <li key={r.email} className="flex flex-col border-b border-line-faint py-2">
              <span className="flex items-baseline justify-between gap-3">
                <span className="truncate text-ink">{r.email}</span>
                <span className={cx("shrink-0", r.status === "invited" ? "text-success-ink" : r.status === "invalid" ? "text-danger-ink" : "text-ink-3")}>{INVITE_STATUS_LABEL[r.status]}</span>
              </span>
              {r.note ? <span className="text-xs text-warning-ink">{r.note}</span> : null}
            </li>
          ))}
        </ul>
      </Dialog>
    );
  }

  return (
    <Dialog open={open} onOpenChange={close} title={t("inviteMembers")} description={t("theyGetASign")}>
      <form onSubmit={submit} className="flex flex-col gap-4">
        <Field label={t("emails")} hint={t("separateWith", { max: String(MAX_INVITES) })} error={tooMany ? t("tooMany", { count: String(emails.length), max: String(MAX_INVITES) }) : undefined}>
          {(f) => <Textarea {...f} rows={3} autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder={t("nameCompanyComAnother")} />}
        </Field>

        <Field label={t("role")} hint={options.allowGuests ? ts(`roleHint.${role}`) : t("guestsAreOff", { hint: ts(`roleHint.${role}`) })}>
          {(f) => (
            <select {...f} value={role} onChange={(e) => setRole(e.target.value as OrgRole)} className={cx(fieldClass, "border-line-input h-11 px-2.5 text-base min-[768px]:h-8")}>
              {options.roles.map((r) => (
                <option key={r} value={r}>
                  {ts(`role.${r}`)}
                </option>
              ))}
            </select>
          )}
        </Field>

        {options.teams.length ? (
          <fieldset className="flex flex-col gap-1.5">
            <legend className="mb-1.5 text-sm font-medium text-ink-2">
              {t("teams")} <span className="font-normal text-ink-3">{t("optional")}</span>
            </legend>
            <div className="flex max-h-36 flex-col overflow-y-auto rounded-sm border border-line p-1">
              {options.teams.map((tm) => (
                <label key={tm.id} className={pickRow}>
                  <input type="checkbox" className={checkbox} checked={teamIds.includes(tm.id)} onChange={(e) => setTeamIds(toggle(teamIds, tm.id, e.target.checked))} />
                  <TeamChip team={tm} />
                </label>
              ))}
            </div>
          </fieldset>
        ) : null}

        {options.teamspaces.length ? (
          <fieldset className="flex flex-col gap-1.5">
            <legend className="mb-1.5 text-sm font-medium text-ink-2">
              {t("teamspaces")} <span className="font-normal text-ink-3">{t("optional")}</span>
            </legend>
            <div className="flex max-h-44 flex-col overflow-y-auto rounded-sm border border-line p-1">
              {options.teamspaces.map((tm) => (
                <label key={tm.id} className={pickRow} title={locked(tm) ? t("defaultTeamspaceEveryone") : undefined}>
                  <input
                    type="checkbox"
                    className={checkbox}
                    checked={locked(tm) || spaceIds.includes(tm.id)}
                    disabled={locked(tm)}
                    onChange={(e) => setSpaceIds(toggle(spaceIds, tm.id, e.target.checked))}
                  />
                  <TeamspaceIcon emoji={tm.iconEmoji} url={tm.iconUrl} size={16} />
                  <span className="truncate">{tm.name}</span>
                  {locked(tm) ? <span className="ml-auto shrink-0 text-xs text-ink-3">{t("default")}</span> : null}
                </label>
              ))}
            </div>
          </fieldset>
        ) : null}

        {error ? (
          <p role="alert" className="text-sm text-danger-ink">
            {error}
          </p>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2 pt-1">
          <Button type="button" variant="ghost" onClick={() => close(false)}>
            {t("cancel")}
          </Button>
          <Button type="submit" variant="primary" disabled={pending || !emails.length || tooMany}>
            {pending ? t("inviting") : emails.length ? t("invitePeople", { people: t("people", { count: emails.length }) }) : t("invite")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/**
 * Mount once (the app layout). Opens the invite dialog on window event INVITE_EVENT ("pbs:invite"), loading the
 * options for the signed-in person when it opens. People who may not invite get a short explanation instead.
 */
export function InviteDialogHost() {
  const t = useTranslations("settings.org_invite");
  const [open, setOpen] = useState(false);
  const [options, setOptions] = useState<InviteOptions | null>(null);

  useEffect(() => {
    const show = () => {
      setOptions(null);
      setOpen(true);
      void getInviteOptions().then(setOptions);
    };
    window.addEventListener(INVITE_EVENT, show);
    return () => window.removeEventListener(INVITE_EVENT, show);
  }, []);

  if (!open || !options) return null;
  if (!options.canInvite)
    return (
      <Dialog
        open
        onOpenChange={setOpen}
        title={t("youCantInvitePeople")}
        description={t("inThisOrganisationOwners")}
        footer={
          <Button variant="primary" onClick={() => setOpen(false)}>
            {t("ok")}
          </Button>
        }
      />
    );
  return <InviteDialog open onOpenChange={setOpen} options={options} />;
}
