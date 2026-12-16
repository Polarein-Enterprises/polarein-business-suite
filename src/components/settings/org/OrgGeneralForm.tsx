"use client";

/*
 * Settings ▸ Organisation ▸ General (docs/org-settings-spec.md §2.4): name, icon or logo, contact, time zone,
 * currency, financial year and working hours. Legal name, address and identifiers live on Company details.
 * Each field saves as you leave it; members see it read-only. Server: saveOrgGeneral (src/server/org-details-actions.ts).
 */
import { useState, useSyncExternalStore } from "react";
import { CURRENCIES, fyLabel, MONTHS, ORG_DEFAULTS, WEEKDAYS, type Weekday } from "@/lib/org";
import type { OrgGeneral } from "@/server/org";
import { saveOrgGeneral } from "@/server/org-details-actions";
import { OrgMark } from "@/components/shell/WorkspaceMenu";
import { IconPicker, type IconValue } from "@/components/ui/IconPicker";
import { Input, Textarea } from "@/components/ui/Input";
import { AutoField, READ_ONLY_NOTE, Section, saveOn, selectClass, useAutosave } from "./autosave";

// Kept for imports from before the shared module.
export { READ_ONLY_NOTE, Section, selectClass } from "./autosave";

// Time zones differ between the server's ICU and the browser's, so the list is client-only (empty on the server).
let zones: string[] | undefined;
const noop = () => () => {};
const getZones = () => (zones ??= Intl.supportedValuesOf("timeZone"));
const noZones: string[] = [];

type DetailKey = "description" | "website" | "email" | "phone";
const send = (patch: Record<string, unknown>) => {
  const { name, timezone, currency, ...details } = patch as Record<string, string | undefined>;
  return saveOrgGeneral({ name, timezone, currency, ...(Object.keys(details).length ? { details } : {}) } as Parameters<typeof saveOrgGeneral>[0]);
};

