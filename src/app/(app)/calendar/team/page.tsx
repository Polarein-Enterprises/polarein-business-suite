import { calendarPageUser } from "@/server/calendar/page-gate";

export const metadata = { title: "Team calendar" };

/** 7.4 Team calendar (PBS-7.4.14, task T13). T0: an empty shell. */
export default async function TeamCalendar() {
  await calendarPageUser();
  return <h1 className="text-title font-semibold">Team calendar</h1>;
}
