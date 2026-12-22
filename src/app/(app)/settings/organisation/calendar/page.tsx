import { CalendarSettings } from "@/components/settings/CalendarSettings";
import { orgPageUser } from "@/server/org-gate";

export const metadata = { title: "Calendar" };

/** Settings ▸ Organisation ▸ Calendar: shared push calendars, owners and admins (PBS-7.4.5, task T9). */
export default async function OrgCalendarPage() {
  await orgPageUser("calendar");
  return <CalendarSettings />;
}
