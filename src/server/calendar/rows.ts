import "server-only";
import type { CalendarItemData } from "@/components/calendar/CalendarItem";
import type { Range, SourceStatus } from "@/lib/calendar/contracts";
import type { CalendarUser } from "./action";

/** Table items from the person's switched-on sources, through their own access only (PBS-7.4.2, task T5). Stub until T5. */
export async function tableItemsInRange(_user: CalendarUser, _range: Range): Promise<{ items: CalendarItemData[]; sources: SourceStatus[] }> {
  return { items: [], sources: [] };
}
