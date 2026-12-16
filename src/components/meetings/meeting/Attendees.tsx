"use client";

/*
 * 7.3 phase C on the meeting page: attendee chips under the title (drop the join link on one to send it to them), your
 * Yes / Maybe / No reply, the attendee list in Details (roles, replies, add, remove, clients) and the owner transfer.
 * Everything here is in-app: invitations and link notes land in the Inbox, nothing is emailed from these buttons.
 */
import { useEffect, useState } from "react";
import { Avatar } from "@/components/settings/org/TeamChip";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Input";
import { Popover } from "@/components/ui/Popover";
import { cx } from "@/components/ui/cx";
import { IconClose, IconUserPlus } from "@/components/ui/icons";
import { addAttendees, emailJoinLink, emailReadyState, getPickerData, inviteClient, removeAttendee, respondRsvp, setAttendeeRole, setMeetingAttendees, shareLinkTo, transferOwnership } from "@/server/meeting-actions";
import { LINK_DRAG, PeopleSelect } from "../start/PeopleSelect";
import { act, type Me, type View } from "./shared";

type Picker = Extract<Awaited<ReturnType<typeof getPickerData>>, { ok: true }>["data"];
/** Loads who can be picked the first time it is needed. */
function usePicker(fail: (m: string) => void) {
  const [data, setData] = useState<Picker | null>(null);
  const load = () => data || void act(getPickerData(), fail).then((d) => d && setData(d));
  return { data, load };
}

export const RSVP_TEXT = { pending: "No reply", accepted: "Yes", tentative: "Maybe", declined: "No" } as const;
const ROLE_TEXT = { host: "Editor", attendee: "Attendee", optional: "Optional", viewer: "Viewer" } as const;
const ROLE_HINT = { host: "Can edit, like the owner but can't share or delete", attendee: "Can edit notes and action items", optional: "Optional: like an attendee", viewer: "Can read, not edit" } as const;

/**
 * Sends the join link to people in PBS (an Inbox note each). People who aren't on the meeting are asked about first:
 * they'd be added as attendees (and invited) before the link goes.
 */
export async function sendLink(meetingId: string, ids: string[], fail: (m: string) => void): Promise<string | undefined> {
  let r = await act(shareLinkTo(meetingId, ids), fail);
  if (!r) return undefined;
  if (r.needsAdd.length) {
    const names = r.needsAdd.map((p) => p.name).join(", ");
    if (!confirm(`${names} ${r.needsAdd.length === 1 ? "isn't" : "aren't"} on this meeting yet. Add ${r.needsAdd.length === 1 ? "them" : "them"} as ${r.needsAdd.length === 1 ? "an attendee" : "attendees"} (they get an invitation) and send the link?`)) return undefined;
    r = await act(shareLinkTo(meetingId, ids, true), fail);
    if (!r) return undefined;
  }
  return `Link sent to ${r.notified} ${r.notified === 1 ? "person" : "people"} in PBS${r.added ? `, ${r.added} added as ${r.added === 1 ? "an attendee" : "attendees"}` : ""}.`;
}

function useLinkDrop(view: View, fail: (m: string) => void, say: (m: string) => void) {
  const canDrop = Boolean(view.meeting.joinUrl) && (view.level === "edit" || view.level === "full");
  const [over, setOver] = useState<string | null>(null);
  return {
    over,
    props: (key: string, userId: string | null) =>
      canDrop && userId
        ? {
            onDragOver: (e: React.DragEvent) => e.dataTransfer.types.includes(LINK_DRAG) && (e.preventDefault(), setOver(key)),
            onDragLeave: () => setOver((o) => (o === key ? null : o)),
            onDrop: (e: React.DragEvent) => {
              if (!e.dataTransfer.types.includes(LINK_DRAG)) return;
              e.preventDefault();
              setOver(null);
              if (e.dataTransfer.getData(LINK_DRAG) !== view.id) return; // a link from another meeting
              void sendLink(view.id, [userId], fail).then((m) => m && say(m));
            },
          }
        : {},
  };
}

