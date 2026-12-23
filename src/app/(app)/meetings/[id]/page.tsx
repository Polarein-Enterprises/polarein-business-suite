import { and, eq } from "drizzle-orm";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { MeetingPage } from "@/components/meetings/meeting/MeetingPage";
import { TakeOver } from "@/components/meetings/meeting/TakeOver";
import { db, schema } from "@/server/db";
import { workspacePeople } from "@/server/databases";
import { MeetingError } from "@/server/meetings/core";
import { getMeeting } from "@/server/meetings/service";
import { getMyGoogleStatus } from "@/server/google/connection";
import { teamspaceChoices } from "@/server/meetings/home";
import { consentFor } from "@/lib/meetings/settings";
import { workspaceMeta } from "@/server/meetings/core";
import { recordViewFor } from "@/server/analytics";
import { getCurrentUser, getWorkspace } from "@/server/session";
import { DEFAULTS, resolveSettings } from "@/lib/appearance";

/*
 * 7.3 /meetings/<id>: getMeeting clips everything to the person's scope on the server. No access is a 404 (the
 * meeting's existence isn't revealed), except that an organisation admin may take a meeting over.
 * ?seg=<segment id>&q=<words> come from search hits and open the transcript there.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const user = await getCurrentUser();
  const view = await getMeeting(user, id).catch((e) => (e instanceof MeetingError ? null : Promise.reject(e)));
  const isAdmin = user.role === "owner" || user.role === "admin";
  if (!view) {
    if (!isAdmin) notFound();
    const [m] = await db.select({ id: schema.meetings.id }).from(schema.meetings).where(and(eq(schema.meetings.id, id), eq(schema.meetings.workspaceId, user.workspaceId)));
    if (!m) notFound();
    return <TakeOver meetingId={id} />;
  }
  recordViewFor(user, id); // 7.4 counters: the meeting page counts as a view (debounced 30 min per person)
  const sp = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
  const seg = one(sp.seg);
  const tab = one(sp.tab);
  const [teamspaces, { settings }, ws] = await Promise.all([teamspaceChoices(user), workspaceMeta(user.workspaceId), getWorkspace(user.workspaceId)]);
  const mine = resolveSettings(DEFAULTS, ws?.settings, user.settings);
  const [notesFont, exportTranscript] = (["meetings.notesFont", "meetings.exportTranscript"] as const).map((k) => mine[k] ?? DEFAULTS[k]);
  // Nothing Google-only is shown to someone who never connected Google (22 Dec 2026). A connection that needs renewing keeps the row: the server says "Reconnect".
  const g = user.role === "guest" ? null : await getMyGoogleStatus(user.workspaceId, user.id);
  const google = !g || g.state === "disconnected" ? "off" : g.state === "connected" && !g.caps?.driveWrite ? "allow" : "on";
  return <MeetingPage key={id} view={view} people={await workspacePeople(user)} me={{ id: user.id, name: user.name, isAdmin, guest: user.role === "guest", notesFont, exportTranscript, google }} teamspaces={teamspaces} consentText={consentFor(settings)} initial={{ seg: UUID.test(seg) ? seg : null, q: one(sp.q).slice(0, 200), tab: /^[a-z]{4,12}$/.test(tab) ? tab : null }} />;
}

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const t = await getTranslations("meetings.page");
  if (!UUID.test(id)) return { title: t("notFound") };
  const view = await getMeeting(await getCurrentUser(), id).catch(() => null);
  return { title: view ? view.title || t("untitled") : t("meeting") };
}
