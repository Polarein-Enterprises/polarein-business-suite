"use client";
/*
 * 7.3 phase D review step: each action item gets an assignee, a team (suggested from the meeting, the assignee and the
 * item's words) and a due date and priority; the person edits them, sees every team's task table (or offers to create
 * one) and confirms. Items go to each team's table; where the person can't edit, they become suggestions. An item about
 * a task that is already in the chosen team's table updates that task unless the person asks for a new one.
 */
import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { confirmActionItems, reviewActionItems, setTaskTable, teamspaceTables } from "@/server/meeting-actions";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { checkClass, selectAutoClass, selectClass } from "@/components/ui/Input";
import { cx } from "@/components/ui/cx";
import { useUserLocale } from "@/i18n/user-locale";
import { act, fmtDate, type View } from "./shared";

type Data = Extract<Awaited<ReturnType<typeof reviewActionItems>>, { ok: true }>["data"];
type Choice = { on: boolean; teamspaceId: string; ownerUserId: string; dueDate: string; priority: string; text: string; /** A task is already there: make another anyway. */ fresh: boolean; /** Move that task's due date to this one. */ moveDue: boolean };

/** One field of a row: as wide as its grid cell, 32 px (44 on phones). */
const sel = cx(selectClass, "min-w-0 text-sm");
/** A select that is only as wide as its words (the "Already a task" choice, a team's other table). */
const selAuto = cx(selectAutoClass, "max-w-full text-sm");

