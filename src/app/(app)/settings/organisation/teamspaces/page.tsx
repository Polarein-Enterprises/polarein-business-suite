import { NextIntlClientProvider } from "next-intl";
import { OrgTeamspaces } from "@/components/settings/org/OrgTeamspaces";
import { TeamspaceAdmin } from "@/components/settings/org/TeamspaceAdmin";
import { areaMessages } from "@/i18n/request";
import { listAllTeamspaces } from "@/server/general/teamspace-admin-actions";
import { getOrgPeople, getOrgTeamspaces } from "@/server/org";
import { orgPageUser } from "@/server/org-gate";

export const metadata = { title: "Teamspaces" };

export default async function OrgTeamspacesPage() {
  const user = await orgPageUser("teamspaces");
  const data = await getOrgTeamspaces(user);
  const screen = { teamspaces: data.teamspaces, canManage: data.canManage, canCreate: data.canCreate, memberCount: data.memberCount };
  // Members see this screen as before; the 7.8 additions are for owners and admins (the actions refuse everyone else).
  if (!data.canManage) return <OrgTeamspaces key={user.workspaceId} {...screen} />;
  const [active, archived, org] = await Promise.all([listAllTeamspaces(), listAllTeamspaces({ state: "archived" }), getOrgPeople(user)]);
  if (!active.ok || !archived.ok) throw new Error(!active.ok ? active.error : "Teamspaces didn't load.");
  const rows = [...active.data.teamspaces, ...archived.data.teamspaces].map((t) => ({ id: t.id, pages: t.pages, noOwner: t.noOwner, isMember: t.isMember }));
  const people = org.people.filter((p) => p.active && p.role !== "guest").map((p) => ({ id: p.id, name: p.name, email: p.email }));
  return (
    <NextIntlClientProvider messages={await areaMessages("teamspaceAdmin")}>
      <TeamspaceAdmin key={user.workspaceId} {...screen} rows={rows} people={people} meId={user.id} />
    </NextIntlClientProvider>
  );
}
