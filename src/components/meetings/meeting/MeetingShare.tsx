"use client";

/*
 * 7.3 phase C: Share for a meeting. People (members and, where the organisation allows it, clients), a teamspace, the
 * link (it opens only for people who already have access), and for each person what they can see: the summary always,
 * then action items, enhanced notes, transcript, audio, agenda, join link and attendee names. "View as client" shows a
 * client's page from the same data before anything is shared. Owner only. Server: src/server/meetings/sharing.ts.
 */
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { cx } from "@/components/ui/cx";
import { IconCheck, IconCopy } from "@/components/ui/icons";
import { LEVEL_LABEL } from "@/lib/access";
import { getPickerData, getSharing, previewAsClient, removeShare, shareMeeting, updateShare } from "@/server/meeting-actions";
import { PeopleSelect } from "../start/PeopleSelect";
import { act, type View } from "./shared";

type Sharing = Extract<Awaited<ReturnType<typeof getSharing>>, { ok: true }>["data"];
type Row = Sharing["shares"][number];
type Picker = Extract<Awaited<ReturnType<typeof getPickerData>>, { ok: true }>["data"];
type Preview = Extract<Awaited<ReturnType<typeof previewAsClient>>, { ok: true }>["data"];
type ScopeKey = keyof Row["scope"];

const PARTS: { k: ScopeKey; label: string }[] = [
  { k: "action_items", label: "Action items" },
  { k: "agenda", label: "Agenda and place" },
  { k: "join_link", label: "Join link" },
  { k: "attendees", label: "Attendee names" },
  { k: "notes", label: "Enhanced notes" },
  { k: "transcript", label: "Transcript" },
  { k: "audio", label: "Audio" },
];
const LEVELS = ["view", "comment", "edit"] as const;
const RANK = { view: 0, comment: 1, edit: 2 } as const;
const AUDIO_WARNING = "Audio of a client call can include remarks not meant for the client. Share the audio anyway?";

