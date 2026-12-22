"use client";
import { useTranslations } from "next-intl";
import { IconButton } from "@/components/ui/Button";
import { IconGear } from "@/components/ui/icons";
import { Popover } from "@/components/ui/Popover";
import { Segmented } from "@/components/ui/Segmented";
import { Switch } from "@/components/ui/Switch";
import type { CalendarPrefs } from "@/server/calendar/range";
import type { ReactNode } from "react";
import { SecondZone } from "./SecondZone";
import { TaskTableSelect } from "./TaskTableSelect";
import { EventDefaultsForm, WorkingHours } from "./WorkingHours";

const Row = ({ label, children }: { label: string; children: ReactNode }) => (
  <label className="flex items-center justify-between gap-4 py-1.5 text-sm text-ink">
    <span>{label}</span>
    {children}
  </label>
);

/** The gear: week start, weekends, declined events, second time zone, then the person's working hours and new-event defaults. */
export function SettingsMenu({ prefs, onChange }: { prefs: CalendarPrefs; onChange: (p: Partial<CalendarPrefs>) => void }) {
  const t = useTranslations("calendar.settings");
  return (
    <Popover align="end" className="max-h-[min(36rem,calc(100dvh-6rem))] w-[34rem] max-w-[calc(100vw-1.5rem)] overflow-y-auto" trigger={<IconButton label={t("title")} icon={<IconGear size={16} />} />}>
      <div className="flex flex-col divide-y divide-line-faint">
        <Row label={t("weekStarts")}>
          <Segmented label={t("weekStarts")} size="sm" value={String(prefs.weekStartsOn)} onChange={(v) => onChange({ weekStartsOn: v === "0" ? 0 : 1 })} options={[{ value: "1", label: t("monday") }, { value: "0", label: t("sunday") }]} />
        </Row>
        <Row label={t("weekends")}>
          <Switch checked={prefs.showWeekends} onChange={(e) => onChange({ showWeekends: e.target.checked })} />
        </Row>
        <Row label={t("declined")}>
          <Switch checked={prefs.showDeclined} onChange={(e) => onChange({ showDeclined: e.target.checked })} />
        </Row>
        <div className="flex flex-col gap-1.5 py-1.5">
          <span className="text-sm text-ink">{t("secondZone")}</span>
          <SecondZone value={prefs.secondaryTimezone} onChange={(z) => onChange({ secondaryTimezone: z })} />
        </div>
        <Row label={t("taskTable")}>
          <span className="flex flex-col items-end gap-1"><TaskTableSelect className="max-w-56" /></span>
        </Row>
        <div className="py-2"><WorkingHours /></div>
        <div className="py-2"><EventDefaultsForm /></div>
      </div>
    </Popover>
  );
}
