"use client";

/*
 * 7.8 GP-6/GP-7: the bulk invite dialog (one result line per pasted address) and the edit dialog of a pending
 * invitation. The People page's own invite dialog is separate and unchanged.
 */
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Field, Textarea, checkClass, selectClass } from "@/components/ui/Input";
import { TeamspaceIcon } from "@/components/ui/TeamspaceIcon";
import { MAX_MESSAGE } from "@/lib/invitations/parse";
import type { OrgRole } from "@/lib/org";
import { createInvitations, updateInvitation, type InvitationListRow, type InviteRow } from "@/server/general/invitation-actions";
import type { InviteOptions } from "@/server/org";
import { LinkField } from "./LinkField";

export const touch = "max-[767px]:h-11";

export type Prefill = { email: string; role: OrgRole; teamspaceIds: string[]; message: string | null };

function RoleField({ value, roles, onChange, disabled }: { value: OrgRole; roles: OrgRole[]; onChange: (r: OrgRole) => void; disabled?: boolean }) {
  const t = useTranslations("invitations");
  return (
    <Field label={t("form.role")}>
      {(f) => (
        <select {...f} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value as OrgRole)} className={selectClass}>
          {roles.map((r) => (
            <option key={r} value={r}>
              {t(`role.${r}`)}
            </option>
          ))}
        </select>
      )}
    </Field>
  );
}

