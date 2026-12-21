import { CalendarPage } from "@/components/calendar/CalendarPage";
import { calendarPageUser, calendarZone } from "@/server/calendar/page-gate";

export const metadata = { title: "Calendar" };

/** 7.4 Calendar (PBS-7.4.1). T0: the shell with sample items; the Google and table data arrive in T1 to T5. */
export default async function Calendar() {
  const user = await calendarPageUser();
  return <CalendarPage timeZone={await calendarZone(user)} />;
}
