"use client";

/* Settings ▸ Organisation ▸ Billing details: the name, email, address and tax ID invoices carry. Server: saveOrgBilling. */
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import type { Billing } from "@/lib/org";
import { saveOrgBilling } from "@/server/org-actions";
import { Field, Input } from "@/components/ui/Input";
import { AddressFields, READ_ONLY_NOTE, SaveBar, Section, readAddress, text } from "./OrgGeneralForm";

export function OrgBillingForm({ billing, canManage }: { billing: Billing; canManage: boolean }) {
  const router = useRouter();
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState(false);
  const [pending, start] = useTransition();
  return (
    <form
      className="flex flex-col gap-8"
      onChange={() => setSaved(false)}
      onSubmit={(e) => {
        e.preventDefault();
        if (!canManage) return;
        const f = new FormData(e.currentTarget);
        start(async () => {
          const r = await saveOrgBilling({ name: text(f, "name"), email: text(f, "email"), address: readAddress(f), taxId: text(f, "taxId") });
          setError(r.ok ? undefined : r.error);
          setSaved(r.ok);
          if (r.ok) router.refresh();
        });
      }}
    >
      <p className="text-sm text-ink-3">
        Invoice details for this organisation. No payments are taken here.{canManage ? null : ` ${READ_ONLY_NOTE}`}
      </p>
      <fieldset disabled={!canManage} className="contents">
        <Section title="Billing contact">
          <div className="grid gap-4 min-[640px]:grid-cols-2">
            <Field label="Billing name">{(p) => <Input {...p} name="name" defaultValue={billing.name ?? ""} maxLength={200} autoComplete="organization" />}</Field>
            <Field label="Billing email">{(p) => <Input {...p} name="email" type="email" defaultValue={billing.email ?? ""} maxLength={254} autoComplete="email" spellCheck={false} />}</Field>
            <Field label="Tax ID">{(p) => <Input {...p} name="taxId" defaultValue={billing.taxId ?? ""} maxLength={20} spellCheck={false} />}</Field>
          </div>
        </Section>
        <Section title="Billing address">
          <AddressFields value={billing.address} />
        </Section>
      </fieldset>
      {canManage ? <SaveBar pending={pending} saved={saved} error={error} /> : null}
    </form>
  );
}
