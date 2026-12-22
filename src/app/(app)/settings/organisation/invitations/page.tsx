/* 7.8 GP-6/GP-7: Settings ▸ Organisation ▸ Invitations. Owners and admins, as the list and row actions require. */
import { notFound } from "next/navigation";
import { NextIntlClientProvider } from "next-intl";
import { InvitationsPanel } from "@/components/settings/invitations/InvitationsPanel";
import { areaMessages } from "@/i18n/request";
import { resolveUserLocale } from "@/lib/format";
import { readGeneralSettings } from "@/lib/general-settings";
import { canManageOrg } from "@/lib/org";
import { emailConfig, emailReady } from "@/server/mailer";
import { inviteOptions } from "@/server/org";
import { getCurrentUser, getWorkspace } from "@/server/session";

export const metadata = { title: "Invitations" };

export default async function InvitationsPage() {
  const user = await getCurrentUser();
  if (!canManageOrg(user.role)) notFound();
  const [options, ws, mail, messages] = await Promise.all([inviteOptions(user), getWorkspace(user.workspaceId), emailConfig(user.workspaceId), areaMessages("invitations")]);
  return (
    <NextIntlClientProvider messages={messages}>
      <InvitationsPanel
        key={user.workspaceId}
        meRole={user.role}
        options={options}
        presetTeamspaceIds={readGeneralSettings(ws?.settings)["invites.teamspaceIds"]}
        emailOn={emailReady(mail)}
        locale={resolveUserLocale(user.settings, ws?.settings)}
      />
    </NextIntlClientProvider>
  );
}
