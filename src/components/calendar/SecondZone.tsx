"use client";
import { Input } from "@/components/ui/Input";
import { isTimeZone } from "@/lib/appearance";
import { useState } from "react";

/** The picker for the optional second time column: an IANA name from the list, empty to turn it off. */
export function SecondZone({ value, onChange }: { value: string | null; onChange: (zone: string | null) => void }) {
  const [draft, setDraft] = useState(value ?? "");
  const bad = draft.trim() !== "" && !isTimeZone(draft);
  return (
    <div className="flex flex-col gap-1">
      <Input
        aria-label="Second time zone"
        aria-invalid={bad || undefined}
        list="pbs-cal-zones"
        placeholder="None, e.g. Europe/London"
        value={draft}
        spellCheck={false}
        onChange={(e) => {
          const v = e.target.value;
          setDraft(v);
          if (!v.trim()) onChange(null);
          else if (isTimeZone(v)) onChange(v.trim());
        }}
      />
      <datalist id="pbs-cal-zones">{Intl.supportedValuesOf("timeZone").map((z) => <option key={z} value={z} />)}</datalist>
      {bad ? <span className="text-xs text-danger-ink">Use a name like Europe/London.</span> : null}
    </div>
  );
}
