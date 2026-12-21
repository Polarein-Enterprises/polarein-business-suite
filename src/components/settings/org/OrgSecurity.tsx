"use client";

/* Settings ▸ Organisation ▸ Security (docs/org-settings-spec.md §2.4). Saves on change; owners only. Server: saveSecurity. */
import { useId, useState, type ReactNode } from "react";
import { CREATE_ORG_RULES, CREATE_ORG_WHO, type Security } from "@/lib/org-security";
import { saveSecurity } from "@/server/security-actions";
import { Section, Switch, selectClass, useAutosave } from "./autosave";

type Key = keyof Security;
const WHO = [
  ["admins", "Owners and admins"],
  ["members", "Everyone except guests"],
] as const;

export function OrgSecurity({ initial, canEdit }: { initial: Security; canEdit: boolean }) {
  const [v, setV] = useState(initial);
  const { status, commit } = useAutosave(initial, saveSecurity, !canEdit);
  const put = <K extends Key>(k: K, value: Security[K]) => {
    setV((s) => ({ ...s, [k]: value }));
    commit(k, { [k]: value } as Partial<Security>);
  };

  const row = (k: Key, label: string, hint: ReactNode, control: (id: string, describedBy: string) => ReactNode) => <Row key={k} label={label} hint={hint} status={status(k)} control={control} />;
  const who = (k: "invite" | "createTeamspaces", label: string, hint: string) =>
    row(k, label, hint, (id, d) => (
      <select id={id} aria-describedby={d} value={v[k]} onChange={(e) => put(k, e.target.value as Security[typeof k])} className={`${selectClass} w-auto`}>
        {WHO.map(([value, text]) => (
          <option key={value} value={value}>
            {text}
          </option>
        ))}
      </select>
    ));
  const createOrgs = row("createOrganisations", "Who can create new organisations", "Guests can never create organisations. Someone in several organisations needs every one of them to allow it.", (id, d) => (
    <select id={id} aria-describedby={d} value={v.createOrganisations} onChange={(e) => put("createOrganisations", e.target.value as Security["createOrganisations"])} className={`${selectClass} w-auto`}>
      {CREATE_ORG_RULES.map((value) => (
        <option key={value} value={value}>
          {CREATE_ORG_WHO[value][0].toUpperCase() + CREATE_ORG_WHO[value].slice(1)}
        </option>
      ))}
    </select>
  ));
  const toggle = (k: "allowGuests" | "publicLinks" | "publicForms" | "pageExport" | "membersShareWithClients", label: string, on: string, off: string) =>
    row(k, label, v[k] ? on : off, (id, d) => <Switch id={id} aria-describedby={d} checked={v[k]} onChange={(x) => put(k, x)} />);

  return (
    <div className="flex flex-col gap-8">
      <p className="text-sm text-ink-3">{canEdit ? "Who can do what in this organisation. Changes save at once and are recorded in the Audit log." : "Only organisation owners can change these. Ask an owner if something should be different."}</p>
      <fieldset disabled={!canEdit} className="contents">
        <Section title="People">
          {who("invite", "Who can invite members", "Guests can never invite.")}
          {toggle("allowGuests", "Allow guests", "People outside the organisation can be added to chosen teamspaces as guests.", "Existing guests keep access; the Guest role can't be chosen for new people.")}
          {who("createTeamspaces", "Who can create teamspaces", "Guests can never create teamspaces.")}
          {createOrgs}
        </Section>
        <Section title="Sharing outside the organisation">
          {toggle("publicLinks", "Allow public share links", "Anyone with the link can open pages shared to the web.", "New links are refused and existing links stop working. They aren't deleted: turning this back on restores them.")}
          {toggle("publicForms", "Allow public forms", "Table forms can take responses from anyone with the link.", "Forms stop taking responses and new ones can't be opened. Turning this back on restores them.")}
          {toggle("membersShareWithClients", "Members can share with guests", "Anyone with Full access to a page or meeting can share it with a guest (client).", "Only owners and admins can share pages and meetings with guests.")}
          {row("clientMaxLevel", "Highest access for guests", "No guest can be given more than this on a page or meeting.", (id, d) => (
            <select id={id} aria-describedby={d} value={v.clientMaxLevel} onChange={(e) => put("clientMaxLevel", e.target.value as Security["clientMaxLevel"])} className={`${selectClass} w-auto`}>
              <option value="view">Can view</option>
              <option value="comment">Can comment</option>
              <option value="edit">Can edit</option>
            </select>
          ))}
          {toggle("pageExport", "Allow page export", "Everyone who can open a page or table can export it.", "Only owners and admins can export pages and tables.")}
        </Section>
      </fieldset>
    </div>
  );
}

function Row({ label, hint, status, control }: { label: string; hint: ReactNode; status: { saved?: boolean; error?: string }; control: (id: string, describedBy: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="flex items-start justify-between gap-6">
      <div className="flex min-w-0 flex-col gap-0.5">
        <label htmlFor={id} className="text-base text-ink">
          {label}
        </label>
        <p id={`${id}-hint`} className="text-sm text-ink-3">
          {hint}
        </p>
        {status.error ? (
          <p role="alert" className="text-sm text-danger-ink">
            {status.error}
          </p>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-3">
        <span role="status" className="text-sm text-ink-3">
          {status.saved ? "Saved" : ""}
        </span>
        {control(id, `${id}-hint`)}
      </div>
    </div>
  );
}