function Teamspaces({ all, picked, onChange, guest }: { all: InviteOptions["teamspaces"]; picked: string[]; onChange: (ids: string[]) => void; guest: boolean }) {
  const t = useTranslations("invitations.form");
  if (!all.length) return null;
  return (
    <fieldset>
      <legend className="mb-1.5 text-sm font-medium text-ink-2">{t("teamspaces")}</legend>
      <div className="flex max-h-44 flex-col overflow-y-auto rounded-sm border border-line p-1">
        {all.map((s) => {
          // Guests don't join default teamspaces; everyone else always does.
          const locked = s.isDefault && !guest;
          return (
            <label key={s.id} title={locked ? t("defaultTeamspace") : undefined} className="flex min-h-8 shrink-0 cursor-pointer items-center gap-2.5 rounded-sm px-2 text-sm text-ink hover:bg-hover has-disabled:cursor-default max-[767px]:min-h-11">
              <input type="checkbox" className={checkClass} disabled={locked} checked={locked || picked.includes(s.id)} onChange={(e) => onChange(e.target.checked ? [...picked, s.id] : picked.filter((x) => x !== s.id))} />
              <TeamspaceIcon emoji={s.iconEmoji} url={s.iconUrl} size={16} />
              <span className="truncate">{s.name}</span>
              {locked ? <span className="ml-auto shrink-0 text-xs text-ink-3">{t("default")}</span> : null}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

function MessageField({ value, onChange }: { value: string; onChange: (s: string) => void }) {
  const t = useTranslations("invitations.form");
  return <Field label={t("message")}>{(f) => <Textarea {...f} rows={2} maxLength={MAX_MESSAGE} value={value} onChange={(e) => onChange(e.target.value)} />}</Field>;
}

const Failure = ({ error }: { error?: string }) =>
  error ? (
    <p role="alert" className="text-sm text-danger-ink">
      {error}
    </p>
  ) : null;

function Actions({ pending, disabled, submit, onCancel }: { pending: boolean; disabled?: boolean; submit: string; onCancel: () => void }) {
  const t = useTranslations("invitations.form");
  return (
    <div className="flex flex-wrap justify-end gap-2 pt-1">
      <Button type="button" variant="ghost" className={touch} onClick={onCancel}>
        {t("cancel")}
      </Button>
      <Button type="submit" variant="primary" className={touch} loading={pending} disabled={pending || disabled}>
        {submit}
      </Button>
    </div>
  );
}

const TONE: Partial<Record<InviteRow["status"], string>> = { invited: "text-success-ink", member: "text-ink-3", pending: "text-ink-3", duplicate: "text-ink-3" };

export function InviteDialog({ options, preset, prefill, emailOn, onClose, onDone }: { options: InviteOptions; preset: string[]; prefill?: Prefill; emailOn: boolean; onClose: () => void; onDone: () => void }) {
  const t = useTranslations("invitations");
  const [text, setText] = useState(prefill?.email ?? "");
  const [role, setRole] = useState<OrgRole>(prefill && options.roles.includes(prefill.role) ? prefill.role : "member");
  const [picked, setPicked] = useState<string[] | null>(prefill?.teamspaceIds ?? null);
  const [message, setMessage] = useState(prefill?.message ?? "");
  const [rows, setRows] = useState<InviteRow[]>();
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();

  const known = (ids: string[]) => ids.filter((id) => options.teamspaces.some((s) => s.id === id));
  const chosen = known(picked ?? (role === "guest" ? [] : preset));

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (pending) return;
    start(async () => {
      setError(undefined);
      const r = await createInvitations({ text, role, teamspaceIds: chosen, message });
      if (!r.ok) return setError(r.error);
      setRows(r.rows);
      onDone();
    });
  };

  if (rows)
    return (
      <Dialog
        open
        onOpenChange={(o) => !o && onClose()}
        title={t("result.title", { count: rows.filter((r) => r.status === "invited").length })}
        footer={
          <>
            <Button variant="ghost" className={touch} onClick={() => (setRows(undefined), setText(""))}>
              {t("result.more")}
            </Button>
            <Button variant="primary" className={touch} onClick={onClose}>
              {t("result.done")}
            </Button>
          </>
        }
      >
        {!emailOn && rows.some((r) => r.link) ? <p className="text-sm text-warning-ink">{t("emailOff")}</p> : null}
        <ul role="status" className="flex max-h-[50dvh] flex-col overflow-y-auto border-t border-line text-sm">
          {rows.map((r, i) => (
            <li key={i} className="flex flex-col gap-1.5 border-b border-line-faint py-2">
              <span className="flex flex-wrap items-baseline justify-between gap-x-3">
                <span className="min-w-0 break-all text-ink">{r.email ?? r.input}</span>
                <span className={TONE[r.status] ?? "text-danger-ink"}>{t(`result.status.${r.status}`)}</span>
              </span>
              {r.emailStatus === "failed" ? <span className="text-xs text-warning-ink">{t("emailFailed")}</span> : null}
              {r.note ? <span className="text-xs text-warning-ink">{r.note}</span> : null}
              {r.link ? <LinkField link={r.link} label={t("link.for", { email: r.email ?? "" })} /> : null}
            </li>
          ))}
        </ul>
      </Dialog>
    );

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={t("form.title")}>
      <form onSubmit={submit} className="flex flex-col gap-4">
        <Field label={t("form.emails")}>{(f) => <Textarea {...f} rows={3} autoFocus required value={text} onChange={(e) => setText(e.target.value)} placeholder={t("form.emailsExample")} />}</Field>
        <RoleField value={role} roles={options.roles} onChange={setRole} />
        <Teamspaces all={options.teamspaces} picked={chosen} onChange={setPicked} guest={role === "guest"} />
        <MessageField value={message} onChange={setMessage} />
        {emailOn ? null : <p className="text-sm text-warning-ink">{t("emailOff")}</p>}
        <Failure error={error} />
        <Actions pending={pending} disabled={!text.trim()} submit={t("form.send")} onCancel={onClose} />
      </form>
    </Dialog>
  );
}

export function EditDialog({ row, options, meRole, onClose, onDone }: { row: InvitationListRow; options: InviteOptions; meRole: OrgRole; onClose: () => void; onDone: () => void }) {
  const t = useTranslations("invitations.form");
  const [role, setRole] = useState(row.role);
  // An archived teamspace isn't offered and would be refused, so it isn't sent back.
  const had = row.teamspaces.map((s) => s.id).filter((id) => options.teamspaces.some((s) => s.id === id));
  const [picked, setPicked] = useState(had);
  const [message, setMessage] = useState(row.message ?? "");
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  // Guest and the other roles can't be swapped here: cancel and invite again.
  const roles: OrgRole[] = row.role === "guest" ? ["guest"] : meRole === "owner" ? ["member", "admin", "owner"] : ["member", "admin"];

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (pending) return;
    start(async () => {
      setError(undefined);
      const same = picked.length === had.length && picked.every((id) => had.includes(id));
      const r = await updateInvitation(row.id, { role, message, ...(same ? {} : { teamspaceIds: picked }) });
      if (!r.ok) return setError(r.error);
      onDone();
      onClose();
    });
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={t("editTitle", { email: row.email })}>
      <form onSubmit={submit} className="flex flex-col gap-4">
        <RoleField value={role} roles={roles} onChange={setRole} disabled={row.role === "guest"} />
        <Teamspaces all={options.teamspaces} picked={picked} onChange={setPicked} guest={role === "guest"} />
        <MessageField value={message} onChange={setMessage} />
        <Failure error={error} />
        <Actions pending={pending} submit={t("save")} onCancel={onClose} />
      </form>
    </Dialog>
  );
}
