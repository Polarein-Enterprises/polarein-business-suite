"use client";
/*
 * 7.3 details panel (MT-1, MT-5, MT-13): date, length, type (template), language, attendees (editable), linked
 * project or client page (editable), owner; and for the owner, what each share of the meeting can see.
 */
import { useEffect, useState } from "react";
import { listMeetingTemplates, listShareScopes, setMeetingAttendees, setShareScope, updateMeetingDetails } from "@/server/meeting-actions";
import { clock } from "@/lib/meetings/transcript";
import { AttendeePicker, type Attendee } from "../start/AttendeePicker";
import { PagePicker } from "../start/PagePicker";
import { Popover } from "@/components/ui/Popover";
import { Button } from "@/components/ui/Button";
import Link from "next/link";
import { act, fmtDate, fmtTime, LANGUAGES, type Person, type View } from "./shared";

const MODE: Record<string, string> = { in_person: "In person", online: "Online call", upload: "Uploaded recording", phone_call: "Phone call", notes_only: "Notes only" };

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[88px_1fr] items-start gap-2 text-sm">
      <dt className="pt-1 text-ink-3">{label}</dt>
      <dd className="min-w-0 pt-1 text-ink">{children}</dd>
    </div>
  );
}

export function Details({ view, people, onChanged, fail }: { view: View; people: Person[]; onChanged: () => void; fail: (m: string) => void }) {
  const canEdit = view.level === "edit" || view.level === "full";
  const m = view.meeting;
  const [templates, setTemplates] = useState<{ id: string; name: string }[] | null>(null);
  const [attendees, setAttendees] = useState<Attendee[]>(() => view.attendees.filter((a) => a.userId !== view.owner?.id).map((a) => (a.userId ? { userId: a.userId } : { name: a.name, email: a.email })));
  const save = async (patch: Record<string, unknown>) => ((await act(updateMeetingDetails(view.id, patch), fail)) !== undefined ? onChanged() : undefined);
  const saveAttendees = async (next: Attendee[]) => {
    setAttendees(next);
    if ((await act(setMeetingAttendees(view.id, next), fail)) !== undefined) onChanged();
  };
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
        <Row label="Project">
          {canEdit ? (
            <PagePicker value={view.linkedPage?.id ? { id: view.linkedPage.id, title: view.linkedPage.title } : null} onChange={(p) => void save({ linkedPageId: p?.id ?? null })} className="-ml-1.5" />
          ) : view.linkedPage?.id ? (
            <Link href={`/p/${view.linkedPage.id}`} className="text-accent hover:underline">{view.linkedPage.title || "Untitled"}</Link>
          ) : (
            (view.linkedPage?.title ?? <span className="text-ink-3">None</span>)
          )}
        </Row>
      </dl>
      <div className="flex flex-col gap-1.5">
        <h3 className="text-sm font-medium text-ink-3">Attendees</h3>
        <ul className="flex flex-col gap-1">
          {view.attendees.map((a) => (
            <li key={a.id} className="flex items-center gap-2 text-sm">
              <span className="grid size-6 shrink-0 place-items-center rounded-full bg-surface-sunken text-xs font-medium text-ink-2">{a.name.slice(0, 1).toUpperCase()}</span>
              <span className="min-w-0 flex-1 truncate">{a.name}</span>
              {a.isExternal ? <span className="text-xs text-ink-3">Outside</span> : a.userId === view.owner?.id ? <span className="text-xs text-ink-3">Owner</span> : null}
            </li>
          ))}
        </ul>
        {canEdit ? (
          <Popover className="w-80 p-2" trigger={<Button size="sm" variant="ghost" className="-ml-2.5 w-fit">Edit attendees</Button>}>
            <AttendeePicker people={people.filter((p) => p.id !== view.owner?.id)} value={attendees} onChange={(n) => void saveAttendees(n)} />
          </Popover>
        ) : null}
      </div>
      {view.level === "full" ? <ShareScopes view={view} fail={fail} /> : null}
    </aside>
  );
}

type ScopeRow = Extract<Awaited<ReturnType<typeof listShareScopes>>, { ok: true }>["data"][number];
const PARTS = [
  { k: "action_items", label: "Action items" },
  { k: "notes", label: "Enhanced notes" },
  { k: "transcript", label: "Transcript" },
  { k: "audio", label: "Audio" },
] as const;

/** "What they can see" per share (spec Sharing): Summary always; the rest per recipient. */
function ShareScopes({ view, fail }: { view: View; fail: (m: string) => void }) {
  const [rows, setRows] = useState<ScopeRow[] | null>(null);
  const load = () => void act(listShareScopes(view.id), fail).then((r) => r && setRows(r));
  useEffect(() => {
    load();
    window.addEventListener("focus", load); // shares are added in the Share popover
    return () => window.removeEventListener("focus", load);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!rows?.length) return null;
  const toggle = async (r: ScopeRow, k: (typeof PARTS)[number]["k"], v: boolean) => {
    if (k === "audio" && v && r.guest && !confirm("Audio of a client call can include remarks not meant for the client. Share the audio anyway?")) return;
    const scope = { ...r.scope, [k]: v };
    setRows((rs) => rs?.map((x) => (x.shareId === r.shareId ? { ...x, scope } : x)) ?? rs);
    if ((await act(setShareScope(view.id, r.shareId, scope), fail)) === undefined) load();
  };
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-sm font-medium text-ink-3">What shares can see</h3>
      {rows.map((r) => (
        <fieldset key={r.shareId} className="flex flex-col gap-1 rounded-sm bg-surface-sunken px-2.5 py-2">
          <legend className="sr-only">{r.name}</legend>
          <span className="text-sm text-ink">
            {r.name ?? "Someone"}
            {r.guest ? <span className="ml-1.5 text-xs text-ink-3">Client</span> : null}
          </span>
          <span className="text-xs text-ink-3">Summary, always</span>
          <span className="flex flex-wrap gap-x-3 gap-y-1">
            {PARTS.map((p) => (
              <label key={p.k} className="flex items-center gap-1.5 text-xs text-ink-2">
                <input type="checkbox" checked={r.scope[p.k]} onChange={(e) => void toggle(r, p.k, e.target.checked)} className="accent-(--color-accent)" />
                {p.label}
              </label>
            ))}
          </span>
        </fieldset>
      ))}
    </div>
  );
}
