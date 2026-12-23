"use client";
/*
 * 7.3 action items (MT-11): rows with a tick, text, owner, due date (the words as said stay as a hint), clock chip and
 * status; add, edit on blur, Dismiss/Restore. "Send to tasks": pick a destination (listTaskTargets, preselected from
 * the template or the firm default), see what each field maps to and what won't be sent, then send the ticked rows.
 * Sent rows link to their task, or say "Task removed".
 */
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { addActionItem, listActionItems, listTaskTargets, sendActionItems, setActionDone, updateActionItem } from "@/server/meeting-actions";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { cx } from "@/components/ui/cx";
import { checkClass, selectClass } from "@/components/ui/Input";
import { IconArrowUpRight, IconCheck, IconPlus, IconWarning } from "@/components/ui/icons";
import { Chips } from "./Summary";
import { ReviewTasks } from "./ReviewTasks";
import { TargetDialog } from "@/components/settings/meetings/TaskTargets";
import { act, type Person, type View } from "./shared";

type Row = Extract<Awaited<ReturnType<typeof listActionItems>>, { ok: true }>["data"][number];
type Target = Extract<Awaited<ReturnType<typeof listTaskTargets>>, { ok: true }>["data"]["targets"][number];

const cell = "h-8 rounded-sm border border-transparent bg-transparent px-1.5 text-sm text-ink hover:border-line-input focus:border-accent focus:bg-field focus:outline-none disabled:hover:border-transparent";

