import { MeetingsHome, type ListFilter } from "@/components/meetings/list/MeetingsHome";
import type { TemplateOption } from "@/components/meetings/start/StartDialog";
import { consentFor, effectiveProvider, NO_PROVIDER } from "@/lib/meetings/settings";
import { listMeetingTemplates, listMeetings } from "@/server/meeting-actions";
import { aiConfigured } from "@/server/meetings/ai";
import { workspaceMeta } from "@/server/meetings/core";
import { configuredProviders } from "@/server/meetings/providers";
import { getOrgPeople } from "@/server/org";
import { db, schema } from "@/server/db";
import { pageLevel } from "@/server/meetings/core";
import { and, eq } from "drizzle-orm";
import { homeRails, teamspaceChoices } from "@/server/meetings/home";
import { readSettings } from "@/lib/appearance";
import { PLATFORM_IDS } from "@/lib/integrations";
import type { PlatformChoice } from "@/components/meetings/start/PlatformPicker";
import { canManageOrg } from "@/lib/org";
import { platformStates } from "@/server/meetings/platforms";
import { getCurrentUser } from "@/server/session";

export const metadata = { title: "Meetings" };

type Search = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (typeof v === "string" && v ? v : undefined);

/** The filter in the URL (spec List customization: browser only, not saved). */
function filterFrom(sp: Search): ListFilter {
  return {
    mine: sp.mine === "1" || undefined,
    templateId: one(sp.type),
    personId: one(sp.person),
    status: one(sp.status) as ListFilter["status"],
    linkedPageId: one(sp.page),
    contextType: (["teamspace", "page", "client", "personal"] as const).find((c) => c === one(sp.context)),
    teamspaceId: /^[0-9a-f-]{36}$/.test(one(sp.team) ?? "") ? one(sp.team) : undefined,
    platform: PLATFORM_IDS.find((p) => p === one(sp.platform)),
    trash: sp.trash === "1" || undefined,
    from: one(sp.from),
    to: one(sp.to),
  };
}

/** "?new=1&ctx=teamspace:<id>" or "page:<id>": the Start dialog opens with that context (checked here; the server checks again on Start). */
async function startContextFrom(sp: Search, user: Awaited<ReturnType<typeof getCurrentUser>>, flag: "new" | "schedule") {
  const m = /^(teamspace|page):([0-9a-f-]{36})$/.exec(one(sp.ctx) ?? "");
  if (sp[flag] !== "1" || !m) return null;
  if (m[1] === "teamspace") {
    const [t] = await db
      .select({ name: schema.teamspaces.name })
      .from(schema.teamspaces)
      .innerJoin(schema.teamspaceMembers, eq(schema.teamspaceMembers.teamspaceId, schema.teamspaces.id))
      .where(and(eq(schema.teamspaces.id, m[2]), eq(schema.teamspaceMembers.userId, user.id)));
    return t ? { type: "teamspace" as const, id: m[2], name: t.name } : null;
  }
  const p = await pageLevel(user, m[2]);
  return p?.level && !p.deleted && !p.restricted ? { type: "page" as const, id: m[2], name: p.title } : null;
}

/** 7.3 Meetings home (MT-1, MT-10, MT-12): the list, search, filters, and the Start and Upload dialogs. */
export default async function MeetingsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = await searchParams;
  const user = await getCurrentUser();
  const filter = filterFrom(sp);
  const startContext = user.role === "guest" ? null : await startContextFrom(sp, user, "new");
  const scheduleContext = user.role === "guest" || startContext ? null : await startContextFrom(sp, user, "schedule");
  // Live now, planned and recent are three lists with the same filter; a status filter makes it one list.
  const single = Boolean(filter.status) || Boolean(filter.trash);
  const [list, liveList, upcomingList, tpl, org, meta, rails, teamspaces] = await Promise.all([
    listMeetings(single ? filter : { ...filter, past: true }),
    single ? null : listMeetings({ ...filter, live: true, limit: 20 }),
    single ? null : listMeetings({ ...filter, status: "scheduled", limit: 50 }),
    listMeetingTemplates(),
    getOrgPeople(user),
    workspaceMeta(user.workspaceId),
    homeRails(user),
    teamspaceChoices(user),
  ]);
  const { settings, timeZone } = meta;
  const canStart = user.role !== "guest";
  const templates: TemplateOption[] = (tpl.ok ? tpl.data : [])
    .toSorted((a, b) => b.useCount - a.useCount) // most used first; position breaks ties (stable sort)
    .map((t) => ({
      id: t.id,
      name: t.name,
      iconEmoji: t.iconEmoji,
      titlePattern: t.titlePattern,
      defaultMode: t.defaultMode,
      defaultLanguage: t.defaultLanguage,
      defaultAttendeeIds: t.defaultAttendeeIds,
    }));
  const platformList = canStart ? await platformStates({ workspaceId: user.workspaceId, userId: user.id, email: user.email }) : [];
  // Their own choice (account setting) if it is still on, else the organisation's default if it is on, else the first one that is.
  const mine = String(readSettings(user.settings)["meetings.platform"] ?? "");
  const startPlatform = platformList.some((p) => p.id === mine) ? (mine as PlatformChoice) : platformList.some((p) => p.id === settings.defaultPlatform) ? settings.defaultPlatform : (platformList[0]?.id ?? "none");
  const live = liveList?.ok ? liveList.data.items : [];
  const upcoming = upcomingList?.ok ? upcomingList.data.items : [];

  return (
    <MeetingsHome
      key={JSON.stringify([filter, startContext, scheduleContext, sp.new, sp.schedule])}
      openDialog={canStart ? (sp.new === "1" ? "start" : sp.schedule === "1" ? "schedule" : null) : null}
      meId={user.id}
      filter={filter}
      pageTitle={one(sp.pt) ?? null}
      initial={list.ok ? list.data : { items: [], nextCursor: null }}
      error={list.ok ? null : list.error}
      live={live}
      upcoming={upcoming}
      rails={rails}
      scheduleContext={scheduleContext}
      ask={canStart && settings.askEnabled}
      canStart={canStart}
      blocked={effectiveProvider(settings, await configuredProviders(user.workspaceId)) ? null : NO_PROVIDER}
      startContext={startContext}
      consentText={consentFor(settings)}
      maxUploadMb={settings.maxUploadMb}
      ctx={{
        templates,
        people: org.people.filter((p) => p.active && p.role !== "guest").map((p) => ({ id: p.id, name: p.name })),
        defaultLanguage: settings.defaultLanguage,
        timeZone,
        aiReady: await aiConfigured(user.workspaceId),
        platforms: platformList,
        defaultPlatform: startPlatform,
        isAdmin: canManageOrg(user.role),
        teamspaces,
        notetaker: { enabled: settings.notetakerEnabled, name: settings.notetakerName },
      }}
    />
  );
}
