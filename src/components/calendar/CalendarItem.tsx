import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { IconTable, IconVideo } from "@/components/ui/icons";
import { ServiceLogo } from "@/components/ui/ServiceLogo";
import type { OptionColor } from "@/lib/props/types";

/**
 * One calendar item (docs/calendar/DESIGN-7.4.md §2): a solid fill in the item's colour (a dot in month rows), title, time, and a glyph slot
 * so colour is never the only signal. Every grid view draws its events through this one component; the box itself
 * (fill, bar, dashed or struck) comes from calendar.css via the classes `itemClass` returns.
 */
import type { ItemRef } from "@/lib/calendar/contracts";

export type CalendarItemKind = "event" | "table" | "meeting" | "busy";
export type CalendarItemData = {
  id: string;
  kind: CalendarItemKind;
  title: string;
  /** An instant ("2026-12-21T10:00:00+05:30") or, when allDay, a date ("2026-12-21"). */
  start: string;
  end?: string;
  allDay: boolean;
  /** One of the ten tag colours (src/lib/props/registry.ts OPTION_COLORS). Fixed per kind where nothing was picked: src/lib/calendar/colour.ts KIND_COLOUR. */
  colour: OptionColor;
  meet?: boolean;
  tentative?: boolean;
  declined?: boolean;
  /** Dragging and resizing: Google events with can_edit, table rows with Edit access. */
  editable?: boolean;
  /** The call link (already through safeHref) and the "where from" line, for Join on the phone agenda and My day. */
  joinUrl?: string;
  /** A held meeting's one line from its notes (read from the stored notes; owner and attendees only). */
  summary?: string;
  sourceLine?: string;
  /** Where the item comes from, so the page knows which drawer opens and which action a drag calls (src/lib/calendar/contracts.ts). */
  ref?: ItemRef;
};

/** Classes for the event box; plain names, styled in calendar.css. */
export const itemClass = (d: Pick<CalendarItemData, "kind" | "colour" | "tentative" | "declined">) =>
  ["pbs-cal-item", `pbs-cal-c-${d.colour}`, `pbs-cal-k-${d.kind}`, d.tentative && "pbs-cal-tentative", d.declined && "pbs-cal-declined"].filter(Boolean).join(" ");

function Glyph({ d }: { d: CalendarItemData }): ReactNode {
  if (d.kind === "table") return <IconTable size={14} className="pbs-cal-glyph" />;
  if (d.kind === "meeting") return <IconVideo size={14} className="pbs-cal-glyph" />;
  if (d.kind === "event" && d.meet) return <ServiceLogo id="google_meet" size={16} decorative className="pbs-cal-glyph" />;
  return null;
}

export function CalendarItem({ item, timeText, timeClass, titleClass }: { item: CalendarItemData; timeText: string; timeClass: string; titleClass: string }) {
  const t = useTranslations("calendar.common");
  return (
    <>
      <div className="pbs-cal-head">
        <Glyph d={item} />
        <div className={titleClass}>{item.title || (item.id ? t("noTitle") : t("newEvent"))}</div>
      </div>
      {timeText ? <div className={timeClass}>{timeText}</div> : null}
      {item.summary && item.end && Date.parse(item.end) < Date.now() ? <div className="pbs-cal-sum" title={item.summary}>{item.summary}</div> : null}
    </>
  );
}
