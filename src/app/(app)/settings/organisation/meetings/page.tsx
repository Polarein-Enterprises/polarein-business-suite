import { getTranslations } from "next-intl/server";
import { groqEnabled } from "../../../../../../server/stt/groq";
import { MeetingSettingsPage } from "@/components/settings/meetings/MeetingSettings";
import { DEFAULTS, resolveSettings } from "@/lib/appearance";
import { canManageOrg } from "@/lib/org";
import { aiConfigured } from "@/server/meetings/ai";
import { getMeetingSettings, listAudioDue } from "@/server/meetings/admin";
import { configuredProviders, fakeAllowed } from "@/server/meetings/providers";
import { listTaskTargets } from "@/server/meetings/summary";
import { listMeetingTemplates } from "@/server/meetings/templates";
import { getOrgPeople } from "@/server/org";
import { orgPageUser } from "@/server/org-gate";
import { speechHealth } from "../../../../../../server/stt/health";

export async function generateMetadata() {
  return { title: (await getTranslations("settings.tabTitle"))("meetings") };
}

/** Settings ▸ Organisation ▸ Meetings (spec 7.3: MT-5, MT-11, MT-14). Members see the rules read-only but shape templates and destinations. */
export default async function OrgMeetingsPage() {
  const user = await orgPageUser("meetings");
  const canManage = canManageOrg(user.role);
  const [settings, templates, targets, audio, org] = await Promise.all([getMeetingSettings(user), listMeetingTemplates(user), listTaskTargets(user), canManage ? listAudioDue(user) : null, getOrgPeople(user)]);
  const mine = resolveSettings(DEFAULTS, null, user.settings);
  return (
    <MeetingSettingsPage
      prefs={{ "meetings.notesFont": mine["meetings.notesFont"] ?? DEFAULTS["meetings.notesFont"], "meetings.exportTranscript": mine["meetings.exportTranscript"] ?? DEFAULTS["meetings.exportTranscript"] }}
      key={user.workspaceId}
      canManage={canManage}
      settings={settings}
      server={{ configured: await configuredProviders(user.workspaceId), fake: fakeAllowed(), ai: await aiConfigured(user.workspaceId), groq: groqEnabled(), speech: await speechHealth() }}
      templates={templates.map((t) => ({ id: t.id, name: t.name, description: t.description, iconEmoji: t.iconEmoji, sections: t.sections, summaryInstructions: t.summaryInstructions, titlePattern: t.titlePattern, defaultMode: t.defaultMode, defaultLanguage: t.defaultLanguage, defaultTaskTargetId: t.defaultTaskTargetId, defaultAttendeeIds: t.defaultAttendeeIds, useCount: t.useCount }))}
      people={org.people.filter((p) => p.active && p.role !== "guest").map((p) => ({ id: p.id, name: p.name, email: p.email }))}
      targets={targets.map((t) => ({ id: t.id, name: t.name, tableId: t.tableId, tableTitle: t.tableTitle, fieldMap: t.fieldMap, isDefault: t.isDefault, canAdd: t.canAdd, canManage: t.canManage, canSetDefault: t.canSetDefault, problems: t.problems }))}
      canSetDefaultTarget={canManage}
      audio={audio && { ...audio, due: audio.due.map((d) => ({ ...d, confirmed: Boolean(d.confirmed), heldAt: d.heldAt ? new Date(d.heldAt).toISOString() : null })) }}
    />
  );
}
