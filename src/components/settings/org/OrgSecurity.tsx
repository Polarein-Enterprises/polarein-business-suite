"use client";

/* Settings ▸ Organisation ▸ Security (docs/org-settings-spec.md §2.4). Saves on change; owners only. Server: saveSecurity. */
import { useTranslations } from "next-intl";
import { useId, useState, type ReactNode } from "react";
import { CREATE_ORG_RULES, SESSION_FIELDS, type Security } from "@/lib/org-security";
import { saveSecurity } from "@/server/security-actions";
import { Section, Switch, selectClass, useAutosave } from "./autosave";

type Key = keyof Security;
const WHO = ["admins", "members"] as const;

export function OrgSecurity({ initial, canEdit }: { initial: Security; canEdit: boolean }) {
  const t = useTranslations("settings.org_security");
  const ts = useTranslations("settings");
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
        {WHO.map((value) => (
          <option key={value} value={value}>
            {t(`who.${value}`)}
          </option>
        ))}
      </select>
    ));
  const createOrgs = row("createOrganisations", t("whoCanCreateNewOrganisations"), t("guestsCanNeverCreateOrganisations"), (id, d) => (
    <select id={id} aria-describedby={d} value={v.createOrganisations} onChange={(e) => put("createOrganisations", e.target.value as Security["createOrganisations"])} className={`${selectClass} w-auto`}>
      {CREATE_ORG_RULES.map((value) => (
        <option key={value} value={value}>
          {ts(`createOrgWho.${value}`)}
        </option>
      ))}
    </select>
  ));
  const toggle = (k: "allowGuests" | "publicLinks" | "publicForms" | "pageExport" | "membersShareWithClients", label: string, on: string, off: string) =>
    row(k, label, v[k] ? on : off, (id, d) => <Switch id={id} aria-describedby={d} checked={v[k]} onChange={(x) => put(k, x)} />);

  return (
    <div className="flex flex-col gap-8">
      <p className="text-sm text-ink-3">{canEdit ? t("whoCanDoWhatIn") : t("onlyOrganisationOwnersCanChange")}</p>
      <fieldset disabled={!canEdit} className="contents">
        <Section title={t("people")}>
          {who("invite", t("whoCanInviteMembers"), t("guestsCanNeverInvite"))}
          {toggle("allowGuests", t("allowGuests"), t("peopleOutsideTheOrganisationCan"), t("existingGuestsKeepAccessThe"))}
          {who("createTeamspaces", t("whoCanCreateTeamspaces"), t("guestsCanNeverCreateTeamspaces"))}
          {createOrgs}
        </Section>
        <Section title={t("sharingOutsideTheOrganisation")}>
          {toggle("publicLinks", t("allowPublicShareLinks"), t("anyoneWithTheLinkCan"), t("newLinksAreRefusedAnd"))}
          {toggle("publicForms", t("allowPublicForms"), t("tableFormsCanTakeResponses"), t("formsStopTakingResponsesAnd"))}
          {toggle("membersShareWithClients", t("membersCanShareWithGuests"), t("anyoneWithFullAccessTo"), t("onlyOwnersAndAdminsCan"))}
          {row("clientMaxLevel", t("highestAccessForGuests"), t("noGuestCanBeGiven"), (id, d) => (
            <select id={id} aria-describedby={d} value={v.clientMaxLevel} onChange={(e) => put("clientMaxLevel", e.target.value as Security["clientMaxLevel"])} className={`${selectClass} w-auto`}>
              <option value="view">{t("canView")}</option>
              <option value="comment">{t("canComment")}</option>
              <option value="edit">{t("canEdit")}</option>
            </select>
          ))}
          {toggle("pageExport", t("allowPageExport"), t("everyoneWhoCanOpenA"), t("onlyOwnersAndAdminsCan2"))}
        </Section>
        <Section title={t("sessions")}>
          {(Object.keys(SESSION_FIELDS) as (keyof typeof SESSION_FIELDS)[]).map((k) =>
            row(k, t(k), t("daysRange", { min: SESSION_FIELDS[k][0], max: SESSION_FIELDS[k][1] }), (id, d) => (
              <input
                id={id}
                aria-describedby={d}
                type="number"
                min={SESSION_FIELDS[k][0]}
                max={SESSION_FIELDS[k][1]}
                defaultValue={v[k]}
                onBlur={(e) => {
                  const n = e.target.valueAsNumber;
                  const [min, max] = SESSION_FIELDS[k];
                  if (Number.isInteger(n) && n >= min && n <= max) put(k, n);
                  else commit(k, {}, t("wholeNumber", { min, max }));
                }}
                className={`${selectClass} w-20`}
              />
            )),
          )}
        </Section>
      </fieldset>
    </div>
  );
}

function Row({ label, hint, status, control }: { label: string; hint: ReactNode; status: { saved?: boolean; error?: string }; control: (id: string, describedBy: string) => ReactNode }) {
  const t = useTranslations("settings.org_security");
  const id = useId();
  // On a phone a wide control goes under its label; a switch stays beside it.
  return (
    <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
      <div className="flex min-w-0 flex-1 basis-48 flex-col gap-0.5">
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
        <span role="status" className="text-sm text-ink-3 empty:absolute">
          {status.saved ? t("saved") : ""}
        </span>
        {control(id, `${id}-hint`)}
      </div>
    </div>
  );
}
