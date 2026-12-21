"use client";
import { IconButton } from "@/components/ui/Button";
import { IconGear } from "@/components/ui/icons";
import { Popover } from "@/components/ui/Popover";
import { Segmented } from "@/components/ui/Segmented";
import { Switch } from "@/components/ui/Switch";
import type { CalendarPrefs } from "@/server/calendar/range";
import type { ReactNode } from "react";
import { SecondZone } from "./SecondZone";

const Row = ({ label, children }: { label: string; children: ReactNode }) => (
  <label className="flex items-center justify-between gap-4 py-1.5 text-sm text-ink">
    <span>{label}</span>
    {children}
  </label>
);

/** The gear: week start, weekends, declined events, second time zone. `slot` is where T8's working hours go. */
export function SettingsMenu({ prefs, onChange, slot }: { prefs: CalendarPrefs; onChange: (p: Partial<CalendarPrefs>) => void; slot?: ReactNode }) {
  return (
    <Popover align="end" className="w-80" trigger={<IconButton label="Calendar settings" icon={<IconGear size={16} />} />}>
      <div className="flex flex-col divide-y divide-line-faint">
        <Row label="Week starts on">
          <Segmented label="Week starts on" size="sm" value={String(prefs.weekStartsOn)} onChange={(v) => onChange({ weekStartsOn: v === "0" ? 0 : 1 })} options={[{ value: "1", label: "Monday" }, { value: "0", label: "Sunday" }]} />
        </Row>
        <Row label="Show weekends">
          <Switch checked={prefs.showWeekends} onChange={(e) => onChange({ showWeekends: e.target.checked })} />
        </Row>
        <Row label="Show declined events">
          <Switch checked={prefs.showDeclined} onChange={(e) => onChange({ showDeclined: e.target.checked })} />
        </Row>
        <div className="flex flex-col gap-1.5 py-1.5">
          <span className="text-sm text-ink">Second time zone</span>
          <SecondZone value={prefs.secondaryTimezone} onChange={(z) => onChange({ secondaryTimezone: z })} />
        </div>
        {slot}
      </div>
    </Popover>
  );
}
