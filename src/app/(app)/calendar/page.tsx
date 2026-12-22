import { getTranslations } from "next-intl/server";
import { CalendarPage } from "@/components/calendar/CalendarPage";
import { calendarPageUser } from "@/server/calendar/page-gate";
import { getCalendarSetup } from "@/server/calendar/range";
import { loadMeetingFormContext } from "@/server/meetings/form-context";

export async function generateMetadata() {
  const t = await getTranslations("calendar.page");
  return { title: t("calendar") };
}

/** 7.4 Calendar (PBS-7.4.1): the person's own events, meetings and table items in four views. Guests go back to Home. */
export default async function Calendar() {
  const user = await calendarPageUser();
  const [setup, form] = await Promise.all([getCalendarSetup(user), loadMeetingFormContext(user)]);
  return <CalendarPage setup={setup} meetingContext={form.ctx} />;
}