export function ReviewTasks({ view, onClose, onDone, fail }: { view: View; onClose: () => void; onDone: (msg: string) => void; fail: (m: string) => void }) {
  const t = useTranslations("meetings.review");
  const loc = useUserLocale();
  const [data, setData] = useState<Data | null>(null);
  const [rows, setRows] = useState<Record<string, Choice>>({});
  const [create, setCreate] = useState<Set<string>>(new Set());
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [tables, setTables] = useState<Record<string, { id: string; title: string }[]>>({});

  const load = async () => {
    const r = await act(reviewActionItems(view.id), fail);
    if (!r) return;
    setData(r);
    setRows((prev) =>
      Object.fromEntries(
        r.items
          .filter((i) => i.status !== "sent")
          .map((i) => [i.id, prev[i.id] ?? { on: i.status === "proposed", teamspaceId: i.teamspaceId ?? "", ownerUserId: i.ownerUserId ?? "", dueDate: i.dueDate ?? "", priority: i.priority ?? "", text: i.text, fresh: false, moveDue: false }]),
      ),
    );
  };
  useEffect(() => void load(), []); // eslint-disable-line react-hooks/exhaustive-deps

  if (!data) return <Dialog open onOpenChange={(o) => !o && onClose()} title={t("title")}><p className="text-sm text-ink-3">{t("loading")}</p></Dialog>;

  const open = data.items.filter((i) => i.status !== "sent");
  const chosen = open.filter((i) => rows[i.id]?.on);
  const ready = chosen.filter((i) => rows[i.id].teamspaceId);
  const teamOf = (id: string) => data.teams.find((t) => t.id === id);
  const used = [...new Set(ready.map((i) => rows[i.id].teamspaceId))].map((id) => teamOf(id)!).filter(Boolean);
  const blocked = used.some((t) => !t.table && !create.has(t.id));
  /** The task this item would update: the match in the chosen team's table, unless "Make a new one" is picked. */
  const linkOf = (i: Data["items"][number]) => (rows[i.id]?.fresh ? null : (i.existing[rows[i.id]?.teamspaceId ?? ""] ?? null));
  /** New tasks for this team: an item that updates an existing task adds none. */
  const adding = (teamId: string) => ready.filter((i) => rows[i.id].teamspaceId === teamId && !linkOf(i)).length;
  const day = (d: string) => fmtDate(`${d}T12:00:00Z`, "UTC", undefined, loc);
  const patch = (id: string, p: Partial<Choice>) => setRows((r) => ({ ...r, [id]: { ...r[id], ...p } }));

  const confirm = async () => {
    setBusy(true);
    const r = await act(
      confirmActionItems(view.id, {
        items: ready.map((i) => {
          const c = rows[i.id];
          const link = linkOf(i);
          return { id: i.id, teamspaceId: c.teamspaceId, ownerUserId: c.ownerUserId || null, dueDate: c.dueDate || null, priority: c.priority || null, text: c.text.trim() || i.text, ...(link ? { linkRowId: link.rowId, updateDue: c.moveDue } : {}) };
        }),
        createTables: [...create],
      }),
      fail,
    );
    setBusy(false);
    if (!r) return;
    const bad = Object.fromEntries(r.results.filter((x) => !x.ok).map((x) => [x.itemId, x.error ?? t("failed")]));
    setErrors(bad);
    const made = r.results.filter((x) => x.ok && !x.suggestedTo && !x.linked).length;
    const linked = r.results.filter((x) => x.ok && x.linked).length;
    const sug = r.results.filter((x) => x.ok && x.suggestedTo).length;
    const teamsN = new Set(r.results.filter((x) => x.ok).map((x) => x.teamspaceId)).size;
    const msg = [made ? t("made", { made, teams: teamsN }) : "", linked ? t("updatedN", { count: linked }) : "", sug ? t("suggestedN", { count: sug }) : ""].filter(Boolean).join(", ");
    if (msg) onDone(msg);
    if (Object.keys(bad).length) void load();
    else onClose();
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && !busy && onClose()}
      title={<span title={t("tip")}>{t("heading")}</span>}
      className="sm:max-w-3xl"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>{t("cancel")}</Button>
          <Button variant="primary" disabled={busy || !ready.length || blocked} onClick={() => void confirm()}>
            {busy ? t("creating") : ready.length && ready.every((i) => linkOf(i)) ? t("update", { count: ready.length }) : t("create", { count: ready.length })}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {!open.length ? <p className="py-4 text-center text-sm text-ink-3">{t("allDone")}</p> : null}
        <ul className="-mr-2 flex max-h-[50dvh] flex-col overflow-y-auto pr-2">
          {open.map((i) => {
            const c = rows[i.id];
            if (!c) return null;
            const team = teamOf(c.teamspaceId);
            const match = i.existing[c.teamspaceId];
            const meta = match ? [match.assignees.join(", "), match.due ? day(match.due) : "", match.status ?? ""].filter(Boolean).join(" · ") : "";
            const hint = c.ownerUserId && team && !team.memberIds.includes(c.ownerUserId) && team ? t("notInTeam") : null;
            return (
              <li key={i.id} className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2 gap-y-2 border-b border-line-faint py-3 last:border-b-0">
                <input type="checkbox" checked={c.on} onChange={(e) => patch(i.id, { on: e.target.checked })} aria-label={t("createFor", { text: i.text })} className={checkClass} />
                <input value={c.text} maxLength={300} aria-label={t("task")} onChange={(e) => patch(i.id, { text: e.target.value })} className="-ml-1.5 h-8 min-w-0 rounded-sm border border-transparent bg-transparent px-1.5 text-base font-medium text-ink hover:border-line-input focus:border-accent focus:bg-field focus:outline-none" />
                {/* Four fields of one width: a row of four, two by two on a phone. */}
                <div className={cx("col-start-2 grid grid-cols-2 gap-2 sm:grid-cols-4", !c.on && "opacity-60")}>
                  <select aria-label={t("team")} title={t("team")} value={c.teamspaceId} onChange={(e) => patch(i.id, { teamspaceId: e.target.value })} className={cx(sel, !c.teamspaceId && "text-ink-3")}>
                    <option value="">{t("pickTeam")}</option>
                    {data.teams.map((t) => <option key={t.id} value={t.id}>{t.iconEmoji ? `${t.iconEmoji} ` : ""}{t.name}</option>)}
                  </select>
                  <select aria-label={t("assignee")} title={t("assignee")} value={c.ownerUserId} onChange={(e) => patch(i.id, { ownerUserId: e.target.value })} className={cx(sel, !c.ownerUserId && "text-ink-3")}>
                    <option value="">{i.ownerName && !i.ownerUserId ? t("pickWho", { name: i.ownerName }) : t("noAssignee")}</option>
                    {data.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                  {/* An empty date reads "No date", not the browser's mm/dd/yyyy. */}
                  <span className="group/due relative flex min-w-0">
                    <input type="date" aria-label={t("due")} title={t("due")} value={c.dueDate} onChange={(e) => patch(i.id, { dueDate: e.target.value })} className={cx(sel, "num", !c.dueDate && "[&:not(:focus)]:text-transparent")} />
                    {c.dueDate ? null : <span aria-hidden className="pointer-events-none absolute inset-y-0 left-2 flex items-center text-sm text-ink-3 group-focus-within/due:hidden pointer-coarse:text-base">{t("noDue")}</span>}
                  </span>
                  <select aria-label={t("priorityLabel")} title={t("priorityLabel")} value={c.priority} onChange={(e) => patch(i.id, { priority: e.target.value })} className={cx(sel, !c.priority && "text-ink-3")}>
                    <option value="">{t("noPriority")}</option>
                    {["low", "medium", "high", "urgent"].map((p) => <option key={p} value={p}>{t(`priority.${p}`)}</option>)}
                  </select>
                </div>
                {match ? (
                  <div className="col-start-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-sm bg-surface-sunken py-1.5 pr-1.5 pl-2.5 text-sm text-ink-2">
                    <span className="min-w-0 flex-1 basis-48 break-words" title={meta || undefined}>{t("already", { title: match.title })}</span>
                    {!c.fresh && c.dueDate && match.due && match.due !== c.dueDate ? (
                      <label className="flex items-center gap-2 whitespace-nowrap">
                        <input type="checkbox" checked={c.moveDue} onChange={(e) => patch(i.id, { moveDue: e.target.checked })} className={checkClass} />
                        {t("moveDue", { date: day(c.dueDate) })}
                      </label>
                    ) : null}
                    <select aria-label={t("alreadyFor", { text: i.text })} value={c.fresh ? "new" : "link"} onChange={(e) => patch(i.id, { fresh: e.target.value === "new" })} className={cx(selAuto, "bg-surface-raised")}>
                      <option value="link">{t("updateIt")}</option>
                      <option value="new">{t("makeNew")}</option>
                    </select>
                  </div>
                ) : null}
                {i.status === "suggested" || hint || (i.suggestionReason && c.teamspaceId === i.suggestedTeamspaceId) || errors[i.id] ? (
                  <p className="col-start-2 text-xs text-ink-3">
                    {i.status === "suggested" ? t("waiting") : ""}
                    {hint ? <span className="text-warning-ink">{hint}. </span> : null}
                    {i.suggestionReason && c.teamspaceId === i.suggestedTeamspaceId ? i.suggestionReason : ""}
                    {errors[i.id] ? <span className="block text-danger-ink">{errors[i.id]}</span> : null}
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>
        {used.length ? (
          <div className="flex flex-col gap-2 border-t border-line pt-3 text-sm">
            {used.map((team) => (
              <div key={team.id} className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
                <span className="font-medium text-ink">{team.name}</span>
                {adding(team.id) ? <span className="inline-flex h-5 items-center rounded-full bg-hover px-2 text-xs font-medium text-ink-2 num">{t("toAdd", { count: adding(team.id) })}</span> : null}
                <span className="flex min-w-0 flex-1 basis-56 flex-wrap items-center gap-x-2 gap-y-1">
                  {team.table ? (
                    <span className="text-ink-3">
                      {t(team.table.source === "mapped" ? "intoMapped" : "intoFound", { title: team.table.title })}{team.canAdd ? "" : t("cannotEdit")}
                    </span>
                  ) : create.has(team.id) ? (
                    <span className="text-ink-3">{t("willCreate")}</span>
                  ) : (
                    <>
                      <span className="text-warning-ink">{t("noTable")}</span>
                      {team.canCreateTable ? <Button size="sm" variant="secondary" onClick={() => setCreate(new Set(create).add(team.id))}>{t("createTable")}</Button> : <span className="text-ink-3">{t("askMember")}</span>}
                    </>
                  )}
                </span>
                {team.canMap ? (
                  <select
                    aria-label={t("tableFor", { name: team.name })}
                    className={cx(selAuto, "text-ink-2 max-sm:w-full")}
                    value=""
                    onFocus={() => tables[team.id] || void act(teamspaceTables(team.id), fail).then((l) => l && setTables((x) => ({ ...x, [team.id]: l })))}
                    onChange={async (e) => e.target.value && (await act(setTaskTable(team.id, e.target.value), fail)) !== undefined && (await load())}
                  >
                    <option value="">{t("useAnother")}</option>
                    {(tables[team.id] ?? []).map((x) => <option key={x.id} value={x.id}>{x.title || t("untitled")}</option>)}
                  </select>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}