export function OrgGeneralForm({ org }: { org: OrgGeneral }) {
  const ro = !org.canManage;
  const d = org.details;
  const initial = {
    name: org.name,
    icon: d.icon ?? null,
    logoUrl: d.logoUrl ?? null,
    description: d.description ?? "",
    website: d.website ?? "",
    email: d.email ?? "",
    phone: d.phone ?? "",
    timezone: org.timezone,
    currency: org.currency,
    fyStartMonth: d.fyStartMonth ?? ORG_DEFAULTS.fyStartMonth,
    workingDays: d.workingDays ?? ORG_DEFAULTS.workingDays,
    workStart: d.workStart ?? ORG_DEFAULTS.workStart,
    workEnd: d.workEnd ?? ORG_DEFAULTS.workEnd,
  };
  const [v, setV] = useState(initial);
  const put = (patch: Partial<typeof initial>) => setV((o) => ({ ...o, ...patch }));
  const { status, commit } = useAutosave(initial, send, ro);
  const tz = useSyncExternalStore(noop, getZones, () => noZones);
  const localeHint = "Tables and dates use these unless a person or view picks their own.";
  const fy = v.fyStartMonth;
  const fyHint = `${fyLabel(new Date(), fy)} runs ${MONTHS[fy - 1]}–${MONTHS[(fy + 10) % 12]}.`;

  const text = (k: DetailKey, label: string, extra: Record<string, unknown>, className?: string) => (
    <AutoField label={label} status={status(k)} className={className}>
      {(p) => <Input {...p} {...extra} value={v[k]} onChange={(e) => put({ [k]: e.target.value })} {...saveOn((x) => commit(k, { [k]: x.trim() }))} />}
    </AutoField>
  );
  const time = (k: "workStart" | "workEnd", label: string) => (
    <AutoField label={label} status={status(k)}>
      {(p) => (
        <Input
          {...p}
          type="time"
          value={v[k]}
          className="num"
          onChange={(e) => put({ [k]: e.target.value })}
          {...saveOn((x) => {
            const [start, end] = k === "workStart" ? [x, v.workEnd] : [v.workStart, x];
            commit(k, { [k]: x }, !x ? "Pick a time." : start >= end ? "Working hours must end after they start." : null);
          })}
        />
      )}
    </AutoField>
  );

  return (
    <div className="flex flex-col gap-8">
      {ro ? <p className="text-sm text-ink-3">{READ_ONLY_NOTE}</p> : null}
      <fieldset disabled={ro} className="contents">
        <Section title="Identity">
          <div className="flex items-end gap-4">
            <IconPicker
              value={{ emoji: v.icon, url: v.logoUrl }}
              onChange={(x: IconValue) => {
                put({ icon: x.emoji, logoUrl: x.url });
                commit("name", { icon: x.emoji, logoUrl: x.url }); // "Saved" or a refusal shows beside Name
              }}
              trigger={
                <button
                  type="button"
                  aria-label="Change logo or icon"
                  className="grid size-14 shrink-0 place-items-center rounded-md border border-line-input bg-field transition-colors hover:border-line-strong hover:bg-hover focus-visible:outline-3 focus-visible:outline-(--accent-ring) disabled:pointer-events-none disabled:opacity-50"
                >
                  <OrgMark name={v.name} logoUrl={v.logoUrl ?? undefined} icon={v.icon ?? undefined} size={32} />
                </button>
              }
            />
            <AutoField label="Name" status={status("name")} className="flex-1">
              {(p) => (
                <Input
                  {...p}
                  value={v.name}
                  maxLength={80}
                  autoComplete="organization"
                  onChange={(e) => put({ name: e.target.value })}
                  {...saveOn((x) => commit("name", { name: x.trim() }, x.trim() ? null : "Give the organisation a name."))}
                />
              )}
            </AutoField>
          </div>
          <AutoField label="Short description" status={status("description")}>
            {(p) => <Textarea {...p} value={v.description} maxLength={500} onChange={(e) => put({ description: e.target.value })} {...saveOn((x) => commit("description", { description: x.trim() }))} />}
          </AutoField>
        </Section>

        <Section title="Contact">
          <div className="grid gap-4 min-[640px]:grid-cols-2">
            {text("website", "Website", { type: "url", maxLength: 200, placeholder: "https://example.com", spellCheck: false }, "min-[640px]:col-span-2")}
            {text("email", "Email", { type: "email", maxLength: 254, autoComplete: "email", spellCheck: false })}
            {text("phone", "Phone", { type: "tel", maxLength: 30, autoComplete: "tel" })}
          </div>
        </Section>

        <Section title="Locale & work">
          <div className="grid gap-4 min-[640px]:grid-cols-2">
            <AutoField label="Time zone" hint={localeHint} status={status("timezone")}>
              {(p) => (
                <Input
                  {...p}
                  list="org-timezones"
                  value={v.timezone}
                  placeholder="Asia/Kolkata (default)"
                  spellCheck={false}
                  autoComplete="off"
                  onChange={(e) => put({ timezone: e.target.value })}
                  {...saveOn((x) => commit("timezone", { timezone: x.trim() }))}
                />
              )}
            </AutoField>
            <datalist id="org-timezones">
              {tz.map((z) => (
                <option key={z} value={z} />
              ))}
            </datalist>
            <AutoField label="Default currency" hint={localeHint} status={status("currency")}>
              {(p) => (
                <select
                  {...p}
                  value={v.currency}
                  className={selectClass}
                  onChange={(e) => {
                    put({ currency: e.target.value });
                    commit("currency", { currency: e.target.value });
                  }}
                >
                  <option value="">Built-in default (INR)</option>
                  {CURRENCIES.map(([c, label]) => (
                    <option key={c} value={c}>
                      {label}
                    </option>
                  ))}
                </select>
              )}
            </AutoField>
            <AutoField label="Financial year starts in" hint={fyHint} status={status("fyStartMonth")}>
              {(p) => (
                <select
                  {...p}
                  value={fy}
                  className={selectClass}
                  onChange={(e) => {
                    const m = Number(e.target.value);
                    put({ fyStartMonth: m });
                    commit("fyStartMonth", { fyStartMonth: m });
                  }}
                >
                  {MONTHS.map((m, i) => (
                    <option key={m} value={i + 1}>
                      {m}
                    </option>
                  ))}
                </select>
              )}
            </AutoField>
          </div>
          <fieldset className="relative flex flex-col gap-1.5">
            <legend className="mb-1.5 text-sm font-medium text-ink-2">Working days</legend>
            <span role="status" className="absolute top-0 right-0 text-sm text-ink-3">
              {status("workingDays").saved ? "Saved" : ""}
            </span>
            <div className="flex flex-wrap gap-1.5">
              {WEEKDAYS.map(([day, label]) => (
                <label
                  key={day}
                  className="inline-flex h-8 min-w-12 cursor-pointer items-center justify-center rounded-sm border border-line-input px-2.5 text-sm text-ink-2 transition-colors select-none hover:bg-hover has-checked:border-accent has-checked:bg-accent-soft has-checked:text-ink has-focus-visible:outline-3 has-focus-visible:outline-(--accent-ring) has-disabled:pointer-events-none has-disabled:opacity-50"
                >
                  <input
                    type="checkbox"
                    checked={v.workingDays.includes(day)}
                    onChange={(e) => {
                      // Kept in week order.
                      const days = WEEKDAYS.map((w) => w[0]).filter((w) => (w === day ? e.target.checked : v.workingDays.includes(w))) as Weekday[];
                      put({ workingDays: days });
                      commit("workingDays", { workingDays: days });
                    }}
                    className="sr-only"
                  />
                  {label}
                </label>
              ))}
            </div>
            {status("workingDays").error ? <p className="text-sm text-danger-ink">{status("workingDays").error}</p> : null}
          </fieldset>
          <div className="grid grid-cols-2 gap-4 min-[640px]:max-w-sm">
            {time("workStart", "Work starts")}
            {time("workEnd", "Work ends")}
          </div>
        </Section>
      </fieldset>
    </div>
  );
}
