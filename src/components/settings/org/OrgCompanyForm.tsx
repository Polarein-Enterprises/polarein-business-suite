"use client";

/*
 * Settings ▸ Organisation ▸ Company details (docs/org-settings-spec.md §4): legal name, entity type, the Indian
 * identifiers and the registered address. Each field saves as you leave it; members see it read-only.
 * Server: saveOrgCompany (src/server/org-details-actions.ts).
 */
import { useState } from "react";
import {
  cinError,
  companyIssues,
  ENTITY_TYPES,
  gstinError,
  incorporatedOnError,
  isCompanyEntity,
  isLlp,
  llpinError,
  normId,
  panError,
  tanError,
  udyamError,
  type OrgDetails,
} from "@/lib/org";
import { saveOrgCompany } from "@/server/org-details-actions";
import { Input } from "@/components/ui/Input";
import { AddressFields, AutoField, READ_ONLY_NOTE, Section, saveOn, selectClass, useAutosave, type Address } from "./autosave";

type IdKey = "taxId" | "pan" | "tan" | "cin" | "llpin" | "udyam";
const ID_CHECK: Record<IdKey, (v: string) => string | null> = { taxId: gstinError, pan: panError, tan: tanError, cin: cinError, llpin: llpinError, udyam: udyamError };

export function OrgCompanyForm({ orgName, details: d, canManage }: { orgName: string; details: OrgDetails; canManage: boolean }) {
  const initial = {
    legalName: d.legalName ?? "",
    tradeName: d.tradeName ?? "",
    entityType: d.entityType ?? "",
    taxId: d.taxId ?? "",
    pan: d.pan ?? "",
    tan: d.tan ?? "",
    cin: d.cin ?? "",
    llpin: d.llpin ?? "",
    udyam: d.udyam ?? "",
    incorporatedOn: d.incorporatedOn ?? "",
    address: (d.address ?? {}) as Address,
  };
  const [v, setV] = useState(initial);
  const { status, commit } = useAutosave(initial, (patch) => saveOrgCompany(patch as Parameters<typeof saveOrgCompany>[0]), !canManage);
  const put = (patch: Partial<typeof initial>) => setV((o) => ({ ...o, ...patch }));
  const warnings = companyIssues(v).warnings;

  const text = (k: "legalName" | "tradeName", label: string, placeholder?: string, hint?: string) => (
    <AutoField label={label} hint={hint} status={status(k)}>
      {(p) => <Input {...p} value={v[k]} placeholder={placeholder} maxLength={200} onChange={(e) => put({ [k]: e.target.value })} {...saveOn((x) => commit(k, { [k]: x.trim() }))} />}
    </AutoField>
  );

  /** An identifier: stored uppercase without spaces; GSTIN and PAN save together so they can't be left disagreeing. */
  const id = (k: IdKey, label: string, example: string, max: number, hint?: string) => (
    <AutoField label={label} status={status(k)} hint={warnings[k] ?? hint}>
      {(p) => (
        <Input
          {...p}
          value={v[k]}
          placeholder={example}
          maxLength={max}
          spellCheck={false}
          autoCapitalize="characters"
          className="num uppercase placeholder:normal-case"
          onChange={(e) => put({ [k]: e.target.value })}
          {...saveOn((raw) => {
            const x = normId(raw);
            put({ [k]: x });
            if (k !== "taxId" && k !== "pan") return commit(k, { [k]: x }, ID_CHECK[k](x));
            const pair = { taxId: v.taxId, pan: v.pan, [k]: x };
            const other = k === "taxId" ? "pan" : "taxId";
            // Send the other half only when it's well-formed; then the server checks the pair as stored.
            const patch = ID_CHECK[other](pair[other]) ? { [k]: x } : pair;
            commit(k, patch, ID_CHECK[k](x) ?? companyIssues(pair).errors.taxId);
          })}
        />
      )}
    </AutoField>
  );

  return (
    <div className="flex flex-col gap-8">
      <p className="text-sm text-ink-3">
        The details an accountant needs: they appear on invoices and documents the company issues.{canManage ? null : ` ${READ_ONLY_NOTE}`}
      </p>
      <fieldset disabled={!canManage} className="contents">
        <Section title="Company">
          <div className="grid gap-4 min-[640px]:grid-cols-2">
            {text("legalName", "Legal name", orgName, "As registered, e.g. on the certificate of incorporation.")}
            {text("tradeName", "Trade name", undefined, "The name on the GST certificate, if different.")}
            <AutoField label="Entity type" status={status("entityType")} hint="Decides which registration numbers apply.">
              {(p) => (
                <select
                  {...p}
                  value={v.entityType}
                  className={selectClass}
                  onChange={(e) => {
                    put({ entityType: e.target.value });
                    commit("entityType", { entityType: e.target.value });
                  }}
                >
                  <option value="">Not set</option>
                  {ENTITY_TYPES.map(([key, label]) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
                </select>
              )}
            </AutoField>
            <AutoField label="Date of incorporation" status={status("incorporatedOn")} hint={!v.incorporatedOn && d.foundedYear ? `Founded in ${d.foundedYear}. Add the exact date.` : undefined}>
              {(p) => (
                <Input
                  {...p}
                  type="date"
                  value={v.incorporatedOn}
                  max={new Date().toISOString().slice(0, 10)}
                  className="num"
                  onChange={(e) => put({ incorporatedOn: e.target.value })}
                  {...saveOn((x) => commit("incorporatedOn", { incorporatedOn: x }, incorporatedOnError(x)))}
                />
              )}
            </AutoField>
          </div>
        </Section>

        <Section title="Registration numbers" hint="Company identifiers only. Spaces are removed and letters capitalised as you leave a field.">
          <div className="grid gap-4 min-[640px]:grid-cols-2">
            {id("taxId", "GSTIN", "29ABCDE1234F1Z5", 20)}
            {id("pan", "Company PAN", "ABCDE1234F", 12)}
            {id("tan", "TAN", "BLRA12345B", 12)}
            {isCompanyEntity(v.entityType) ? id("cin", "CIN", "U72900KA2019PTC123456", 25) : null}
            {isLlp(v.entityType) ? id("llpin", "LLPIN", "AAB-1234", 10) : null}
            {id("udyam", "Udyam (MSME) number", "UDYAM-KA-03-0012345", 24, "Optional")}
          </div>
        </Section>

        <Section title="Registered address">
          <AddressFields
            value={v.address}
            onChange={(address) => put({ address })}
            save={(k, address, error) => commit(`address.${k}`, { address }, error)}
            status={status}
            warnings={{ state: warnings["address.state"] }}
          />
        </Section>
      </fieldset>
    </div>
  );
}
