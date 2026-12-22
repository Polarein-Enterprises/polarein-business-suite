import { getTranslations } from "next-intl/server";
import { MyDay } from "@/components/calendar/MyDay";
import { getMyDay } from "@/server/calendar/my-day";
import { calendarPageUser } from "@/server/calendar/page-gate";
import { tableItemsInRange } from "@/server/calendar/rows";

export async function generateMetadata() {
  const t = await getTranslations("calendar.page");
  return { title: t("myDay") };
}

/** 7.4 My day (PBS-7.4.13): today's meetings, Google events and rows, overdue rows, my undated rows changed this week. */
export default async function MyDayPage() {
  const user = await calendarPageUser();
  const data = await getMyDay(user, { tableItems: tableItemsInRange });
  return <MyDay data={data} />;
}
