/* GET /api/meetings/<id>/ics: the meeting as an .ics file for "Add to calendar". Uses getMeeting, so a hidden join link or agenda stays out. */
import { buildIcs } from "@/lib/meetings/ics";
import { MeetingError } from "@/server/meetings/core";
import { getMeeting } from "@/server/meetings/service";
import { getCurrentUser } from "@/server/session";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) return new Response("Not found", { status: 404 });
  const v = await getMeeting(await getCurrentUser(), id).catch((e) => (e instanceof MeetingError ? null : Promise.reject(e)));
  if (!v) return new Response("Not found", { status: 404 });
  const ics = buildIcs({ id, title: v.title, startsAt: new Date(v.meeting.heldAt), endsAt: v.meeting.scheduledEnd ? new Date(v.meeting.scheduledEnd) : null, joinUrl: v.meeting.joinUrl, location: v.meeting.location, agenda: v.meeting.agenda, cancelled: v.meeting.status === "cancelled", appUrl: process.env.APP_URL?.replace(/\/$/, "") ?? "" });
  return new Response(ics, { headers: { "content-type": "text/calendar; charset=utf-8", "content-disposition": `attachment; filename="meeting-${id.slice(0, 8)}.ics"`, "cache-control": "no-store" } });
}
