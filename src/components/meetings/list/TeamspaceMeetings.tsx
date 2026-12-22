"use client";

/* 7.3 Teamspace Meetings section: upcoming, live and recent meetings of the teamspace, with New meeting and Schedule already scoped to it. */
import Link from "next/link";
import { useTranslations } from "next-intl";
import { listTeamspaceMeetings } from "@/server/meeting-actions";
import { MeetingList, type PlaceMeetings } from "./MeetingList";

const action = "inline-flex h-8 items-center rounded-sm px-2.5 text-sm font-medium text-ink-2 hover:bg-hover hover:text-ink";

export function TeamspaceMeetings({ teamspaceId, initial, timeZone, canAdd }: { teamspaceId: string; initial: PlaceMeetings; timeZone: string; canAdd: boolean }) {
  const t = useTranslations("meetings.teamspace");
  return (
    <div className="flex flex-col gap-2">
      {canAdd ? (
        <div className="-mx-2.5 flex flex-wrap gap-1">
          <Link href={`/meetings?new=1&ctx=teamspace:${teamspaceId}`} className={action}>{t("newMeeting")}</Link>
          <Link href={`/meetings?schedule=1&ctx=teamspace:${teamspaceId}`} className={action}>{t("schedule")}</Link>
          <Link href={`/meetings?team=${teamspaceId}`} className={`${action} ml-auto`}>{t("all")}</Link>
        </div>
      ) : null}
      <div className="-mx-2">
        <MeetingList initial={initial} timeZone={timeZone} load={(c) => listTeamspaceMeetings(teamspaceId, c)} empty={<span className="px-2">{t("empty")}{canAdd ? t("everyone") : ""}</span>} />
      </div>
    </div>
  );
}
