"use client";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { Popover } from "@/components/ui/Popover";
import { zoneLabel } from "@/lib/calendar/zones";

/** "IST +5:30" beside the header; its popover names the zone and links to where the person sets it (CA-10). */
export function ZoneLabel({ timeZone }: { timeZone: string }) {
  const t = useTranslations("calendar.zone");
  return (
    <Popover
      align="end"
      className="w-64"
      trigger={
        <button type="button" aria-label={t("label", { zone: timeZone })} className="inline-flex h-7 items-center rounded-sm px-2 text-xs font-medium text-ink-3 hover:bg-hover hover:text-ink aria-expanded:bg-hover">
          {zoneLabel(timeZone)}
        </button>
      }
    >
      <div className="flex flex-col gap-1">
        <p className="font-medium text-ink">{timeZone.replaceAll("_", " ")}</p>
        <p className="text-ink-3">{zoneLabel(timeZone)}</p>
        <Link href="/settings/preferences" className="mt-2 font-medium text-accent-text hover:underline">{t("change")}</Link>
      </div>
    </Popover>
  );
}
