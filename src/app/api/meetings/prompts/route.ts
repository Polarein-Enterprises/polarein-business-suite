/*
 * GET /api/meetings/prompts: MT-18. Planned meetings the person owns that are about to start, for the "Record this?"
 * pop-up. Only when they turned on "Ask me to record planned meetings" (Settings ▸ Notifications). It also asks the
 * calendar provider whether such a meeting was deleted or declined there (at most every 5 minutes per person).
 * Nothing here starts a recording: the pop-up links to the meeting page, where Begin recording asks for consent.
 */
import { readSettings } from "@/lib/appearance";
import { dueRecordPrompts, pullEventStates } from "@/server/meetings/calendar";
import { getCurrentUser } from "@/server/session";

const lastPull = new Map<string, number>();
const hdr = { "cache-control": "no-store" };

export async function GET() {
  const user = await getCurrentUser();
  if (user.role === "guest") return Response.json({ items: [] }, { headers: hdr });
  // Everyone gets the prompt for meetings planned with "Ask me to start transcribing"; the personal setting adds every planned meeting.
  const all = readSettings(user.settings)["meetings.askToRecord"] === true;
  if (all && Date.now() - (lastPull.get(user.id) ?? 0) > 5 * 60_000) {
    lastPull.set(user.id, Date.now());
    await pullEventStates(user).catch(() => undefined);
  }
  return Response.json({ items: await dueRecordPrompts(user, new Date(), { onlyAuto: !all }) }, { headers: hdr });
}
