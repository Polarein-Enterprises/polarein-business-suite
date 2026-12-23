"use client";

/*
 * Meeting link: "/meeting" lists meetings to pick; the chosen one is a link to its meeting page, drawn like a page
 * link with the meeting icon, title and date. Meetings keep transcripts only: there's no playback here.
 * `title` and `heldAt` are what the meeting was called when it was linked (the fallback for people who can't open it, and exports).
 */
import { createReactBlockSpec } from "@blocknote/react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { browserToday } from "@/components/drive/app-text";
import { useUserLocale } from "@/i18n/user-locale";
import { formatDateTime } from "@/lib/format";
import { listMeetings, searchMeetings } from "@/server/meeting-actions";
import { IconMeetings } from "@/components/ui/icons";
import { useLivePage } from "../live-page";

type Pick = { id: string; title: string; heldAt: string };
/** "22 Dec 2026, 3:30 pm" in the browser's locale and zone, unless the person chose otherwise. */
function useWhen() {
  const loc = useUserLocale();
  return (iso: string) => (iso ? formatDateTime(iso, loc, browserToday(), { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }) : "");
}

function MeetingPicker({ onPick }: { onPick: (m: Pick) => void }) {
  const t = useTranslations("editor.meetingLink");
  const when = useWhen();
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Pick[] | null>(null);
  useEffect(() => {
    let live = true;
    const timer = setTimeout(async () => {
      const query = q.trim();
      const r = query ? await searchMeetings(query) : await listMeetings({ limit: 8 });
      if (live) setHits(r.ok ? (Array.isArray(r.data) ? r.data.map((h) => ({ id: h.id, title: h.title, heldAt: h.heldAt })) : r.data.items.map((m) => ({ id: m.id, title: m.title, heldAt: m.heldAt }))).slice(0, 8) : []);
    }, q ? 150 : 0);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [q]);
  return (
    <div className="pbs-page-picker" contentEditable={false}>
      <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("search")} aria-label={t("field")} />
      <ul role="listbox" aria-label={t("meetings")}>
        {(hits ?? []).map((m) => (
          <li key={m.id}>
            <button type="button" role="option" aria-selected={false} onClick={() => onPick(m)}>
              🎙️ {m.title || t("untitled")} <span className="text-ink-3">{when(m.heldAt)}</span>
            </button>
          </li>
        ))}
        {hits && !hits.length ? <li className="text-ink-3">{t("noMatch")}</li> : null}
      </ul>
    </div>
  );
}

function MeetingChip({ meetingId, title, heldAt }: { meetingId: string; title: string; heldAt: string }) {
  const t = useTranslations("editor.meetingLink");
  const when = useWhen();
  const page = useLivePage(meetingId);
  const tm = useTranslations("editor.mention");
  if (!page) return <span className="pbs-link-to-page text-ink-3" contentEditable={false}>{page === null ? tm("cantOpen") : "…"}</span>;
  title = page.title;
  return (
    <Link href={`/meetings/${meetingId}`} className="pbs-link-to-page" contentEditable={false} draggable={false}>
      <IconMeetings size={15} aria-hidden />
      <span>{title || t("untitled")}</span>
      <span className="text-ink-3">{when(heldAt)}</span>
    </Link>
  );
}

function NoMeeting() {
  const t = useTranslations("editor.meetingLink");
  return <span className="pbs-link-to-page text-ink-3">{t("label")}</span>;
}

export const meetingLinkBlock = createReactBlockSpec(
  { type: "meetingLink", propSchema: { meetingId: { default: "" }, title: { default: "" }, heldAt: { default: "" } }, content: "none" },
  {
    render: ({ block, editor }) =>
      block.props.meetingId ? (
        <MeetingChip meetingId={block.props.meetingId} title={block.props.title} heldAt={block.props.heldAt} />
      ) : editor.isEditable ? (
        <MeetingPicker onPick={(m) => editor.updateBlock(block, { props: { meetingId: m.id, title: m.title, heldAt: m.heldAt } })} />
      ) : (
        <NoMeeting />
      ),
    toExternalHTML: ({ block }) => (
      <p>
        <a href={`/meetings/${block.props.meetingId}`}>{block.props.title || "Untitled meeting"}</a>
      </p>
    ),
  },
);
