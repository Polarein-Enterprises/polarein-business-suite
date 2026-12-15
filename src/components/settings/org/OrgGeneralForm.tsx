"use client";

/*
 * Settings ▸ Organisation ▸ General: identity, contact, address, tax and locale & work for the current organisation.
 * One form, one Save. Members see it read-only. Server: saveOrgGeneral (src/server/org-actions.ts).
 */
import { useRouter } from "next/navigation";
import { useState, useSyncExternalStore, useTransition, type ReactNode } from "react";
import { CURRENCIES, MONTHS, ORG_DEFAULTS, WEEKDAYS, type OrgAddress, type Weekday } from "@/lib/org";
import type { OrgGeneral } from "@/server/org";
import { saveOrgGeneral } from "@/server/org-actions";
import { OrgMark } from "@/components/shell/WorkspaceMenu";
import { Button } from "@/components/ui/Button";
import { IconPicker, type IconValue } from "@/components/ui/IconPicker";
import { Field, Input, Textarea, fieldClass } from "@/components/ui/Input";
import { cx } from "@/components/ui/cx";

export const selectClass = cx(fieldClass, "border-line-input h-11 px-2 text-base min-[768px]:h-8");
export const READ_ONLY_NOTE = "Only organisation owners and admins can change these.";

/** A titled block of the form, hairline above, like ProfileSettings. */
export function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-4 border-t border-line pt-6">
      <div className="flex flex-col gap-0.5">
        <h2 className="text-md font-semibold text-ink">{title}</h2>
        {hint ? <p className="text-sm text-ink-3">{hint}</p> : null}
      </div>
      {children}
    </section>
  );
}

/** Address inputs named address.<key>; read back with readAddress. */
export function AddressFields({ value }: { value?: OrgAddress }) {
  const f = (k: keyof OrgAddress, label: string, auto: string, max: number, wide = false) => (
    <Field label={label} className={wide ? "min-[640px]:col-span-2" : undefined}>
      {(p) => <Input {...p} name={`address.${k}`} defaultValue={value?.[k] ?? ""} maxLength={max} autoComplete={auto} />}
    </Field>
  );
  return (
    <div className="grid gap-4 min-[640px]:grid-cols-2">
      {f("line1", "Address line 1", "address-line1", 200, true)}
      {f("line2", "Address line 2", "address-line2", 200, true)}
      {f("city", "City", "address-level2", 100)}
      {f("state", "State", "address-level1", 100)}
      {f("postalCode", "Postal code", "postal-code", 20)}
      {f("country", "Country", "country-name", 100)}
    </div>
  );
}

export const text = (f: FormData, k: string) => String(f.get(k) ?? "");
export const readAddress = (f: FormData): OrgAddress => ({
  line1: text(f, "address.line1"),
  line2: text(f, "address.line2"),
  city: text(f, "address.city"),
  state: text(f, "address.state"),
  postalCode: text(f, "address.postalCode"),
  country: text(f, "address.country"),
});

/** Save + status, sticky at the bottom of the form. */
export function SaveBar({ pending, saved, error }: { pending: boolean; saved: boolean; error?: string }) {
  return (
    <div className="sticky bottom-0 z-10 flex flex-wrap items-center gap-3 border-t border-line bg-canvas py-3">
      <Button type="submit" variant="primary" disabled={pending}>
        {pending ? "Saving…" : "Save"}
      </Button>
      {error ? (
        <p role="alert" className="text-sm text-danger-ink">
          {error}
        </p>
      ) : (
        <span role="status" className="text-sm text-ink-3">
          {saved ? "Saved" : ""}
        </span>
      )}
    </div>
  );
}

// Time zones differ between the server's ICU and the browser's, so the list is client-only (empty on the server).
let zones: string[] | undefined;
const noop = () => () => {};
const getZones = () => (zones ??= Intl.supportedValuesOf("timeZone"));
const noZones: string[] = [];