/** The people on the meeting as chips under the title. With a join link, each is a drop target for the link chip. */
export function AttendeeChips({ view, fail }: { view: View; fail: (m: string) => void }) {
  const [msg, setMsg] = useState<string | null>(null);
  const drop = useLinkDrop(view, fail, setMsg);
  if (!view.attendees.length) return null;
  const canDrop = Boolean(view.meeting.joinUrl) && (view.level === "edit" || view.level === "full");
  return (
    <div className="mt-1 flex flex-col gap-1">
      <ul aria-label="Attendees" className="flex flex-wrap gap-1.5">
        {view.attendees.slice(0, 12).map((a) => (
          <li
            key={a.id}
            {...drop.props(a.id, a.userId)}
            title={canDrop && a.userId ? "Drop the join link here to send it" : undefined}
            className={cx("inline-flex h-7 max-w-52 items-center gap-1.5 rounded-full border bg-surface-raised pr-2.5 pl-0.5 text-sm text-ink", drop.over === a.id ? "border-(--accent-mark) bg-active" : "border-line")}
          >
            <Avatar name={a.name} />
            <span className="truncate">{a.name}</span>
            {a.guestUserId ? <span className="shrink-0 text-xs text-ink-3">Client</span> : null}
            {a.rsvp !== "pending" ? <span className="shrink-0 text-xs text-ink-3">{RSVP_TEXT[a.rsvp]}</span> : null}
          </li>
        ))}
        {view.attendees.length > 12 ? <li className="self-center text-sm text-ink-3">+{view.attendees.length - 12} more in Details</li> : null}
      </ul>
      {msg ? <span role="status" className="text-sm text-ink-3">{msg}</span> : null}
    </div>
  );
}

/** "Are you coming?" for someone on the attendee list. */
export function RsvpBar({ view, me, fail, onChanged }: { view: View; me: Me; fail: (m: string) => void; onChanged: () => void }) {
  const mine = view.attendees.find((a) => a.userId === me.id);
  const [pending, setPending] = useState(false);
  if (!mine || view.isOwner || view.meeting.status === "cancelled") return null;
  const reply = async (v: "accepted" | "tentative" | "declined") => {
    setPending(true);
    if ((await act(respondRsvp(view.id, v), fail)) !== undefined) onChanged();
    setPending(false);
  };
  return (
    <div role="group" aria-label="Are you coming?" className="mt-1 flex flex-wrap items-center gap-2 text-sm">
      <span className="text-ink-3">Are you coming?</span>
      {(["accepted", "tentative", "declined"] as const).map((v) => (
        <Button key={v} size="sm" variant={mine.rsvp === v ? "primary" : "secondary"} aria-pressed={mine.rsvp === v} disabled={pending} onClick={() => void reply(v)}>
          {RSVP_TEXT[v]}
        </Button>
      ))}
    </div>
  );
}

