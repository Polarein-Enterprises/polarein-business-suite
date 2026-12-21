"use client";
/*
 * 7.3 action items (MT-11): rows with a tick, text, owner, due date (the words as said stay as a hint), clock chip and
 * status; add, edit on blur, Dismiss/Restore. "Send to tasks": pick a destination (listTaskTargets, preselected from
 * the template or the firm default), see what each field maps to and what won't be sent, then send the ticked rows.
 * Sent rows link to their task, or say "Task removed".
 */
import Link from "next/link";
import { useEffect, useState } from "react";
import { addActionItem, listActionItems, listTaskTargets, sendActionItems, setActionDone, updateActionItem } from "@/server/meeting-actions";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { cx } from "@/components/ui/cx";
import { IconArrowUpRight, IconPlus, IconWarning } from "@/components/ui/icons";
import { Chips } from "./Summary";
import { ReviewTasks } from "./ReviewTasks";
import { TargetDialog } from "@/components/settings/meetings/TaskTargets";
import { act, type Person, type View } from "./shared";

type Row = Extract<Awaited<ReturnType<typeof listActionItems>>, { ok: true }>["data"][number];
type Target = Extract<Awaited<ReturnType<typeof listTaskTargets>>, { ok: true }>["data"]["targets"][number];

const cell = "h-8 rounded-sm border border-transparent bg-transparent px-1.5 text-sm text-ink hover:border-line-input focus:border-accent focus:bg-field focus:outline-none disabled:hover:border-transparent";

