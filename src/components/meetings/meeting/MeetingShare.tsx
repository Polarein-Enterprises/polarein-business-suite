"use client";

/*
 * 7.3 phase C: Share for a meeting. People (members and, where the organisation allows it, clients), groups (teams), teamspaces, the
 * link (it opens only for people who already have access), and for each person what they can see: the summary always,
 * then action items, enhanced notes, transcript, audio, agenda, join link and attendee names. "View as client" shows a
 * client's page from the same data before anything is shared. Owner only. Server: src/server/meetings/sharing.ts.
 */
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { cx } from "@/components/ui/cx";
import { Avatar } from "@/components/settings/org/TeamChip";
import { Input } from "@/components/ui/Input";
import { IconCheck, IconCopy, IconUsers, IconWorkspace } from "@/components/ui/icons";
import { LEVEL_LABEL } from "@/lib/access";
import { getPickerData, getShareTargets, getSharing, previewAsClient, removeShare, shareMeeting, updateShare } from "@/server/meeting-actions";
import { rankPeople } from "@/lib/people-search";
import { act, type View } from "./shared";

type Sharing = Extract<Awaited<ReturnType<typeof getSharing>>, { ok: true }>["data"];
type Row = Sharing["shares"][number];
type Picker = Extract<Awaited<ReturnType<typeof getPickerData>>, { ok: true }>["data"];
type Targets = Extract<Awaited<ReturnType<typeof getShareTargets>>, { ok: true }>["data"];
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
const KIND_LABEL = { user: "Person", team: "Group", teamspace: "Teamspace" } as const;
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
  const [targets, setTargets] = useState<Targets | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [preview, setPreview] = useState<{ name: string; data: Preview } | null>(null);
  const load = useCallback(() => void act(getSharing(view.id), fail).then((d) => d && setData(d)), [view.id, fail]);
  useEffect(() => {
    load();
    void act(getPickerData(), fail).then((d) => d && setPicker(d));
    void act(getShareTargets(), fail).then((d) => d && setTargets(d));
  }, [load, fail]);
  const run = async <T,>(p: Promise<{ ok: true; data: T } | { ok: false; error: string }>, done?: string) => {
    setBusy(true);
    setMsg(null);
    const r = await act(p, fail);
    setBusy(false);
    if (r !== undefined) (load(), done && setMsg(done));
    return r;
  };
  const sharedIds = new Set((data?.shares ?? []).map((s) => s.id).concat(view.owner ? [view.owner.id] : []));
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

        <section aria-label="Add people, groups and teamspaces" className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-medium text-ink">Share with</h3>
            <label className="flex items-center gap-1.5 text-sm text-ink-2">
              Access
              <select aria-label="Access level" value={level} onChange={(e) => setLevel(e.target.value as typeof level)} className="h-7 rounded-sm border border-line-input bg-surface px-1.5 text-sm">
                {LEVELS.map((l) => <option key={l} value={l}>{LEVEL_LABEL[l]}</option>)}
              </select>
            </label>
          </div>
          {picker && targets ? (
            <SharePicker
              people={picker.people.filter((p) => p.id !== view.owner?.id)}
              groups={targets.groups}
              teamspaces={targets.teamspaces}
              exclude={sharedIds}
              busy={busy}
              hint={
                picker.canShareWithClients
                  ? `Clients are guests of the organisation: at most ${LEVEL_LABEL[picker.clientMaxLevel]}; they see the summary and action items, agenda, join link and attendee names until you change it. Groups and teamspaces reach members only, never clients.`
                  : "Clients can't be added in this organisation (Settings, Security)."
              }
              onConfirm={(picked) => void run(shareMeeting(view.id, { principals: picked, level }), `Shared with ${picked.length} ${picked.length === 1 ? "person or group" : "people and groups"}. People have a note in their Inbox.`)}
            />
          ) : (
            <p className="text-sm text-ink-3">Loading…</p>
          )}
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
          <span className="mr-2 inline-grid size-5 place-items-center align-middle text-ink-3" role="img" aria-label={KIND_LABEL[r.kind]}>
            {r.kind === "user" ? <Avatar name={r.name} /> : r.kind === "team" ? <IconUsers size={14} /> : <IconWorkspace size={14} />}
          </span>
          {r.name}
          {r.guest ? <span className="ml-1.5 rounded-full bg-surface px-1.5 py-0.5 text-xs text-ink-2">Client</span> : null}
          {r.kind !== "user" ? <span className="ml-1.5 text-xs text-ink-3">{KIND_LABEL[r.kind]} · {r.members} {r.members === 1 ? "member" : "members"}</span> : null}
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

