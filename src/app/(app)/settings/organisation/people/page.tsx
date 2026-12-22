import { getTranslations } from "next-intl/server";
import type { PeopleTab } from "@/components/settings/org/OrgPeople";
import { OrgPeopleWithTransfer } from "@/components/settings/org/OrgPeopleWithTransfer";
import { getOrgPeople, inviteOptions } from "@/server/org";
import { orgPageUser } from "@/server/org-gate";
import { getWorkspace } from "@/server/session";

export async function generateMetadata() {
  return { title: (await getTranslations("settings.tabTitle"))("people") };
}

export default async function OrgPeoplePage({ searchParams }: { searchParams: Promise<{ tab?: string | string[] }> }) {
  const user = await orgPageUser("people");
  const [{ tab }, data, invite, ws] = await Promise.all([searchParams, getOrgPeople(user), inviteOptions(user), getWorkspace(user.workspaceId)]);
  // Not OrgPeople's PEOPLE_TABS: values from a "use client" module are references here, not arrays.
  const open: PeopleTab = tab === "guests" || tab === "teams" || tab === "clients" ? tab : "members";
  return <OrgPeopleWithTransfer key={user.workspaceId} data={data} tab={open} meId={user.id} meRole={user.role} orgName={ws?.name ?? (await getTranslations("settings.account"))("thisOrganisation")} invite={invite} />;
}
