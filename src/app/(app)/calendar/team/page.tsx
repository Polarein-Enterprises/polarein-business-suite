import { getTranslations } from "next-intl/server";
import { TeamCalendar } from "@/components/calendar/TeamCalendar";
import { calendarPageUser, calendarZone } from "@/server/calendar/page-gate";
import { teamPeople, teamPicker } from "@/server/calendar/team";

export async function generateMetadata() {
  const t = await getTranslations("calendar.page");
  return { title: t("team") };
}

/** 7.4 Team calendar (PBS-7.4.14): who is shown and the day come from the address; the schedules are read live by the page's action. */
export default async function Team({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await calendarPageUser();
  const sp = await searchParams;
  const zone = await calendarZone(user);
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(new Date());
  const rawDate = typeof sp.date === "string" ? sp.date : "";
  const date = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) && !Number.isNaN(Date.parse(`${rawDate}T00:00:00Z`)) ? rawDate : today;
  const wanted = (typeof sp.people === "string" ? sp.people : "").split(",").filter((s) => /^[0-9a-f-]{36}$/.test(s)).slice(0, 9);
  // A link naming someone who may not be shown (a guest, a removed person) opens with just the people who may.
  const ok = new Set((wanted.length ? await teamPeople(user, wanted) : []).map((p) => p.id));
  const { people, teamspaces } = await teamPicker(user);
  return (
    <TeamCalendar
      timeZone={zone}
      today={today}
      initialDate={date}
      initialIds={wanted.filter((id) => ok.has(id))}
      me={{ id: user.id, name: user.name }}
      people={people.map((p) => ({ id: p.id, name: p.name, email: p.email }))}
      teamspaces={teamspaces}
    />
  );
}
