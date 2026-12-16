"use client";

/*
 * Meeting link: "/meeting" lists meetings to pick; the chosen one is a link to its meeting page, drawn like a page
 * link with the meeting icon, title and date. Meetings keep transcripts only: there's no playback here.
 * `title` and `heldAt` are what the meeting was called when it was linked (the fallback for people who can't open it, and exports).
 */
import { createReactBlockSpec } from "@blocknote/react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { listMeetings, searchMeetings } from "@/server/meeting-actions";
import { IconMeetings } from "@/components/ui/icons";

type Pick = { id: string; title: string; heldAt: string };
const when = (iso: string) => (iso ? new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }) : "");

function MeetingPicker({ onPick }: { onPick: (m: Pick) => void }) {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Pick[] | null>(null);
  useEffect(() => {
    let live = true;
    const t = setTimeout(async () => {
      const query = q.trim();
      const r = query ? await searchMeetings(query) : await listMeetings({ limit: 8 });
      if (live) setHits(r.ok ? (Array.isArray(r.data) ? r.data.map((h) => ({ id: h.id, title: h.title, heldAt: h.heldAt })) : r.data.items.map((m) => ({ id: m.id, title: m.title, heldAt: m.heldAt }))).slice(0, 8) : []);
    }, q ? 150 : 0);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q]);
  return (
    <div className="pbs-page-picker" contentEditable={false}>
      <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search for a meeting to link" aria-label="Meeting to link" />
      <ul role="listbox" aria-label="Meetings">
        {(hits ?? []).map((m) => (
          <li key={m.id}>
            <button type="button" role="option" aria-selected={false} onClick={() => onPick(m)}>
              🎙️ {m.title || "Untitled meeting"} <span className="text-ink-3">{when(m.heldAt)}</span>
            </button>
          </li>
        ))}
        {hits && !hits.length ? <li className="text-ink-3">No meetings match</li> : null}
      </ul>
    </div>
  );
}

export const meetingLinkBlock = createReactBlockSpec(
  { type: "meetingLink", propSchema: { meetingId: { default: "" }, title: { default: "" }, heldAt: { default: "" } }, content: "none" },
  {
    render: ({ block, editor }) =>
      block.props.meetingId ? (
        <Link href={`/meetings/${block.props.meetingId}`} className="pbs-link-to-page" contentEditable={false} draggable={false}>
          <IconMeetings size={15} aria-hidden />
          <span>{block.props.title || "Untitled meeting"}</span>
          <span className="text-ink-3">{when(block.props.heldAt)}</span>
        </Link>
      ) : editor.isEditable ? (
        <MeetingPicker onPick={(m) => editor.updateBlock(block, { props: { meetingId: m.id, title: m.title, heldAt: m.heldAt } })} />
      ) : (
        <span className="pbs-link-to-page text-ink-3">Link to a meeting</span>
      ),
    toExternalHTML: ({ block }) => (
      <p>
        <a href={`/meetings/${block.props.meetingId}`}>{block.props.title || "Untitled meeting"}</a>
      </p>
    ),
  },
);
