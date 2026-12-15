"use client";

/*
 * Settings ▸ Organisation ▸ Billing details (docs/org-settings-spec.md §2.4): the name, email, address and GSTIN the
 * company's documents carry. Blank fields fall back to Company details, shown as placeholders. Each field saves
 * as you leave it. Server: saveOrgBilling (src/server/org-details-actions.ts).
 */
import Link from "next/link";
import { useState } from "react";
import { companyIssues, gstinError, normId, type Billing } from "@/lib/org";
import { saveOrgBilling } from "@/server/org-details-actions";
import { Input } from "@/components/ui/Input";
import { AddressFields, AutoField, READ_ONLY_NOTE, Section, Switch, saveOn, useAutosave, type Address } from "./autosave";

export function OrgBillingForm({ billing, company, canManage }: { billing: Billing; company: { name: string; taxId?: string; address?: Address }; canManage: boolean }) {
  const initial = {
    name: billing.name ?? "",
    email: billing.email ?? "",
    sameAddress: billing.sameAddress ?? true,
    address: (billing.address ?? {}) as Address,
    taxId: billing.taxId ?? "",
  };
  const [v, setV] = useState(initial);
  const { status, commit } = useAutosave(initial, (patch) => saveOrgBilling(patch as Parameters<typeof saveOrgBilling>[0]), !canManage);
  const put = (patch: Partial<typeof initial>) => setV((o) => ({ ...o, ...patch }));
  const registered = [company.address?.line1, company.address?.city, company.address?.state, company.address?.postalCode].filter(Boolean).join(", ");

  return (
    <div className="flex flex-col gap-8">
      <p className="text-sm text-ink-3">
        Printed on the invoices and documents this organisation issues. No payments are taken here.{canManage ? null : ` ${READ_ONLY_NOTE}`}
      </p>
      <fieldset disabled={!canManage} className="contents">
        <Section title="Billing contact">
          <div className="grid gap-4 min-[640px]:grid-cols-2">
            <AutoField label="Billing name" status={status("name")}>
              {(p) => (
                <Input
                  {...p}
                  value={v.name}
                  placeholder={company.name}
                  maxLength={200}
                  autoComplete="organization"
                  onChange={(e) => put({ name: e.target.value })}
                  {...saveOn((x) => commit("name", { name: x.trim() }))}
                />
              )}
            </AutoField>
            <AutoField label="Billing email" status={status("email")}>
              {(p) => (
                <Input
                  {...p}
                  type="email"
                  value={v.email}
                  maxLength={254}
                  autoComplete="email"
                  spellCheck={false}
                  onChange={(e) => put({ email: e.target.value })}
                  {...saveOn((x) => commit("email", { email: x.trim() }))}
                />
              )}
            </AutoField>
            <AutoField
              label="GSTIN for billing"
              status={status("taxId")}
              hint={companyIssues({ taxId: v.taxId, address: v.sameAddress ? company.address : v.address }).warnings["address.state"] ?? "Blank uses the company GSTIN. Use another for a branch in a different state."}
            >
              {(p) => (
                <Input
                  {...p}
                  value={v.taxId}
                  placeholder={company.taxId || "29ABCDE1234F1Z5"}
                  maxLength={20}
                  spellCheck={false}
                  autoCapitalize="characters"
                  className="num uppercase placeholder:normal-case"
                  onChange={(e) => put({ taxId: e.target.value })}
                  {...saveOn((raw) => {
                    const x = normId(raw);
                    put({ taxId: x });
                    commit("taxId", { taxId: x }, gstinError(x));
                  })}
                />
              )}
            </AutoField>
          </div>
        </Section>

        <Section title="Billing address">
          <AutoField
            label="Same as registered address"
            status={status("sameAddress")}
            hint={
              v.sameAddress ? (
                <>
                  {registered || "No registered address yet."}{" "}
                  <Link href="/settings/organisation/company" className="text-ink-2 underline underline-offset-2 hover:text-ink">
                    Edit in Company details
                  </Link>
                </>
              ) : undefined
            }
          >
            {(p) => (
              <Switch
                id={p.id}
                aria-describedby={p["aria-describedby"]}
                checked={v.sameAddress}
                onChange={(on) => {
                  put({ sameAddress: on });
                  commit("sameAddress", { sameAddress: on });
                }}
              />
            )}
          </AutoField>
          {v.sameAddress ? null : (
            <AddressFields value={v.address} onChange={(address) => put({ address })} save={(k, address, error) => commit(`address.${k}`, { address }, error)} status={status} />
          )}
        </Section>
      </fieldset>
    </div>
  );
}