export function ActionItems({ view, isAdmin, people, startOf, onJump, notify, fail }: { view: View; isAdmin: boolean; people: Person[]; startOf: (id: string) => number | undefined; onJump: (id: string) => void; notify: (m: string) => void; fail: (m: string) => void }) {
  const t = useTranslations("meetings.actions");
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

  if (!rows) return <p className="text-sm text-ink-3">{t("loading")}</p>;
  const live = rows.filter((r) => r.item.status !== "dismissed");
  const dismissed = rows.filter((r) => r.item.status === "dismissed");
  const sent = live.filter((r) => r.item.status === "sent").length;
  const sendable = live.filter((r) => r.item.status === "proposed");
  const heldOn = view.meeting.heldAt.slice(0, 10);

  const renderRow = ({ item, taskTitle, taskDeleted, taskClosed }: Row) => {
    const isSent = item.status === "sent";
    const off = !canEdit || isSent || item.status === "dismissed";
    const owners = view.attendees.filter((a) => a.userId);
    return (
      <li key={item.id} className={cx("grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-2 border-b border-line-faint py-2.5", item.status === "dismissed" && "opacity-60")}>
        {/* Two ticks that mean different things: the round one on the left is "done", the square one on the right picks the row for sending. */}
        <label title={t("done")} className={cx("flex h-8 w-6 items-center", canEdit ? "cursor-pointer" : "opacity-50")}>
          <input type="checkbox" aria-label={t("doneNamed", { text: item.text })} disabled={!canEdit} checked={Boolean(item.doneAt)} onChange={(e) => void tick(item.id, e.target.checked)} className="peer sr-only" />
          <span className="grid size-[18px] place-items-center rounded-full border border-line-strong text-transparent transition-colors peer-checked:border-accent peer-checked:bg-accent peer-checked:text-accent-ink peer-focus-visible:outline-3 peer-focus-visible:outline-(--accent-ring) peer-enabled:hover:border-accent">
            <IconCheck size={12} />
          </span>
        </label>
        <textarea
          defaultValue={item.text}
          key={item.text}
          disabled={off}
          rows={1}
          maxLength={300}
          aria-label={t("item")}
          onBlur={(e) => e.target.value.trim() && e.target.value.trim() !== item.text && void patch(item.id, { text: e.target.value.trim() })}
          onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), e.currentTarget.blur())}
          className={cx(cell, "field-sizing-content h-auto min-h-8 w-full resize-none py-1.5 text-base leading-5 font-medium", item.doneAt && "text-ink-3 line-through")}
        />
        <label title={t("selectToSend")} className={cx("flex h-8 w-6 items-center justify-end", off ? "opacity-40" : "cursor-pointer")}>
          <input
            type="checkbox"
            aria-label={t("selectNamed", { text: item.text })}
            disabled={off}
            checked={picked.has(item.id)}
            onChange={(e) => setPicked((s) => (e.target.checked ? new Set(s).add(item.id) : new Set([...s].filter((x) => x !== item.id))))}
            className={checkClass}
          />
        </label>
        {/* Under the text: where it came from, then owner and date, then the one action. On a phone the owner and date take their own line. */}
        <div className="col-span-2 col-start-2 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="flex min-w-0 flex-1 basis-40 flex-wrap items-center gap-x-2 gap-y-1 pl-1.5 text-xs text-ink-3">
            <span className="whitespace-nowrap">
              {item.source === "ai" ? t("fromNotes") : t("byHand")}
              {item.priority ? <span className="capitalize"> · {["low", "medium", "high", "urgent"].includes(item.priority) ? t(`priority.${item.priority}`) : item.priority}</span> : null}
            </span>
            {item.status === "suggested" ? <span className="text-warning-ink">{t("suggested")}</span> : null}
            <Chips ids={item.sourceSegmentIds} startOf={startOf} onJump={onJump} />
            {item.dueText ? <span>{t("quoted", { text: item.dueText })}</span> : null}
            {item.dueDate && item.dueDate < heldOn ? <span className="flex items-center gap-1 text-warning-ink"><IconWarning size={12} />{t("beforeMeeting")}</span> : null}
            {item.sendError && !isSent ? <span className="text-danger-ink">{item.sendError}</span> : null}
          </span>
          <span className="order-3 flex min-w-0 basis-full items-center gap-1 sm:order-2 sm:basis-auto">
            <select
              aria-label={t("owner")}
              title={t("owner")}
              disabled={off}
              value={item.ownerUserId ?? ""}
              onChange={(e) => void patch(item.id, e.target.value ? { ownerUserId: e.target.value, ownerName: people.find((p) => p.id === e.target.value)?.name ?? null } : { ownerUserId: null, ownerName: null })}
              className={cx(cell, "min-w-0 flex-1 sm:w-36 sm:flex-none", !item.ownerUserId && "text-ink-3", !item.ownerUserId && item.ownerName && "text-warning-ink")}
            >
              <option value="">{item.ownerName && !item.ownerUserId ? t("pickWho", { name: item.ownerName }) : t("noOwner")}</option>
              {owners.map((a) => <option key={a.userId!} value={a.userId!}>{a.name}</option>)}
              {people.filter((p) => !owners.some((a) => a.userId === p.id)).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            {/* An empty date reads "No date", not the browser's mm/dd/yyyy; the field itself shows once it has the focus. */}
            <span className="group/due relative flex min-w-0 flex-1 sm:flex-none">
              <input
                type="date"
                aria-label={t("due")}
                title={t("due")}
                disabled={off}
                value={item.dueDate ?? ""}
                onChange={(e) => void patch(item.id, { dueDate: e.target.value || null })}
                className={cx(cell, "w-full min-w-0 num sm:w-36", !item.dueDate && "[&:not(:focus)]:text-transparent")}
              />
              {item.dueDate ? null : <span aria-hidden className="pointer-events-none absolute inset-y-0 left-1.5 flex items-center text-sm text-ink-3 group-focus-within/due:hidden pointer-coarse:text-base">{t("noDue")}</span>}
            </span>
          </span>
          <span className="order-2 flex h-8 shrink-0 items-center justify-end gap-2 text-sm whitespace-nowrap sm:order-3 sm:min-w-24">
            {isSent ? (
              taskClosed && !taskDeleted ? (
                <span className="text-ink-3">{t("taskCreated")}</span>
              ) : item.taskRowId && !taskDeleted ? (
                <Link href={`/p/${item.taskRowId}`} className="flex items-center gap-1 rounded-xs text-accent-text hover:underline" title={taskTitle ?? undefined}>
                  {t("openTask")} <IconArrowUpRight size={12} />
                </Link>
              ) : (
                <span className="text-ink-3">{t("removed")}</span>
              )
            ) : canEdit ? (
              <Button size="sm" variant="ghost" className="-mr-2 text-ink-3" onClick={() => void patch(item.id, { status: item.status === "dismissed" ? "proposed" : "dismissed" })}>
                {item.status === "dismissed" ? t("restore") : t("dismiss")}
              </Button>
            ) : (
              <span className="text-ink-3">{t("proposed")}</span>
            )}
            {isSent ? <span className="inline-flex h-5 items-center rounded-full bg-success-soft px-2 text-xs font-medium text-success-ink">{t("sent")}</span> : null}
          </span>
        </div>
      </li>
    );
  };

  return (
    <section aria-label={t("title")} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-x-1 gap-y-2">
        <h2 className="mr-2 text-lg font-semibold text-ink">{t("title")}</h2>
        <span className="mr-auto text-sm text-ink-3 num">{live.length ? t("sentOf", { sent, total: live.length }) : ""}</span>
        {canEdit ? (
          <>
            <Button size="sm" variant="ghost" icon={<IconPlus size={14} />} onClick={() => void add()}>{t("add")}</Button>
            <Button size="sm" variant="ghost" disabled={!sendable.length} onClick={() => (picked.size || setPicked(new Set(sendable.map((r) => r.item.id))), setSendOpen(true))}>
              {t("oneTable")}
            </Button>
            {/* Nothing left to send: the button stays, quiet. */}
            <Button size="sm" variant={live.some((r) => r.item.status !== "sent") ? "primary" : "secondary"} className="ml-1" disabled={!live.some((r) => r.item.status !== "sent")} onClick={() => setReviewOpen(true)}>
              {t("review")}
            </Button>
          </>
        ) : null}
      </div>
      {!live.length ? <p className="py-6 text-center text-sm text-ink-3">{t("none", { found: view.meeting.summaryStatus === "ready" ? "yes" : "no" })}</p> : null}
      <ul className="flex flex-col border-t border-line-faint">{live.map(renderRow)}</ul>
      {dismissed.length ? (
        <div>
          <button type="button" className="rounded-xs text-sm text-ink-3 hover:text-ink" aria-expanded={showDismissed} onClick={() => setShowDismissed(!showDismissed)}>
            {t("dismissed", { count: dismissed.length })}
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
          onSent={(n, name) => (notify(t("created", { count: n, name })), void load())}
          fail={fail}
        />
      ) : null}
    </section>
  );
}

