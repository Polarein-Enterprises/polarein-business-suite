import { getTranslations } from "next-intl/server";
import { EmailSettings } from "@/components/settings/EmailSettings";
import { orgPageUser } from "@/server/org-gate";
import { getEmailSettings, listOutbox } from "@/server/send-actions";

export async function generateMetadata() {
  return { title: (await getTranslations("settings.tabTitle"))("email") };
}

/** Organisation ▸ Email: delivery setup and the organisation's outbox. Owners and admins. */
export default async function OrgEmailPage() {
  const user = await orgPageUser("email");
  const [email, outbox] = await Promise.all([getEmailSettings(), listOutbox()]);
  return <EmailSettings key={user.workspaceId} initial={email} outbox={outbox.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }))} />;
}