type Pick = { kind: "user" | "team" | "teamspace"; id: string };
type Option = Pick & { name: string; sub: string; email?: string; guest?: boolean };

/** One search box over People, Groups and Teamspaces; click toggles, the share button sends everything picked at once. */
function SharePicker({ people, groups, teamspaces, exclude, busy, hint, onConfirm }: { people: Picker["people"]; groups: Targets["groups"]; teamspaces: Targets["teamspaces"]; exclude: ReadonlySet<string>; busy: boolean; hint: string; onConfirm: (p: Pick[]) => void }) {
  const [q, setQ] = useState("");
  const [sel, setSel] = useState<Option[]>([]);
  const key = (o: Pick) => `${o.kind}:${o.id}`;
  const on = new Set(sel.map(key));
  const n = (c: number) => `${c} ${c === 1 ? "member" : "members"}`;
  const sections: { title: string; items: Option[] }[] = [
    { title: "People", items: rankPeople(people.filter((p) => !exclude.has(p.id)), q, (p) => [p.name, p.email]).map((p) => ({ kind: "user" as const, id: p.id, name: p.name, sub: "", email: p.email, guest: p.guest })) },
    { title: "Groups", items: rankPeople(groups.filter((g) => !exclude.has(g.id)), q, (g) => [g.name]).map((g) => ({ kind: "team" as const, id: g.id, name: g.name, sub: n(g.members) })) },
    { title: "Teamspaces", items: rankPeople(teamspaces.filter((t) => !exclude.has(t.id)), q, (t) => [t.name]).map((t) => ({ kind: "teamspace" as const, id: t.id, name: t.name, sub: n(t.members) })) },
  ];
  const toggle = (o: Option) => setSel((c) => (c.some((x) => key(x) === key(o)) ? c.filter((x) => key(x) !== key(o)) : [...c, o]));
  const send = () => sel.length && !busy && (onConfirm(sel.map(({ kind, id }) => ({ kind, id }))), setSel([]));
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-1 rounded-sm border border-line-input bg-surface px-1.5 py-1">
        {sel.map((o) => (
          <button key={key(o)} type="button" aria-label={`Deselect ${o.name}`} onClick={() => toggle(o)} className="inline-flex h-6 items-center gap-1 rounded-full bg-active px-2 text-xs text-ink">
            {o.kind === "team" ? <IconUsers size={12} /> : o.kind === "teamspace" ? <IconWorkspace size={12} /> : null}
            {o.name}
          </button>
        ))}
        <Input type="search" aria-label="Search people, groups and teamspaces" placeholder="Add people, groups, teamspaces" value={q} autoFocus onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), send())} className="min-w-40 flex-1 border-0" />
      </div>
      <div className="flex max-h-56 flex-col overflow-y-auto rounded-sm p-0.5">
        {sections.map((sec) => (sec.items.length ? (
          <div key={sec.title} role="group" aria-label={sec.title}>
            <h4 className="px-2 pt-1.5 pb-0.5 text-xs text-ink-3">{sec.title}</h4>
            {sec.items.map((o) => (
              <label key={key(o)} className={cx("flex min-h-8 cursor-pointer items-center gap-2.5 rounded-sm px-2 text-sm text-ink pointer-coarse:min-h-11", on.has(key(o)) ? "bg-active" : "hover:bg-hover")}>
                <input type="checkbox" checked={on.has(key(o))} onChange={() => toggle(o)} className="size-4 shrink-0 accent-(--color-accent)" />
                <span className="grid size-6 shrink-0 place-items-center text-ink-3" role="img" aria-label={KIND_LABEL[o.kind]}>
                  {o.kind === "user" ? <Avatar name={o.name} /> : o.kind === "team" ? <IconUsers size={16} /> : <IconWorkspace size={16} />}
                </span>
                <span className="min-w-0 flex-1 truncate">{o.name}{o.sub ? <span className="ml-1.5 text-xs text-ink-3">{o.sub}</span> : null}</span>
                {o.guest ? <span className="shrink-0 rounded-full bg-surface-sunken px-1.5 py-0.5 text-xs text-ink-2">Client</span> : null}
              </label>
            ))}
          </div>
        ) : null))}
        {sections.every((x) => !x.items.length) ? <p className="px-2 py-1.5 text-sm text-ink-3">Nothing matches.</p> : null}
      </div>
      <p className="text-xs text-ink-3">{hint}</p>
      <Button size="sm" disabled={!sel.length || busy} onClick={send} className="self-end">
        {sel.length ? `Share with ${sel.length}` : "Share"}
      </Button>
    </div>
  );
}
