"use client";
/*
 * 7.3 details panel (MT-1, MT-5, MT-13): date, length, type (template), language, linked project or client page
 * (editable), owner, and the attendee list (Attendees.tsx). What each share can see is in the Share dialog.
 */
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Input";
import { dayKey } from "../list/group";
import { zonedToUtc } from "../list/sections";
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
  const [pendingType, setPendingType] = useState<string | null>(null); // a template id ("" = none) waiting for "Also change the note sections?"
  const save = async (patch: Record<string, unknown>) => ((await act(updateMeetingDetails(view.id, patch), fail)) !== undefined ? onChanged() : undefined);
  return (
    <aside aria-label="Meeting details" className="flex flex-col gap-4">
      <dl className="flex flex-col gap-1">
        <Row label="Date">
          {canEdit && m.status === "ready" ? (
            <HeldAt iso={m.heldAt} timeZone={view.timeZone} onSave={(iso) => void save({ heldAt: iso })} />
          ) : (
            <>
              {fmtDate(m.heldAt, view.timeZone, { weekday: "short", day: "numeric", month: "short", year: "numeric" })}, {fmtTime(m.heldAt, view.timeZone)}
            </>
          )}
        </Row>
        {m.recordedMs ? <Row label="Length"><span className="num">{clock(m.recordedMs)}</span></Row> : null}
        <Row label="Type">
          {canEdit ? (
            <select
              aria-label="Meeting type"
              value={m.templateId ?? ""}
              onFocus={() => templates || void act(listMeetingTemplates(), fail).then((t) => t && setTemplates(t.map((x) => ({ id: x.id, name: x.name }))))}
              onChange={(e) => e.target.value !== (m.templateId ?? "") && setPendingType(e.target.value)}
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
      <Dialog
        open={pendingType !== null}
        onOpenChange={(o) => !o && setPendingType(null)}
        title="Also change the note sections?"
        description="Switching replaces the sections the AI notes are written in. Your own notes are never changed."
        footer={
          <>
            <Button variant="ghost" onClick={() => setPendingType(null)}>Cancel</Button>
            <Button variant="secondary" onClick={() => (void save({ templateId: pendingType || null }), setPendingType(null))}>Keep sections</Button>
            <Button variant="primary" onClick={() => (void save({ templateId: pendingType || null, switchSections: true }), setPendingType(null))}>Switch sections</Button>
          </>
        }
      />
    </aside>
  );
}

/** The date a held meeting took place, in the workspace time zone; saved with a button so half-typed values never go out. */
function HeldAt({ iso, timeZone, onSave }: { iso: string; timeZone: string; onSave: (iso: string) => void }) {
  const at = new Date(iso);
  const was = { date: dayKey(at, timeZone), time: new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone }).format(at) };
  const [date, setDate] = useState(was.date);
  const [time, setTime] = useState(was.time);
  const next = zonedToUtc(date, time, timeZone);
  const future = next !== null && next.getTime() > Date.now() + 60_000;
  const dirty = date !== was.date || time !== was.time;
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      <Input aria-label="Date held" type="date" value={date} max={dayKey(new Date(), timeZone)} onChange={(e) => setDate(e.target.value)} className="num h-8 w-36" />
      <Input aria-label="Time held" type="time" value={time} onChange={(e) => setTime(e.target.value)} className="num h-8 w-28" />
      {dirty ? (
        <Button size="sm" variant="secondary" disabled={!next || future} onClick={() => next && onSave(next.toISOString())}>Save</Button>
      ) : null}
      {future ? <span className="w-full text-xs text-danger-ink">A held meeting can't be in the future.</span> : null}
    </span>
  );
}