const FIELDS = ["title", "owner", "due", "detail", "meeting_link"];

function SendDialog({ view, isAdmin, rows, picked, setPicked, onClose, onSent, fail }: { view: View; isAdmin: boolean; rows: Row[]; picked: Set<string>; setPicked: (s: Set<string>) => void; onClose: () => void; onSent: (n: number, name: string) => void; fail: (m: string) => void }) {
  const t = useTranslations("meetings.send");
  const [targets, setTargets] = useState<Target[] | null>(null);
  const [targetId, setTargetId] = useState("");
  const [sending, setSending] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [adding, setAdding] = useState(false);
  const loadTargets = (pick?: string) =>
    void act(listTaskTargets(view.id), fail).then((r) => {
      if (!r) return;
      setTargets(r.targets);
      setTargetId(pick ?? (r.defaultId && r.targets.some((x) => x.id === r.defaultId) ? r.defaultId : (r.targets.find((x) => x.canAdd)?.id ?? "")));
    });
  useEffect(() => loadTargets(), []); // eslint-disable-line react-hooks/exhaustive-deps
  const target = targets?.find((x) => x.id === targetId);
  const chosen = rows.filter((r) => picked.has(r.item.id));
  const send = async () => {
    setSending(true);
    const r = await act(sendActionItems(view.id, chosen.map((c) => c.item.id), targetId), fail);
    setSending(false);
    if (!r) return;
    const okN = r.results.filter((x) => x.ok).length;
    const bad = Object.fromEntries(r.results.filter((x) => !x.ok).map((x) => [x.itemId, x.error ?? t("failed")]));
    setErrors(bad);
    if (okN) onSent(okN, r.targetName);
    setPicked(new Set(Object.keys(bad)));
    if (!Object.keys(bad).length) onClose();
  };
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && !sending && onClose()}
      title={<span title={t("tip")}>{t("title")}</span>}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={sending}>{t("cancel")}</Button>
          <Button variant="primary" disabled={!target?.canAdd || !chosen.length || sending} onClick={() => void send()}>
            {sending ? t("sending") : t("send", { count: chosen.length })}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {!targets ? <p className="text-sm text-ink-3">{t("loading")}</p> : null}
        {targets ? (
          <div className="flex items-end gap-2">
            <label className="flex min-w-0 flex-1 flex-col gap-1.5 text-sm text-ink-3">
              {t("destination")}
              <select value={targetId} onChange={(e) => setTargetId(e.target.value)} className={selectClass}>
              {targets.map((x) => (
                <option key={x.id} value={x.id} disabled={!x.canAdd}>
                  {t("option", { name: x.name, table: x.tableTitle })}{x.canAdd ? "" : t("cannotAdd")}
                </option>
              ))}
              </select>
            </label>
            <Button icon={<IconPlus size={14} />} onClick={() => setAdding(true)}>{t("add")}</Button>
          </div>
        ) : null}
        {target ? (
          <ul className="flex flex-col gap-0.5 rounded-sm bg-surface-sunken px-3 py-2 text-xs text-ink-2">
            {FIELDS.map((k) => {
              const id = target.fieldMap[k as keyof typeof target.fieldMap] as string | undefined;
              const prop = target.props.find((p) => p.id === id);
              return (
                <li key={k}>
                  {t(`field.${k}`)} → {prop ? prop.name : <span className="text-warning-ink">{t("noField", { name: t(`field.${k}`).toLowerCase() })}</span>}
                </li>
              );
            })}
            {target.problems.map((p) => <li key={p} className="text-warning-ink">{p}</li>)}
          </ul>
        ) : null}
        <ul className="flex max-h-64 flex-col gap-1 overflow-y-auto">
          {rows.map(({ item }) => (
            <li key={item.id} className="flex items-start gap-2 text-sm">
              <input type="checkbox" className={cx(checkClass, "mt-0.5")} checked={picked.has(item.id)} aria-label={t("sendNamed", { text: item.text })} onChange={(e) => setPicked(e.target.checked ? new Set(picked).add(item.id) : new Set([...picked].filter((x) => x !== item.id)))} />
              <span className="min-w-0 flex-1">
                {item.text}
                {!item.ownerUserId ? <span className="ml-1.5 text-xs text-warning-ink">{t("noOwner")}</span> : null}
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