export function ActionItems({ view, isAdmin, people, startOf, onJump, notify, fail }: { view: View; isAdmin: boolean; people: Person[]; startOf: (id: string) => number | undefined; onJump: (id: string) => void; notify: (m: string) => void; fail: (m: string) => void }) {
  const canEdit = view.level === "edit" || view.level === "full";
  const [rows, setRows] = useState<Row[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [sendOpen, setSendOpen] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [showDismissed, setShowDismissed] = useState(false);
  const load = async () => {
    const r = await act(listActionItems(view.id), fail);
    if (r) setRows(r);
  };
  useEffect(() => void load(), [view.meeting.summaryStatus]); // eslint-disable-line react-hooks/exhaustive-deps

  const patch = async (id: string, p: Record<string, unknown>) => {
    setRows((rs) => rs?.map((r) => (r.item.id === id ? { ...r, item: { ...r.item, ...p } } : r)) ?? rs);
    if ((await act(updateActionItem(id, p), fail)) === undefined) void load();
  };
  const tick = async (id: string, done: boolean) => {
    setRows((rs) => rs?.map((r) => (r.item.id === id ? { ...r, item: { ...r.item, doneAt: done ? new Date() : null } } : r)) ?? rs);
    if ((await act(setActionDone(id, done), fail)) === undefined) void load();
  };
  const add = async () => {
    const row = await act(addActionItem(view.id, { text: "New action item" }), fail);
    if (row) await load();
  };

  if (!rows) return <p className="text-sm text-ink-3">Loading action items…</p>;
  const live = rows.filter((r) => r.item.status !== "dismissed");
  const dismissed = rows.filter((r) => r.item.status === "dismissed");
  const sent = live.filter((r) => r.item.status === "sent").length;
  const sendable = live.filter((r) => r.item.status === "proposed");
  const heldOn = view.meeting.heldAt.slice(0, 10);

  const renderRow = ({ item, taskTitle, taskDeleted }: Row) => {
    const isSent = item.status === "sent";
    const off = !canEdit || isSent || item.status === "dismissed";
    const owners = view.attendees.filter((a) => a.userId);
    return (
      <li key={item.id} className={cx("flex flex-wrap items-start gap-x-2 gap-y-1 border-b border-line-faint py-2", item.status === "dismissed" && "opacity-60")}>
        <input
          type="checkbox"
          aria-label={`Done: ${item.text}`}
          title="Done"
          disabled={!canEdit}
          checked={Boolean(item.doneAt)}
          onChange={(e) => void tick(item.id, e.target.checked)}
          className="mt-2 size-4 rounded-full accent-(--color-accent)"
        />
        <input
          type="checkbox"
          aria-label={`Select ${item.text}`}
          title="Select to send"
          disabled={off}
          checked={picked.has(item.id)}
          onChange={(e) => setPicked((s) => (e.target.checked ? new Set(s).add(item.id) : new Set([...s].filter((x) => x !== item.id))))}
          className="mt-2 accent-(--color-accent)"
        />
        <div className="flex min-w-0 flex-1 basis-64 flex-col">
          <input
            defaultValue={item.text}
            key={item.text}
            disabled={off}
            maxLength={300}
            aria-label="Action item"
            onBlur={(e) => e.target.value.trim() && e.target.value.trim() !== item.text && void patch(item.id, { text: e.target.value.trim() })}
            onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
            className={cx(cell, "w-full text-base", item.doneAt && "text-ink-3 line-through")}
          />
          <span className="flex flex-wrap items-center gap-x-2 px-1.5 text-xs text-ink-3">
            {item.source === "ai" ? "From the notes" : "Added by hand"}
            {item.priority ? <span className="capitalize">· {item.priority}</span> : null}
            {item.status === "suggested" ? <span className="text-warning-ink">· Suggested to a team owner, waiting</span> : null}
            <Chips ids={item.sourceSegmentIds} startOf={startOf} onJump={onJump} />
            {item.sendError && !isSent ? <span className="text-danger-ink">{item.sendError}</span> : null}
          </span>
        </div>
        <select
          aria-label="Owner"
          disabled={off}
          value={item.ownerUserId ?? ""}
          onChange={(e) => void patch(item.id, e.target.value ? { ownerUserId: e.target.value, ownerName: people.find((p) => p.id === e.target.value)?.name ?? null } : { ownerUserId: null, ownerName: null })}
          className={cx(cell, "w-40", !item.ownerUserId && item.ownerName && "text-warning-ink")}
        >
          <option value="">{item.ownerName && !item.ownerUserId ? `${item.ownerName} (pick who)` : "No owner"}</option>
          {owners.map((a) => <option key={a.userId!} value={a.userId!}>{a.name}</option>)}
          {people.filter((p) => !owners.some((a) => a.userId === p.id)).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <span className="flex flex-col">
          <input
            type="date"
            aria-label="Due date"
            disabled={off}
            value={item.dueDate ?? ""}
            onChange={(e) => void patch(item.id, { dueDate: e.target.value || null })}
            className={cx(cell, "w-36 num")}
          />
          {item.dueText ? <span className="px-1.5 text-xs text-ink-3">“{item.dueText}”</span> : null}
          {item.dueDate && item.dueDate < heldOn ? <span className="flex items-center gap-1 px-1.5 text-xs text-warning-ink"><IconWarning size={12} />Before the meeting</span> : null}
        </span>
        <span className="flex h-8 w-32 items-center justify-end gap-1 text-sm">
          {isSent ? (
            item.taskRowId && !taskDeleted ? (
              <Link href={`/p/${item.taskRowId}`} className="flex items-center gap-1 rounded-xs text-accent-text hover:underline" title={taskTitle ?? undefined}>
                Open task <IconArrowUpRight size={12} />
              </Link>
            ) : (
              <span className="text-ink-3">Task removed</span>
            )
          ) : canEdit ? (
            <Button size="sm" variant="ghost" onClick={() => void patch(item.id, { status: item.status === "dismissed" ? "proposed" : "dismissed" })}>
              {item.status === "dismissed" ? "Restore" : "Dismiss"}
            </Button>
          ) : (
            <span className="text-ink-3">Proposed</span>
          )}
          {isSent ? <span className="ml-1 rounded-full bg-success-soft px-1.5 text-xs text-success-ink">Sent</span> : null}
        </span>
      </li>
    );
  };

  return (
    <section aria-label="Action items" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-lg font-semibold text-ink">Action items</h2>
        <span className="mr-auto text-sm text-ink-3 num">{live.length ? `${sent} of ${live.length} sent` : ""}</span>
        {canEdit ? (
          <>
            <Button size="sm" variant="ghost" icon={<IconPlus size={14} />} onClick={() => void add()}>Add action item</Button>
            <Button size="sm" variant="ghost" disabled={!sendable.length} onClick={() => (picked.size || setPicked(new Set(sendable.map((r) => r.item.id))), setSendOpen(true))}>
              Send to one table
            </Button>
            <Button size="sm" variant="primary" disabled={!live.some((r) => r.item.status !== "sent")} onClick={() => setReviewOpen(true)}>
              Review and create tasks
            </Button>
          </>
        ) : null}
      </div>
      {!live.length ? <p className="text-sm text-ink-3">No action items{view.meeting.summaryStatus === "ready" ? " were found in this meeting." : " yet. They come with the summary."}</p> : null}
      <ul className="flex flex-col">{live.map(renderRow)}</ul>
      {dismissed.length ? (
        <div>
          <button type="button" className="rounded-xs text-sm text-ink-3 hover:text-ink" aria-expanded={showDismissed} onClick={() => setShowDismissed(!showDismissed)}>
            Dismissed ({dismissed.length})
          </button>
          {showDismissed ? <ul className="flex flex-col">{dismissed.map(renderRow)}</ul> : null}
        </div>
      ) : null}
      {reviewOpen ? <ReviewTasks view={view} onClose={() => setReviewOpen(false)} onDone={(m) => (notify(m), void load())} fail={fail} /> : null}
      {sendOpen ? (
        <SendDialog
          isAdmin={isAdmin}
          view={view}
          rows={sendable}
          picked={picked}
          setPicked={setPicked}
          onClose={() => setSendOpen(false)}
          onSent={(n, name) => (notify(`${n} task${n === 1 ? "" : "s"} created in ${name}`), void load())}
          fail={fail}
        />
      ) : null}
    </section>
  );
}

const FIELD_LABEL: Record<string, string> = { title: "Title", owner: "Owner", due: "Due date", detail: "Details", meeting_link: "Meeting link" };

function SendDialog({ view, isAdmin, rows, picked, setPicked, onClose, onSent, fail }: { view: View; isAdmin: boolean; rows: Row[]; picked: Set<string>; setPicked: (s: Set<string>) => void; onClose: () => void; onSent: (n: number, name: string) => void; fail: (m: string) => void }) {
  const [targets, setTargets] = useState<Target[] | null>(null);
  const [targetId, setTargetId] = useState("");
  const [sending, setSending] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [adding, setAdding] = useState(false);
  const loadTargets = (pick?: string) =>
    void act(listTaskTargets(view.id), fail).then((r) => {
      if (!r) return;
      setTargets(r.targets);
      setTargetId(pick ?? (r.defaultId && r.targets.some((t) => t.id === r.defaultId) ? r.defaultId : (r.targets.find((t) => t.canAdd)?.id ?? "")));
    });
  useEffect(() => loadTargets(), []); // eslint-disable-line react-hooks/exhaustive-deps
  const t = targets?.find((x) => x.id === targetId);
  const chosen = rows.filter((r) => picked.has(r.item.id));
  const send = async () => {
    setSending(true);
    const r = await act(sendActionItems(view.id, chosen.map((c) => c.item.id), targetId), fail);
    setSending(false);
    if (!r) return;
    const okN = r.results.filter((x) => x.ok).length;
    const bad = Object.fromEntries(r.results.filter((x) => !x.ok).map((x) => [x.itemId, x.error ?? "Failed"]));
    setErrors(bad);
    if (okN) onSent(okN, r.targetName);
    setPicked(new Set(Object.keys(bad)));
    if (!Object.keys(bad).length) onClose();
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && !sending && onClose()}
      title={<span title="Each ticked item becomes a row in the table, linked back to this meeting.">Send to tasks</span>}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={sending}>Cancel</Button>
          <Button variant="primary" disabled={!t?.canAdd || !chosen.length || sending} onClick={() => void send()}>
            {sending ? "Sending…" : `Send ${chosen.length} task${chosen.length === 1 ? "" : "s"}`}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {!targets ? <p className="text-sm text-ink-3">Loading destinations…</p> : null}
        {targets ? (
          <div className="flex items-end gap-2">
            <label className="flex min-w-0 flex-1 flex-col gap-1.5 text-sm text-ink-3">
              Destination
              <select value={targetId} onChange={(e) => setTargetId(e.target.value)} className="h-8 rounded-sm border border-line-input bg-field px-2 text-sm text-ink">
              {targets.map((x) => (
                <option key={x.id} value={x.id} disabled={!x.canAdd}>
                  {x.name} ({x.tableTitle}){x.canAdd ? "" : " · you can't add rows"}
                </option>
              ))}
              </select>
            </label>
            <Button icon={<IconPlus size={14} />} onClick={() => setAdding(true)}>Add destination</Button>
          </div>
        ) : null}
        {t ? (
          <ul className="flex flex-col gap-0.5 rounded-sm bg-surface-sunken px-3 py-2 text-xs text-ink-2">
            {Object.keys(FIELD_LABEL).map((k) => {
              const id = t.fieldMap[k as keyof typeof t.fieldMap] as string | undefined;
              const prop = t.props.find((p) => p.id === id);
              return (
                <li key={k}>
                  {FIELD_LABEL[k]} → {prop ? prop.name : <span className="text-warning-ink">no field, so {FIELD_LABEL[k].toLowerCase()}s won't be sent</span>}
                </li>
              );
            })}
            {t.problems.map((p) => <li key={p} className="text-warning-ink">{p}</li>)}
          </ul>
        ) : null}
        <ul className="flex max-h-64 flex-col gap-1 overflow-y-auto">
          {rows.map(({ item }) => (
            <li key={item.id} className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-1 accent-(--color-accent)" checked={picked.has(item.id)} aria-label={`Send ${item.text}`} onChange={(e) => setPicked(e.target.checked ? new Set(picked).add(item.id) : new Set([...picked].filter((x) => x !== item.id)))} />
              <span className="min-w-0 flex-1">
                {item.text}
                {!item.ownerUserId ? <span className="ml-1.5 text-xs text-warning-ink">No owner</span> : null}
                {errors[item.id] ? <span className="block text-xs text-danger-ink">{errors[item.id]}</span> : null}
              </span>
            </li>
          ))}
        </ul>
      </div>
      {adding ? <TargetDialog draft={{ name: "", tableId: "", fieldMap: { title: "" }, isDefault: isAdmin && !targets?.length }} canSetDefault={isAdmin} onClose={() => setAdding(false)} onSaved={(id) => (setAdding(false), loadTargets(id))} /> : null}
    </Dialog>
  );
}
