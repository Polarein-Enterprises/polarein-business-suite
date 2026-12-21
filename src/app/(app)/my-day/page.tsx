import { calendarPageUser } from "@/server/calendar/page-gate";

export const metadata = { title: "My day" };

/** 7.4 My day (PBS-7.4.13, task T12). T0: an empty shell. */
export default async function MyDay() {
  await calendarPageUser();
  return <h1 className="text-title font-semibold">My day</h1>;
}
