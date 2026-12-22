/* 7.8 GP-6/GP-7: Settings ▸ Organisation ▸ Invitations. Owners and admins, as the list and row actions require. */
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { InvitationsPanel } from "@/components/settings/invitations/InvitationsPanel";
import { resolveUserLocale } from "@/lib/format";
import { readGeneralSettings } from "@/lib/general-settings";
import { canManageOrg } from "@/lib/org";
import { emailConfig, emailReady } from "@/server/mailer";
import { inviteOptions } from "@/server/org";
import { getCurrentUser, getWorkspace } from "@/server/session";

export async function generateMetadata() {
  return { title: (await getTranslations("settings.tabTitle"))("invitations") };
}

export default async function InvitationsPage() {
  const user = await getCurrentUser();
  if (!canManageOrg(user.role)) notFound();
  const [options, ws, mail] = await Promise.all([inviteOptions(user), getWorkspace(user.workspaceId), emailConfig(user.workspaceId)]);
  return (
    <InvitationsPanel
      key={user.workspaceId}
      meRole={user.role}
      options={options}
      presetTeamspaceIds={readGeneralSettings(ws?.settings)["invites.teamspaceIds"]}
      emailOn={emailReady(mail)}
      locale={resolveUserLocale(user.settings, ws?.settings)}
    />
  );
}
