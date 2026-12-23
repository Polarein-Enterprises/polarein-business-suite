/*
 * GET /api/meetings/<id>/state: a fingerprint of what moves while a meeting is being worked on (MeetingPage polls it and
 * reloads only when it changes). Who may: whoever may open the meeting.
 */
import { MeetingError, requireMeeting } from "@/server/meetings/core";
import { meetingState } from "@/server/meetings/service";
import { getCurrentUser } from "@/server/session";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await getCurrentUser();
  try {
    await requireMeeting(user, id, "view");
  } catch (e) {
    if (e instanceof MeetingError) return Response.json({ error: "Not found" }, { status: 404 });
    throw e;
  }
  return Response.json({ state: await meetingState(id, user.id) }, { headers: { "cache-control": "private, no-store" } });
}
