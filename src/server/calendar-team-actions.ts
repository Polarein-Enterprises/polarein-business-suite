"use server";
/* 7.4 Team calendar actions (PBS-7.4.14). Every body runs inside calendarAction (guests FORBIDDEN) and validates with zod. */
import { z } from "zod";
import { calendarAction } from "./calendar/action";
import { calendarZone } from "./calendar/page-gate";
import { teamDay, teamPicker } from "./calendar/team";

const day = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a valid day.").refine((d) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)), "Pick a valid day."),
  personIds: z.array(z.uuid()).max(50),
  fresh: z.boolean().optional(),
});

/** People and teamspaces the picker offers. */
export async function getTeamPicker() {
  return calendarAction((user) => teamPicker(user));
}

/** One day for the viewer plus the chosen people (the viewer is always column 1). */
export async function getTeamDay(input: z.input<typeof day>) {
  return calendarAction(async (user) => {
    const v = day.parse(input);
    const zone = await calendarZone(user);
    return teamDay(user, { ...v, zone });
  });
}
