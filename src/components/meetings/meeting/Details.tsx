"use client";
/*
 * 7.3 details panel (MT-1, MT-5, MT-13): date, length, type (template), language, linked project or client page
 * (editable), owner, and the attendee list (Attendees.tsx). What each share can see is in the Share dialog.
 */
import { useState } from "react";
import { listMeetingTemplates, updateMeetingDetails } from "@/server/meeting-actions";
import { clock } from "@/lib/meetings/transcript";
import { AttendeeSection } from "./Attendees";
import { PagePicker } from "../start/PagePicker";
import Link from "next/link";
import { act, fmtDate, fmtTime, LANGUAGES, type View } from "./shared";

const MODE: Record<string, string> = { in_person: "In person", online: "Online call", upload: "Uploaded recording", phone_call: "Phone call", notes_only: "Notes only" };

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[88px_1fr] items-start gap-2 text-sm">
      <dt className="pt-1 text-ink-3">{label}</dt>
      <dd className="min-w-0 pt-1 text-ink">{children}</dd>
    </div>
  );
}

export function Details({ view, onChanged, fail }: { view: View; onChanged: () => void; fail: (m: string) => void }) {
  const canEdit = view.level === "edit" || view.level === "full";
  const m = view.meeting;
  const [templates, setTemplates] = useState<{ id: string; name: string }[] | null>(null);
  const save = async (patch: Record<string, unknown>) => ((await act(updateMeetingDetails(view.id, patch), fail)) !== undefined ? onChanged() : undefined);
  return (
    <aside aria-label="Meeting details" className="flex flex-col gap-4">
      <dl className="flex flex-col gap-1">
        <Row label="Date">
          {fmtDate(m.heldAt, view.timeZone, { weekday: "short", day: "numeric", month: "short", year: "numeric" })}, {fmtTime(m.heldAt, view.timeZone)}
        </Row>
        {m.recordedMs ? <Row label="Length"><span className="num">{clock(m.recordedMs)}</span></Row> : null}
        <Row label="Type">
          {canEdit ? (
            <select
              aria-label="Meeting type"
              value={m.templateId ?? ""}
              onFocus={() => templates || void act(listMeetingTemplates(), fail).then((t) => t && setTemplates(t.map((x) => ({ id: x.id, name: x.name }))))}
              onChange={(e) => void save({ templateId: e.target.value || null })}
              className="-ml-1.5 h-7 w-full rounded-sm border border-transparent bg-transparent px-1 text-sm hover:border-line-input focus:border-accent"
            >
              <option value="">{m.templateSnapshot.name && !m.templateId ? m.templateSnapshot.name : "Blank"}</option>
              {(templates ?? (m.templateId ? [{ id: m.templateId, name: m.templateSnapshot.name ?? "Template" }] : [])).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          ) : (
            (m.templateSnapshot.name ?? "Blank")
          )}
        </Row>
        <Row label="Mode">{MODE[m.mode] ?? m.mode}</Row>
        <Row label="Language">
          {view.isOwner ? (
            <select aria-label="Language" value={m.language} onChange={(e) => void save({ language: e.target.value })} className="-ml-1.5 h-7 w-full rounded-sm border border-transparent bg-transparent px-1 text-sm hover:border-line-input focus:border-accent">
              {LANGUAGES.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
            </select>
          ) : (
            LANGUAGES.find((l) => l.id === m.language)?.label
          )}
        </Row>
        <Row label="Owner">{view.owner?.name ?? "Unknown"}</Row>
        {view.stats ? (
          <Row label="Activity">
            <span className="num">{view.stats.views} view{view.stats.views === 1 ? "" : "s"}</span> by {view.stats.viewers} {view.stats.viewers === 1 ? "person" : "people"}
            {view.stats.lastEdit ? <span className="text-ink-3">, last edited {view.stats.lastEdit.name ? `by ${view.stats.lastEdit.name} ` : ""}on {fmtDate(view.stats.lastEdit.at, view.timeZone)}</span> : null}
          </Row>
        ) : null}
        <Row label="Project">
          {canEdit ? (
            <PagePicker value={view.linkedPage?.id ? { id: view.linkedPage.id, title: view.linkedPage.title } : null} onChange={(p) => void save({ linkedPageId: p?.id ?? null })} className="-ml-1.5" />
          ) : view.linkedPage?.id ? (
            <Link href={`/p/${view.linkedPage.id}`} className="text-accent-text hover:underline">{view.linkedPage.title || "Untitled"}</Link>
          ) : (
            (view.linkedPage?.title ?? <span className="text-ink-3">None</span>)
          )}
        </Row>
      </dl>
      <AttendeeSection view={view} onChanged={onChanged} fail={fail} />
    </aside>
  );
}
