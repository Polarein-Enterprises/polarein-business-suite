"use server";
import { calendarAction } from "./calendar/action";
import { getMyDay } from "./calendar/my-day";
import { tableItemsInRange } from "./calendar/rows";

/** My day for the signed-in person (PBS-7.4.13): the phone "Today" and the My day refresh read this. Takes no input: whose day it is comes from the session. */
export async function loadMyDay() {
  return calendarAction((user) => getMyDay(user, { tableItems: tableItemsInRange }));
}
