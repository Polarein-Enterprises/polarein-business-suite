import { CalendarPage } from "@/components/calendar/CalendarPage";
import { calendarPageUser } from "@/server/calendar/page-gate";
import { getCalendarSetup } from "@/server/calendar/range";

export const metadata = { title: "Calendar" };

/** 7.4 Calendar (PBS-7.4.1): the person's own events, meetings and table items in four views. Guests go back to Home. */
export default async function Calendar() {
  const user = await calendarPageUser();
  return <CalendarPage setup={await getCalendarSetup(user)} />;
}
