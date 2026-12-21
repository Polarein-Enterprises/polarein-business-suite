import "server-only";
import type { PlatformChoice } from "@/components/meetings/start/PlatformPicker";
import type { MeetingFormContext, TemplateOption } from "@/components/meetings/start/StartDialog";
import { readSettings } from "@/lib/appearance";
import { canManageOrg } from "@/lib/org";
import { listMeetingTemplates } from "../meeting-actions";
import { aiConfigured } from "./ai";
import { workspaceMeta } from "./core";
import { teamspaceChoices } from "./home";
import { platformStates } from "./platforms";
import { getOrgPeople } from "../org";
import type { getCurrentUser } from "../session";

/**
 * What the Start and Schedule dialogs need from their page. One loader for /meetings and /calendar (7.4), so the Calendar's
 * "Meeting" tab opens the same dialog the same way. Guests get no platforms (they cannot start or schedule).
 */
export async function loadMeetingFormContext(user: Awaited<ReturnType<typeof getCurrentUser>>): Promise<{ ctx: MeetingFormContext; settings: Awaited<ReturnType<typeof workspaceMeta>>["settings"] }> {
  const canStart = user.role !== "guest";
  const [tpl, org, meta, teamspaces, aiReady, platformList] = await Promise.all([
    listMeetingTemplates(),
    getOrgPeople(user),
    workspaceMeta(user.workspaceId),
    teamspaceChoices(user),
    aiConfigured(user.workspaceId),
    canStart ? platformStates({ workspaceId: user.workspaceId, userId: user.id, email: user.email }) : Promise.resolve([]),
  ]);
  const { settings, timeZone } = meta;
  const templates: TemplateOption[] = (tpl.ok ? tpl.data : [])
    .toSorted((a, b) => b.useCount - a.useCount) // most used first; position breaks ties (stable sort)
    .map((t) => ({ id: t.id, name: t.name, iconEmoji: t.iconEmoji, titlePattern: t.titlePattern, defaultMode: t.defaultMode, defaultLanguage: t.defaultLanguage, defaultAttendeeIds: t.defaultAttendeeIds }));
  // Their own choice (account setting) if it is still on, else the organisation's default if it is on, else the first one that is.
  const mine = String(readSettings(user.settings)["meetings.platform"] ?? "");
  const defaultPlatform = platformList.some((p) => p.id === mine) ? (mine as PlatformChoice) : platformList.some((p) => p.id === settings.defaultPlatform) ? settings.defaultPlatform : (platformList[0]?.id ?? "none");
  return {
    settings,
    ctx: {
      templates,
      people: org.people.filter((p) => p.active && p.role !== "guest").map((p) => ({ id: p.id, name: p.name })),
      defaultLanguage: settings.defaultLanguage,
      timeZone,
      aiReady,
      platforms: platformList,
      defaultPlatform,
      isAdmin: canManageOrg(user.role),
      teamspaces,
      notetaker: { enabled: settings.notetakerEnabled, name: settings.notetakerName },
    },
  };
}
