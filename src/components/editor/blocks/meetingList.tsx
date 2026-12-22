"use client";

/*
 * Meeting list block (7.3 plan 4.5, spec logic 9): the meetings linked to the page this block sits on, 10 at a time with
 * Show more, each person seeing only what they may open. The page comes from HostPageContext (Editor.tsx).
 */
import { createReactBlockSpec } from "@blocknote/react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useContext } from "react";
import { MeetingList } from "@/components/meetings/list/MeetingList";
import { listPageMeetings } from "@/server/meeting-actions";
import { HostPageContext } from "../components/ComponentBlock";

function MeetingListView() {
  const t = useTranslations("editor.meetingList");
  const pageId = useContext(HostPageContext);
  return (
    <section aria-label={t("title")} className="flex w-full flex-col gap-1 rounded-md border border-line px-2 py-2" contentEditable={false}>
      <div className="flex items-center gap-2 px-2">
        <h3 className="mr-auto text-sm font-semibold text-ink">{t("title")}</h3>
        {pageId ? (
          <Link href={`/meetings?new=1&ctx=page:${pageId}`} className="text-sm font-medium text-ink-2 hover:text-ink">
            {t("new")}
          </Link>
        ) : null}
      </div>
      {pageId ? <MeetingList timeZone="UTC" load={(c) => listPageMeetings(pageId, c)} empty={<span className="px-2 text-sm">{t("empty")}</span>} /> : null}
    </section>
  );
}

export const meetingListBlock = createReactBlockSpec({ type: "meeting_list", propSchema: {}, content: "none" }, { render: () => <MeetingListView />, toExternalHTML: () => <span /> });
