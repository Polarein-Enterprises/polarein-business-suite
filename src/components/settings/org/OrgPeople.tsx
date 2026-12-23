"use client";

/*
 * Settings ▸ Organisation ▸ People (docs/org-settings-spec.md §2.4): Members / Guests / Teams tabs (the tab is in the
 * URL as ?tab=, so it can be linked), one "Search people" box that filters the open tab, and Invite members for
 * those allowed to invite (Security ▸ Who can invite).
 */
import { useTranslations } from "next-intl";
import { Tabs } from "radix-ui";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { IconPlus, IconSearch } from "@/components/ui/icons";
import type { OrgRole } from "@/lib/org";
import type { InviteOptions, OrgPeople as People, OrgPerson } from "@/server/org";
import { InviteDialog } from "./InviteDialog";
import { OrgClients } from "./OrgClients";
import { OrgMembers } from "./OrgMembers";
import { OrgTeams } from "./OrgTeams";

export const PEOPLE_TABS = ["members", "guests", "clients", "teams"] as const;
export type PeopleTab = (typeof PEOPLE_TABS)[number];
const tabClass =
  "-mb-px flex h-9 max-[767px]:h-11 items-center gap-1.5 border-b-2 border-transparent px-1 text-sm font-medium text-ink-3 transition-colors hover:text-ink-2 focus-visible:outline-2 focus-visible:outline-(--accent-mark) data-[state=active]:border-accent data-[state=active]:text-ink";

export function OrgPeople({
  data,
  tab: initial,
  meId,
  meRole,
  orgName,
  invite,
  onMakeOwner,
}: {
  data: People;
  tab: PeopleTab;
  meId: string;
  meRole: OrgRole;
  orgName: string;
  invite: InviteOptions;
  /** ⋯ ▸ Make owner on a member (owners only); hidden when not given. */
  onMakeOwner?: (person: OrgPerson) => void;
}) {
  const t = useTranslations("settings.org_people");
  const [tab, setTab] = useState(initial);
  const [q, setQ] = useState("");
  const [inviting, setInviting] = useState(false);

  const choose = (tm: string) => {
    setTab(tm as PeopleTab);
    const url = new URL(window.location.href);
    url.searchParams.set("tab", tm);
    window.history.replaceState(null, "", url);
  };
  const count: Partial<Record<PeopleTab, number>> = {
    members: data.people.filter((p) => p.role !== "guest" && p.active).length,
    guests: data.people.filter((p) => p.role === "guest").length,
    teams: data.teams.length,
  };
  const list = { people: data.people, query: q, canManage: data.canManage, allowGuests: data.allowGuests, meId, meRole, orgName, removed: data.removed, teamspaces: data.liveTeamspaces };

  return (
    <Tabs.Root value={tab} onValueChange={choose} className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-x-4 gap-y-2 border-b border-line">
        <Tabs.List aria-label={t("people")} className="flex gap-4">
          {PEOPLE_TABS.filter((tm) => (tm === "clients" ? data.canManage : tm !== "guests" || !data.canManage)).map((tm) => (
            <Tabs.Trigger key={tm} value={tm} className={tabClass}>
              {t(`tab.${tm}`)} {count[tm] === undefined ? null : <span className="num font-normal text-ink-3">{count[tm]}</span>}
            </Tabs.Trigger>
          ))}
        </Tabs.List>
        <div className="mb-2 ml-auto flex items-center gap-2">
          <label className="relative">
            <span className="sr-only">{t("searchPeople")}</span>
            <IconSearch size={14} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-ink-3" />
            <Input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("searchPeople")} className="w-48 pl-8 min-[768px]:pl-8" />
          </label>
          {invite.canInvite ? (
            <Button variant="primary" icon={<IconPlus size={14} />} onClick={() => setInviting(true)}>
              {t("inviteMembers")}
            </Button>
          ) : null}
        </div>
      </div>

      <Tabs.Content value="members" className="outline-none">
        <OrgMembers {...list} onMakeOwner={onMakeOwner} />
      </Tabs.Content>
      <Tabs.Content value="guests" className="outline-none">
        <OrgMembers {...list} guests />
      </Tabs.Content>
      {data.canManage ? (
        <Tabs.Content value="clients" className="outline-none">
          <OrgClients query={q} />
        </Tabs.Content>
      ) : null}
      <Tabs.Content value="teams" className="outline-none">
        <OrgTeams teams={data.teams} people={data.people} canManage={data.canManageTeams} isAdmin={data.canManage} query={q} />
      </Tabs.Content>

      {invite.canInvite ? <InviteDialog open={inviting} onOpenChange={setInviting} options={invite} /> : null}
    </Tabs.Root>
  );
}