export function MeetingShare({ view, fail }: { view: View; fail: (m: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>Share</Button>
      {open ? <ShareDialog view={view} fail={fail} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function ShareDialog({ view, fail, onClose }: { view: View; fail: (m: string) => void; onClose: () => void }) {
  const [data, setData] = useState<Sharing | null>(null);
  const [picker, setPicker] = useState<Picker | null>(null);
  const [level, setLevel] = useState<(typeof LEVELS)[number]>("view");
  const [ts, setTs] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [preview, setPreview] = useState<{ name: string; data: Preview } | null>(null);
  const load = useCallback(() => void act(getSharing(view.id), fail).then((d) => d && setData(d)), [view.id, fail]);
  useEffect(() => {
    load();
    void act(getPickerData(), fail).then((d) => d && setPicker(d));
  }, [load, fail]);
  const run = async <T,>(p: Promise<{ ok: true; data: T } | { ok: false; error: string }>, done?: string) => {
    setBusy(true);
    setMsg(null);
    const r = await act(p, fail);
    setBusy(false);
    if (r !== undefined) (load(), done && setMsg(done));
    return r;
  };
  const shared = new Set((data?.shares ?? []).flatMap((s) => (s.kind === "user" ? [s.id] : [])).concat(view.owner ? [view.owner.id] : []));
  const sharedTs = new Set((data?.shares ?? []).flatMap((s) => (s.kind === "teamspace" ? [s.id] : [])));
  const cap = data?.limits.clientMaxLevel ?? "comment";

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      className="max-w-xl"
      title={<span title="Everyone you add sees the summary. You choose what else. Nothing is emailed.">{`Share “${view.title || "Untitled meeting"}”`}</span>}
    >
      <div className="flex flex-col gap-5">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="secondary"
            icon={copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
            onClick={() => void navigator.clipboard.writeText(`${window.location.origin}/meetings/${view.id}`).then(() => (setCopied(true), setTimeout(() => setCopied(false), 2000)))}
          >
            {copied ? "Copied" : "Copy link"}
          </Button>
          <span className="text-sm text-ink-3">Opens only for people who already have access.</span>
        </div>

        <section aria-label="Add people" className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-medium text-ink">Add people</h3>
            <label className="flex items-center gap-1.5 text-sm text-ink-2">
              Access
              <select aria-label="Access level" value={level} onChange={(e) => setLevel(e.target.value as typeof level)} className="h-7 rounded-sm border border-line-input bg-surface px-1.5 text-sm">
                {LEVELS.map((l) => <option key={l} value={l}>{LEVEL_LABEL[l]}</option>)}
              </select>
            </label>
          </div>
          {picker ? (
            <PeopleSelect
              people={picker.people.filter((p) => p.id !== view.owner?.id)}
              exclude={shared}
              busy={busy}
              confirmLabel={(n) => (n ? `Share with ${n} ${n === 1 ? "person" : "people"}` : "Share")}
              hint={
                picker.canShareWithClients
                  ? `Clients are guests of the organisation: at most ${LEVEL_LABEL[picker.clientMaxLevel]}; they see the summary and action items, agenda, join link and attendee names until you change it.`
                  : "Clients can't be added in this organisation (Settings, Security)."
              }
              onConfirm={(ids) => void run(shareMeeting(view.id, { principals: ids.map((id) => ({ kind: "user", id })), level }), `Shared with ${ids.length} ${ids.length === 1 ? "person" : "people"}. They have a note in their Inbox.`)}
            />
          ) : (
            <p className="text-sm text-ink-3">Loading people…</p>
          )}
          {picker?.teamspaces.length ? (
            <div className="flex items-center gap-2">
              <select aria-label="Teamspace" value={ts} onChange={(e) => setTs(e.target.value)} className="h-8 min-w-0 flex-1 rounded-sm border border-line-input bg-surface px-1.5 text-sm">
                <option value="">Share with a whole teamspace…</option>
                {picker.teamspaces.filter((t) => !sharedTs.has(t.id)).map((t) => <option key={t.id} value={t.id}>{t.name} ({t.memberIds.length})</option>)}
              </select>
              <Button size="sm" variant="secondary" disabled={!ts || busy} onClick={() => void run(shareMeeting(view.id, { principals: [{ kind: "teamspace", id: ts }], level }), "Shared with the teamspace.").then(() => setTs(""))}>Share</Button>
            </div>
          ) : null}
        </section>

        {msg ? <p role="status" className="text-sm text-ink-3">{msg}</p> : null}

        <section aria-label="Who has access" className="flex flex-col gap-2">
          <h3 className="text-sm font-medium text-ink">Who has access</h3>
          <p className="text-sm text-ink-2">{view.owner?.name ?? "The owner"} (owner) has full access.</p>
          {data && !data.shares.length ? <p className="text-sm text-ink-3">Not shared with anyone yet. Attendees have access through the attendee list.</p> : null}
          {data?.shares.map((r) => (
            <ShareRow
              key={r.shareId}
              r={r}
              cap={cap}
              busy={busy}
              onLevel={(l) => void run(updateShare(view.id, r.shareId, { level: l }))}
              onScope={(k, v) => {
                if (k === "audio" && v && r.guest && !confirm(AUDIO_WARNING)) return;
                void run(updateShare(view.id, r.shareId, { scope: { [k]: v } }));
              }}
              onEnds={(d) => void run(updateShare(view.id, r.shareId, { expiresOn: d || null }))}
              onRemove={() => void run(removeShare(view.id, r.shareId), `Removed ${r.name}. Access ended.`)}
              onPreview={() => void act(previewAsClient(view.id, r.scope), fail).then((p) => p && setPreview({ name: r.name, data: p }))}
            />
          ))}
        </section>

        {preview ? <ClientPreview name={preview.name} p={preview.data} onClose={() => setPreview(null)} /> : (
          <Button size="sm" variant="ghost" className="w-fit" onClick={() => void act(previewAsClient(view.id, {}), fail).then((p) => p && setPreview({ name: "a new client", data: p }))}>
            View as client
          </Button>
        )}
      </div>
    </Dialog>
  );
}

function ShareRow({ r, cap, busy, onLevel, onScope, onEnds, onRemove, onPreview }: { r: Row; cap: "view" | "comment" | "edit"; busy: boolean; onLevel: (l: Row["level"]) => void; onScope: (k: ScopeKey, v: boolean) => void; onEnds: (d: string) => void; onRemove: () => void; onPreview: () => void }) {
  const [more, setMore] = useState(r.guest);
  const levels = LEVELS.filter((l) => !r.guest || RANK[l] <= RANK[cap]);
  return (
    <div className="flex flex-col gap-1.5 rounded-sm bg-surface-sunken px-2.5 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-sm text-ink">
          {r.kind === "teamspace" ? `${r.name} members` : r.name}
          {r.guest ? <span className="ml-1.5 rounded-full bg-surface px-1.5 py-0.5 text-xs text-ink-2">Client</span> : null}
          {r.kind === "teamspace" ? <span className="ml-1.5 text-xs text-ink-3">Teamspace</span> : null}
        </span>
        <select aria-label={`Access for ${r.name}`} value={r.level} disabled={busy} onChange={(e) => onLevel(e.target.value as Row["level"])} className="h-7 rounded-sm border border-line-input bg-surface px-1 text-sm">
          {levels.map((l) => <option key={l} value={l}>{LEVEL_LABEL[l]}</option>)}
          {!levels.includes(r.level as (typeof LEVELS)[number]) ? <option value={r.level}>{LEVEL_LABEL[r.level]}</option> : null}
        </select>
        <Button size="sm" variant="ghost" aria-expanded={more} onClick={() => setMore(!more)}>{more ? "Hide" : "What they see"}</Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={onRemove}>Remove</Button>
      </div>
      {more ? (
        <fieldset className="flex flex-col gap-1.5">
          <legend className="sr-only">What {r.name} can see</legend>
          <span className="text-xs text-ink-3">Summary, always</span>
          <span className="flex flex-wrap gap-x-3 gap-y-1">
            {PARTS.map((p) => (
              <label key={p.k} className="flex min-h-6 items-center gap-1.5 text-sm text-ink-2 pointer-coarse:min-h-9">
                <input type="checkbox" checked={r.scope[p.k]} disabled={busy} onChange={(e) => onScope(p.k, e.target.checked)} className="accent-(--color-accent)" />
                {p.label}
              </label>
            ))}
          </span>
          <span className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-1.5 text-sm text-ink-2">
              Ends on
              <input type="date" aria-label={`End date for ${r.name}`} value={r.expiresOn ?? ""} min={new Date().toISOString().slice(0, 10)} onChange={(e) => onEnds(e.target.value)} className="h-7 rounded-sm border border-line-input bg-surface px-1 text-sm" />
            </label>
            {r.guest ? <Button size="sm" variant="ghost" onClick={onPreview}>View as {r.name}</Button> : null}
          </span>
          {r.guest && r.scope.audio ? <p className="text-xs text-warning-ink">Audio can include remarks not meant for a client.</p> : null}
        </fieldset>
      ) : null}
    </div>
  );
}

/** What a client would be shown, from the server: parts that are off carry no content. */
function ClientPreview({ name, p, onClose }: { name: string; p: Preview; onClose: () => void }) {
  return (
    <section aria-label="View as client" className="flex flex-col gap-2 rounded-md border border-line p-3">
      <div className="flex items-center gap-2">
        <h3 className="flex-1 text-sm font-medium text-ink">What {name} sees</h3>
        <Button size="sm" variant="ghost" onClick={onClose}>Close preview</Button>
      </div>
      <p className="text-base font-semibold text-ink">{p.title || "Untitled meeting"}</p>
      <ul className="flex flex-wrap gap-1.5" aria-label="Parts">
        {p.parts.map((x) => (
          <li key={x.id} className={cx("rounded-full px-2 py-0.5 text-xs", x.on ? "bg-active text-ink" : "bg-surface-sunken text-ink-3 line-through")}>
            {x.label}
            <span className="sr-only">{x.on ? " shown" : " hidden"}</span>
          </li>
        ))}
      </ul>
      {p.summary?.overview ? <p className="text-sm text-ink-2">{p.summary.overview}</p> : <p className="text-sm text-ink-3">Summary appears here once the meeting is summarised.</p>}
      {p.actionItems.length ? <ul className="list-disc pl-5 text-sm text-ink-2">{p.actionItems.map((t, i) => <li key={i}>{t}</li>)}</ul> : null}
      {p.agenda ? <p className="text-sm text-ink-2"><span className="text-ink-3">Agenda: </span>{p.agenda}</p> : null}
      {p.joinUrl ? <p className="text-sm text-ink-2"><span className="text-ink-3">Join: </span>{p.joinUrl}</p> : null}
      {p.attendees.length ? <p className="text-sm text-ink-2"><span className="text-ink-3">With: </span>{p.attendees.join(", ")}</p> : null}
    </section>
  );
}
