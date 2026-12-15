"use client";

/*
 * Settings ▸ Organisation controls (docs/org-settings-spec.md §2.1): text fields save on blur and on Enter, selects
 * and toggles on change, a quiet "Saved" beside the field for 1.5 s, refusals inline in text-danger-ink. No Save button.
 */
import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { INDIAN_STATES, pinError, type OrgAddress } from "@/lib/org";
import type { OrgResult } from "@/server/org-run";
import { Field, Input, fieldClass } from "@/components/ui/Input";
import { cx } from "@/components/ui/cx";

export const selectClass = cx(fieldClass, "border-line-input h-11 px-2 text-base min-[768px]:h-8");
export const READ_ONLY_NOTE = "Only organisation owners and admins can change these.";

/** A titled block of the form, hairline above, like ProfileSettings. */
export function Section({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }) {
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

type Status = { saved?: boolean; error?: string };
/** Compare values with blanks dropped, so "" and a missing key count as the same. */
const canon = (v: unknown) => JSON.stringify(v ?? "", (_, x) => (x === "" ? undefined : x));

/**
 * Per-field saving. `commit(field, patch, send, error)` sends `patch` unless every key in it equals what was last
 * saved (`initial` to start), or shows `error` (a client-side check) without sending. `field` is where the
 * "Saved" or the refusal shows.
 */
type Patch = Record<string, unknown>;
export function useAutosave(initial: Patch, send: (patch: Patch) => Promise<OrgResult>, readOnly = false) {
  const last = useRef(new Map(Object.entries(initial).map(([k, v]) => [k, canon(v)])));
  const timers = useRef(new Map<string, number>());
  const [status, setStatus] = useState<Record<string, Status>>({});
  const set = (field: string, s: Status) => setStatus((m) => ({ ...m, [field]: s }));

  function commit(field: string, patch: Patch, error?: string | null) {
    if (readOnly) return;
    const entries = Object.entries(patch);
    if (error) return set(field, { error });
    if (entries.every(([k, v]) => last.current.get(k) === canon(v))) return set(field, {});
    send(patch)
      .catch(() => ({ ok: false as const, error: "Couldn't save. Check your connection and try again." }))
      .then((r) => {
        if (!r.ok) return set(field, { error: r.error });
        for (const [k, v] of entries) last.current.set(k, canon(v));
        // Clear refusals on every field this save covered (e.g. the PAN once the GSTIN matches it).
        setStatus((m) => {
          const next = { ...m, [field]: { saved: true } };
          for (const f of Object.keys(next)) if (f !== field && entries.some(([k]) => f === k || f.startsWith(`${k}.`))) next[f] = {};
          return next;
        });
        clearTimeout(timers.current.get(field));
        timers.current.set(field, window.setTimeout(() => setStatus((m) => (m[field]?.saved ? { ...m, [field]: {} } : m)), 1500));
      });
  }
  return { status: (field: string) => status[field] ?? {}, commit };
}

/** onBlur / onKeyDown props: Enter in a one-line input saves (focus stays), leaving the field saves. */
export const saveOn = (save: (value: string) => void) => ({
  onBlur: (e: { currentTarget: { value: string } }) => save(e.currentTarget.value),
  onKeyDown: (e: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (e.key === "Enter" && e.currentTarget instanceof HTMLInputElement && !e.nativeEvent.isComposing) {
      e.preventDefault();
      save(e.currentTarget.value);
    }
  },
});

/** Field with the "Saved" note at the right of its label row; `status.error` shows as the field's error. */
export function AutoField({ status, className, ...p }: Omit<Parameters<typeof Field>[0], "error"> & { status: Status }) {
  return (
    <div className={cx("relative min-w-0", className)}>
      <Field {...p} error={status.error} />
      <span role="status" className="absolute top-0 right-0 text-sm text-ink-3">
        {status.saved ? "Saved" : ""}
      </span>
    </div>
  );
}

/** On/off switch: a native checkbox (role="switch") drawn as a track and knob, as in SettingsEditor. */
export function Switch(p: { id?: string; checked: boolean; onChange: (on: boolean) => void; "aria-describedby"?: string }) {
  return (
    <input
      id={p.id}
      type="checkbox"
      role="switch"
      aria-describedby={p["aria-describedby"]}
      checked={p.checked}
      onChange={(e) => p.onChange(e.target.checked)}
      className="relative block h-5 w-8 shrink-0 cursor-pointer appearance-none rounded-full bg-line-strong transition-colors before:absolute before:top-0.5 before:left-0.5 before:size-4 before:rounded-full before:bg-white before:shadow-xs before:transition-transform checked:bg-accent checked:before:translate-x-3 hover:bg-line-input checked:hover:bg-accent-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--accent-mark) disabled:pointer-events-none disabled:opacity-50"
    />
  );
}

export type Address = OrgAddress;
type AddressKey = keyof Address;
const isIndia = (c?: string) => !c?.trim() || c.trim().toLowerCase() === "india";

/**
 * The §4 address: State is a select of the states and UTs with their GST codes when the country is India, the PIN
 * code is checked as you leave it. Each change saves the whole address (`save`).
 */
export function AddressFields({
  value,
  onChange,
  save,
  status,
  warnings = {},
}: {
  value: Address;
  onChange: (a: Address) => void;
  save: (field: AddressKey, a: Address, error?: string | null) => void;
  status: (field: string) => Status;
  warnings?: Partial<Record<AddressKey, string>>;
}) {
  const put = (k: AddressKey, v: string) => ({ ...value, [k]: v });
  const india = isIndia(value.country);
  const text = (k: AddressKey, label: string, auto: string, max: number, wide = false, check?: (a: Address) => string | null) => (
    <AutoField label={label} status={status(`address.${k}`)} hint={warnings[k]} className={wide ? "min-[640px]:col-span-2" : undefined}>
      {(p) => (
        <Input
          {...p}
          value={value[k] ?? ""}
          maxLength={max}
          autoComplete={auto}
          placeholder={k === "country" ? "India" : undefined}
          onChange={(e) => onChange(put(k, e.target.value))}
          {...saveOn((v) => {
            const a = put(k, k === "postalCode" && india ? v.replace(/\s+/g, "") : v.trim());
            onChange(a);
            save(k, a, check?.(a));
          })}
        />
      )}
    </AutoField>
  );
  const state = value.state ?? "";
  return (
    <div className="grid gap-4 min-[640px]:grid-cols-2">
      {text("line1", "Address line 1", "address-line1", 200, true)}
      {text("line2", "Address line 2", "address-line2", 200, true)}
      {text("city", "City", "address-level2", 100)}
      {india ? (
        <AutoField label="State" status={status("address.state")} hint={warnings.state}>
          {(p) => (
            <select
              {...p}
              value={state}
              autoComplete="address-level1"
              onChange={(e) => {
                const a = put("state", e.target.value);
                onChange(a);
                save("state", a);
              }}
              className={selectClass}
            >
              <option value="">Pick a state</option>
              {/* A stored name that isn't on the list (older data) still shows. */}
              {state && !INDIAN_STATES.some((s) => s[1] === state) ? <option value={state}>{state}</option> : null}
              {INDIAN_STATES.map(([code, name]) => (
                <option key={code} value={name}>
                  {code} · {name}
                </option>
              ))}
            </select>
          )}
        </AutoField>
      ) : (
        text("state", "State / region", "address-level1", 100)
      )}
      {text("postalCode", india ? "PIN code" : "Postal code", "postal-code", 20, false, (a) =>
        india ? pinError(a.postalCode, a.country) : a.postalCode && !/^[A-Za-z0-9 -]+$/.test(a.postalCode) ? "Postal codes use letters, digits, spaces and hyphens." : null,
      )}
      {text("country", "Country", "country-name", 100)}
    </div>
  );
}