export function OrgGeneralForm({ org }: { org: OrgGeneral }) {
  const router = useRouter();
  const ro = !org.canManage;
  const d = org.details;
  const [icon, setIcon] = useState<IconValue>({ emoji: d.icon ?? null, url: d.logoUrl ?? null });
  const [name, setName] = useState(org.name);
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState(false);
  const [pending, start] = useTransition();
  const tz = useSyncExternalStore(noop, getZones, () => noZones);
  const days = d.workingDays ?? ORG_DEFAULTS.workingDays;
  const localeHint = "Tables and dates use these unless a person or view picks their own.";

  return (
    <form
      className="flex flex-col gap-8"
      onChange={() => setSaved(false)}
      onSubmit={(e) => {
        e.preventDefault();
        if (ro) return;
        const f = new FormData(e.currentTarget);
        const year = text(f, "foundedYear").trim();
        start(async () => {
          const r = await saveOrgGeneral({
            name,
            timezone: text(f, "timezone").trim(),
            currency: text(f, "currency"),
            details: {
              icon: icon.emoji,
              logoUrl: icon.url,
              legalName: text(f, "legalName"),
              description: text(f, "description"),
              industry: text(f, "industry"),
              foundedYear: year ? Number(year) : null,
              website: text(f, "website"),
              email: text(f, "email"),
              phone: text(f, "phone"),
              address: readAddress(f),
              taxId: text(f, "taxId"),
              cin: text(f, "cin"),
              fyStartMonth: Number(text(f, "fyStartMonth")),
              workingDays: f.getAll("workingDays") as Weekday[],
              workStart: text(f, "workStart") || undefined,
              workEnd: text(f, "workEnd") || undefined,
            },
          });
          setError(r.ok ? undefined : r.error);
          setSaved(r.ok);
          if (r.ok) router.refresh();
        });
      }}
    >
      {ro ? <p className="text-sm text-ink-3">{READ_ONLY_NOTE}</p> : null}
      <fieldset disabled={ro} className="contents">
        <Section title="Identity">
          <div className="flex items-end gap-4">
            <IconPicker
              value={icon}
              onChange={(v) => (setIcon(v), setSaved(false))}
              trigger={
                <button
                  type="button"
                  aria-label="Change logo or icon"
                  className="grid size-14 shrink-0 place-items-center rounded-md border border-line-input bg-field transition-colors hover:border-line-strong hover:bg-hover focus-visible:outline-3 focus-visible:outline-accent-soft disabled:pointer-events-none disabled:opacity-50"
                >
                  <OrgMark name={name} logoUrl={icon.url ?? undefined} icon={icon.emoji ?? undefined} size={32} />
                </button>
              }
            />
            <Field label="Name" className="min-w-0 flex-1">
              {(p) => <Input {...p} name="name" value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} autoComplete="organization" />}
            </Field>
          </div>
          <div className="grid gap-4 min-[640px]:grid-cols-2">
            <Field label="Legal name">{(p) => <Input {...p} name="legalName" defaultValue={d.legalName ?? ""} maxLength={200} />}</Field>
            <Field label="Industry">{(p) => <Input {...p} name="industry" defaultValue={d.industry ?? ""} maxLength={100} />}</Field>
            <Field label="Short description" className="min-[640px]:col-span-2">
              {(p) => <Textarea {...p} name="description" defaultValue={d.description ?? ""} maxLength={500} />}
            </Field>
            <Field label="Founded year">
              {(p) => <Input {...p} name="foundedYear" type="number" inputMode="numeric" min={1800} max={new Date().getFullYear() + 1} step={1} defaultValue={d.foundedYear ?? ""} className="num" />}
            </Field>
          </div>
        </Section>

        <Section title="Contact">
          <div className="grid gap-4 min-[640px]:grid-cols-2">
            <Field label="Website" className="min-[640px]:col-span-2">
              {(p) => <Input {...p} name="website" type="url" defaultValue={d.website ?? ""} maxLength={200} placeholder="https://example.com" spellCheck={false} />}
            </Field>
            <Field label="Email">{(p) => <Input {...p} name="email" type="email" defaultValue={d.email ?? ""} maxLength={254} autoComplete="email" spellCheck={false} />}</Field>
            <Field label="Phone">{(p) => <Input {...p} name="phone" type="tel" defaultValue={d.phone ?? ""} maxLength={30} autoComplete="tel" />}</Field>
          </div>
        </Section>

        <Section title="Address">
          <AddressFields value={d.address} />
        </Section>

        <Section title="Tax">
          <div className="grid gap-4 min-[640px]:grid-cols-2">
            <Field label="GSTIN / tax ID">{(p) => <Input {...p} name="taxId" defaultValue={d.taxId ?? ""} maxLength={20} spellCheck={false} />}</Field>
            <Field label="CIN" hint="Optional">
              {(p) => <Input {...p} name="cin" defaultValue={d.cin ?? ""} maxLength={25} spellCheck={false} />}
            </Field>
          </div>
        </Section>

        <Section title="Locale & work">
          <div className="grid gap-4 min-[640px]:grid-cols-2">
            <Field label="Time zone" hint={localeHint}>
              {(p) => <Input {...p} name="timezone" list="org-timezones" defaultValue={org.timezone} placeholder="Asia/Kolkata (default)" spellCheck={false} autoComplete="off" />}
            </Field>
            <datalist id="org-timezones">
              {tz.map((z) => (
                <option key={z} value={z} />
              ))}
            </datalist>
            <Field label="Default currency" hint={localeHint}>
              {(p) => (
                <select {...p} name="currency" defaultValue={org.currency} className={selectClass}>
                  <option value="">Built-in default (INR)</option>
                  {CURRENCIES.map(([v, label]) => (
                    <option key={v} value={v}>
                      {label}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            <Field label="Financial year starts in">
              {(p) => (
                <select {...p} name="fyStartMonth" defaultValue={d.fyStartMonth ?? ORG_DEFAULTS.fyStartMonth} className={selectClass}>
                  {MONTHS.map((m, i) => (
                    <option key={m} value={i + 1}>
                      {m}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          </div>
          <fieldset className="flex flex-col gap-1.5">
            <legend className="mb-1.5 text-sm font-medium text-ink-2">Working days</legend>
            <div className="flex flex-wrap gap-1.5">
              {WEEKDAYS.map(([v, label]) => (
                <label
                  key={v}
                  className="inline-flex h-8 min-w-12 cursor-pointer items-center justify-center rounded-sm border border-line-input px-2.5 text-sm text-ink-2 transition-colors select-none hover:bg-hover has-checked:border-accent has-checked:bg-accent-soft has-checked:text-ink has-focus-visible:outline-3 has-focus-visible:outline-accent-soft has-disabled:pointer-events-none has-disabled:opacity-50"
                >
                  <input type="checkbox" name="workingDays" value={v} defaultChecked={days.includes(v)} className="sr-only" />
                  {label}
                </label>
              ))}
            </div>
          </fieldset>
          <div className="grid grid-cols-2 gap-4 min-[640px]:max-w-sm">
            <Field label="Work starts">{(p) => <Input {...p} name="workStart" type="time" defaultValue={d.workStart ?? ORG_DEFAULTS.workStart} className="num" />}</Field>
            <Field label="Work ends">{(p) => <Input {...p} name="workEnd" type="time" defaultValue={d.workEnd ?? ORG_DEFAULTS.workEnd} className="num" />}</Field>
          </div>
        </Section>
      </fieldset>
      {ro ? null : <SaveBar pending={pending} saved={saved} error={error} />}
    </form>
  );
}