/** Details panel: the attendee list with roles, replies and the controls that fit the person's level. */
export function AttendeeSection({ view, onChanged, fail }: { view: View; onChanged: () => void; fail: (m: string) => void }) {
  const canEdit = view.level === "edit" || view.level === "full";
  const owner = view.level === "full";
  const [msg, setMsg] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const picker = usePicker(fail);
  const drop = useLinkDrop(view, fail, setMsg);
  const here = new Set(view.attendees.flatMap((a) => (a.userId ? [a.userId] : [])).concat(view.owner ? [view.owner.id] : []));
  const run = async <T,>(p: Promise<{ ok: true; data: T } | { ok: false; error: string }>) => {
    setBusy(true);
    const r = await act(p, fail);
    setBusy(false);
    if (r !== undefined) onChanged();
    return r;
  };
  return (
    <div className="flex flex-col gap-1.5">
      <h3 className="text-sm font-medium text-ink-3">Attendees</h3>
      <ul className="flex flex-col gap-0.5">
        {view.attendees.map((a) => {
          const isOwner = a.userId === view.owner?.id;
          return (
            <li key={a.id} {...drop.props(a.id, a.userId)} className={cx("flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded-sm px-1 py-0.5 text-sm", drop.over === a.id && "bg-active")}>
              <Avatar name={a.name} />
              <span className="min-w-0 flex-1 truncate">{a.name}</span>
              {a.isExternal ? <span className="text-xs text-ink-3">Outside</span> : a.guestUserId ? <span className="rounded-full bg-surface-sunken px-1.5 text-xs text-ink-2">Client</span> : null}
              <span className="num text-xs text-ink-3">{RSVP_TEXT[a.rsvp]}</span>
              {isOwner ? (
                <span className="text-xs text-ink-3">Owner</span>
              ) : owner && a.userId && !a.guestUserId ? (
                <select aria-label={`Role of ${a.name}`} title={ROLE_HINT[a.role]} value={a.role} disabled={busy} onChange={(e) => void run(setAttendeeRole(view.id, a.id, e.target.value))} className="h-6 rounded-sm border border-transparent bg-transparent px-0.5 text-xs text-ink-2 hover:border-line-input focus:border-accent">
                  {(Object.keys(ROLE_TEXT) as (keyof typeof ROLE_TEXT)[]).map((r) => <option key={r} value={r}>{ROLE_TEXT[r]}</option>)}
                </select>
              ) : a.userId && !a.guestUserId ? (
                <span className="text-xs text-ink-3">{ROLE_TEXT[a.role]}</span>
              ) : null}
              {canEdit && !isOwner && (!a.guestUserId || owner) ? (
                <button type="button" aria-label={`Remove ${a.name}`} disabled={busy} onClick={() => void run(removeAttendee(view.id, a.id))} className="grid size-6 shrink-0 place-items-center rounded-sm text-ink-3 hover:bg-hover hover:text-ink pointer-coarse:size-9">
                  <IconClose size={12} />
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>
      {msg ? <span role="status" className="text-sm text-ink-3">{msg}</span> : null}
      {canEdit ? (
        <Popover
          open={open}
          onOpenChange={(o) => (setOpen(o), o && picker.load())}
          className="flex w-80 flex-col gap-2 p-2"
          trigger={<Button size="sm" variant="ghost" icon={<IconUserPlus size={14} />} className="-ml-2.5 w-fit">Add people</Button>}
        >
          {picker.data ? (
            <>
              <PeopleSelect
                people={picker.data.people.filter((p) => owner || !p.guest)}
                teamspaces={picker.data.teamspaces}
                exclude={here}
                busy={busy}
                confirmLabel={(n) => (n ? `Add ${n} ${n === 1 ? "person" : "people"}` : "Add")}
                hint={picker.data.canShareWithClients ? "Clients can be added only by the owner. They see only what Share allows." : undefined}
                onConfirm={(ids) => void run(addAttendees(view.id, { userIds: ids })).then((r) => r && (setOpen(false), setMsg(`Added ${r.added} ${r.added === 1 ? "person" : "people"}; they have an invitation in their Inbox.`)))}
                onLinkDrop={view.meeting.joinUrl ? (id, from) => from === view.id && void sendLink(view.id, [id], fail).then((m) => m && (setMsg(m), onChanged())) : undefined}
              />
              <Outside view={view} busy={busy} onSave={(list) => run(setMeetingAttendees(view.id, list)).then(() => setOpen(false))} />
              {owner && picker.data.canShareWithClients ? <ClientByEmail view={view} busy={busy} onSave={(e, n) => run(inviteClient(view.id, { email: e, name: n })).then((r) => r && setOpen(false))} /> : null}
            </>
          ) : (
            <p className="p-2 text-sm text-ink-3">Loading people…</p>
          )}
        </Popover>
      ) : null}
    </div>
  );
}

function Outside({ view, busy, onSave }: { view: View; busy: boolean; onSave: (list: unknown[]) => void }) {
  const [v, setV] = useState({ name: "", email: "" });
  const ok = v.name.trim() && (!v.email.trim() || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email.trim()));
  const keep = view.attendees.filter((a) => a.userId !== view.owner?.id && !a.guestUserId).map((a) => (a.userId ? { userId: a.userId } : { name: a.name, email: a.email }));
  return (
    <form onSubmit={(e) => (e.preventDefault(), e.stopPropagation(), ok && onSave([...keep, { name: v.name.trim(), email: v.email.trim() || null }]))} aria-label="Add someone outside the firm" className="flex flex-col gap-1.5 border-t border-line pt-2">
      <span className="text-xs font-medium text-ink-3">Someone outside the firm (no account, nothing is sent)</span>
      <Input aria-label="Name" placeholder="Name" maxLength={80} value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />
      <Input aria-label="Email (optional)" type="email" placeholder="Email (optional)" maxLength={200} value={v.email} onChange={(e) => setV({ ...v, email: e.target.value })} />
      <Button type="submit" size="sm" variant="secondary" disabled={!ok || busy} className="self-end">Add</Button>
    </form>
  );
}

function ClientByEmail({ busy, onSave }: { view: View; busy: boolean; onSave: (email: string, name: string) => void }) {
  const [v, setV] = useState({ name: "", email: "" });
  const ok = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email.trim());
  return (
    <form onSubmit={(e) => (e.preventDefault(), e.stopPropagation(), ok && onSave(v.email.trim(), v.name.trim()))} aria-label="Add a client by email" className="flex flex-col gap-1.5 border-t border-line pt-2">
      <span className="text-xs font-medium text-ink-3">A client with no account yet (a guest account, no email is sent)</span>
      <Input aria-label="Client name" placeholder="Name" maxLength={80} value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />
      <Input aria-label="Client email" type="email" placeholder="Email" maxLength={200} value={v.email} onChange={(e) => setV({ ...v, email: e.target.value })} />
      <Button type="submit" size="sm" variant="secondary" disabled={!ok || busy} className="self-end">Add client</Button>
    </form>
  );
}

/** Owner only: hand the meeting to another member. The previous owner stays as an Editor. */
export function TransferOwner({ view, open, onOpenChange, fail, onDone }: { view: View; open: boolean; onOpenChange: (o: boolean) => void; fail: (m: string) => void; onDone: () => void }) {
  const picker = usePicker(fail);
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) picker.load();
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const members = (picker.data?.people ?? []).filter((p) => !p.guest && p.id !== view.owner?.id);
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Transfer ownership"
      description="The new owner can share, move and delete this meeting. You stay on it as an Editor."
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            disabled={!to || busy}
            onClick={async () => {
              setBusy(true);
              const r = await act(transferOwnership(view.id, to), fail);
              setBusy(false);
              if (r !== undefined) (onOpenChange(false), onDone());
            }}
          >
            Transfer
          </Button>
        </>
      }
    >
      <label className="flex flex-col gap-1 text-sm text-ink-2">
        New owner
        <select value={to} onChange={(e) => setTo(e.target.value)} className="h-9 rounded-sm border border-line-input bg-surface px-2 text-sm text-ink focus:border-accent">
          <option value="">Choose a member</option>
          {members.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </label>
    </Dialog>
  );
}

/**
 * "Share link to…": pick several people (the same multi-select) and each gets an in-app note with the link. The keyboard
 * path for dragging the link chip onto a person. With `email`, the opt-in "Email the link…" for people who already have
 * access; it appears only when the organisation has email set up.
 */
export function ShareLinkTo({ view, fail, email: emailProp, invite, onSaid }: { view: View; fail: (m: string) => void; email?: boolean; invite?: boolean; onSaid: (m: string) => void }) {
  const email = emailProp || invite;
  const picker = usePicker(fail);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState<boolean | null>(null);
  useEffect(() => {
    if (email) void emailReadyState().then((r) => setReady(r.ok && r.data.ready));
  }, [email]);
  if (email && !ready) return null;
  const withAccount = view.attendees.flatMap((a) => (a.userId && a.userId !== view.owner?.id ? [{ id: a.userId, name: a.name, guest: Boolean(a.guestUserId) }] : []));
  const people = email ? withAccount : (picker.data?.people ?? []).filter((p) => p.id !== view.owner?.id).map((p) => ({ id: p.id, name: p.name, guest: p.guest }));
  const go = async (ids: string[]) => {
    setBusy(true);
    if (email) {
      const r = await act(emailJoinLink(view.id, ids, Boolean(invite)), fail);
      if (r) onSaid(`Emailed ${r.emailed} ${r.emailed === 1 ? "person" : "people"}${r.failed ? `, ${r.failed} failed` : ""}.`);
    } else {
      const m = await sendLink(view.id, ids, fail);
      if (m) onSaid(m);
    }
    setBusy(false);
    setOpen(false);
  };
  return (
    <Popover
      open={open}
      onOpenChange={(o) => (setOpen(o), o && !email && picker.load())}
      className="w-80 p-2"
      trigger={<Button size="sm" variant="ghost">{invite ? "Email invitation…" : email ? "Email the link…" : "Share link to…"}</Button>}
    >
      {people.length || email ? (
        <PeopleSelect
          people={people}
          busy={busy}
          confirmLabel={(n) => (n ? `${invite ? "Invite" : email ? "Email" : "Send to"} ${n} ${n === 1 ? "person" : "people"}` : email ? "Email" : "Send")}
          hint={invite ? "Sends the date, time and link with a calendar file, only to people who already have access. Nothing is sent until you press the button." : email ? "Sent only to people who already have access, with your email set-up. Nothing is sent until you press the button." : "Sends an in-app note. People not on the meeting are asked about first."}
          onConfirm={(ids) => void go(ids)}
        />
      ) : (
        <p className="p-2 text-sm text-ink-3">Loading people…</p>
      )}
    </Popover>
  );
}
