/* 7.3 MT-13: the data for a meeting's PDF, each part fetched through the service that checks the viewer's scope. */
import { blocksPlainText, type NoteBlock } from "../../lib/meetings/enhance";
import { buildExport, type ExportInput } from "../../lib/meetings/export";
import { speakerName } from "../../lib/meetings/transcript";
import { meetingAudit, type User } from "./core";
import { db } from "../db";
import { listActionItems } from "./summary";
import { getMeeting, getTranscript } from "./service";

/** `transcript`: the person asked for it in this file. Without it the transcript is never read or added. */
export async function meetingExport(user: User, meetingId: string, opts: { transcript?: boolean } = {}) {
  const v = await getMeeting(user, meetingId); // throws NOT_FOUND without access
  const owners = new Map(v.attendees.filter((a) => a.speakerLabel).map((a) => [a.speakerLabel!, a.name]));
  const items = v.scope.action_items ? await listActionItems(user, meetingId) : [];
  const tr = opts.transcript && v.scope.transcript ? await getTranscript(user, meetingId) : null;
  const notes = (v.notepad?.enhancedContent ?? v.notepad?.content ?? v.ownerNotes ?? null) as NoteBlock[] | null;
  const fmt = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: v.meeting.timeZone ?? v.timeZone });
  const input: ExportInput = {
    title: v.title || "Untitled meeting",
    whenText: fmt.format(new Date(v.meeting.heldAt)),
    ownerName: v.owner?.name ?? null,
    attendees: v.attendees.map((a) => a.name),
    scope: { ...v.scope, transcript: Boolean(tr) },
    agenda: v.meeting.agenda,
    summary: v.summary,
    actionItems: items.map(({ item }) => ({ text: item.text, owner: item.ownerName, due: item.dueDate, priority: item.priority })),
    notes: notes && v.scope.notes ? blocksPlainText(notes) : null,
    transcript: (tr?.segments ?? []).map((s) => ({ startMs: s.startMs, speaker: speakerName(s.speakerLabel, owners, v.meeting.mode, v.owner?.name), text: s.text })),
  };
  await meetingAudit(db, user, meetingId, "exported");
  return buildExport(input);
}
