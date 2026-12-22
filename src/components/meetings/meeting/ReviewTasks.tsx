"use client";
/*
 * 7.3 phase D review step: each action item gets an assignee, a team (suggested from the meeting, the assignee and the
 * item's words) and a due date and priority; the person edits them, sees every team's task table (or offers to create
 * one) and confirms. Items go to each team's table; where the person can't edit, they become suggestions.
 */
import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { confirmActionItems, reviewActionItems, setTaskTable, teamspaceTables } from "@/server/meeting-actions";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { act, type View } from "./shared";

type Data = Extract<Awaited<ReturnType<typeof reviewActionItems>>, { ok: true }>["data"];
type Choice = { on: boolean; teamspaceId: string; ownerUserId: string; dueDate: string; priority: string; text: string };

const sel = "h-8 min-w-0 rounded-sm border border-line-input bg-field px-2 text-sm text-ink";

export function ReviewTasks({ view, onClose, onDone, fail }: { view: View; onClose: () => void; onDone: (msg: string) => void; fail: (m: string) => void }) {
  const t = useTranslations("meetings.review");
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
          .map((i) => [i.id, prev[i.id] ?? { on: i.status === "proposed", teamspaceId: i.teamspaceId ?? "", ownerUserId: i.ownerUserId ?? "", dueDate: i.dueDate ?? "", priority: i.priority ?? "", text: i.text }]),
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
  const patch = (id: string, p: Partial<Choice>) => setRows((r) => ({ ...r, [id]: { ...r[id], ...p } }));

  const confirm = async () => {
    setBusy(true);
    const r = await act(
      confirmActionItems(view.id, {
        items: ready.map((i) => ({ id: i.id, teamspaceId: rows[i.id].teamspaceId, ownerUserId: rows[i.id].ownerUserId || null, dueDate: rows[i.id].dueDate || null, priority: rows[i.id].priority || null, text: rows[i.id].text.trim() || i.text })),
        createTables: [...create],
      }),
      fail,
    );
    setBusy(false);
    if (!r) return;
    const bad = Object.fromEntries(r.results.filter((x) => !x.ok).map((x) => [x.itemId, x.error ?? t("failed")]));
    setErrors(bad);
    const made = r.results.filter((x) => x.ok && !x.suggestedTo).length;
    const sug = r.results.filter((x) => x.ok && x.suggestedTo).length;
    const teamsN = new Set(r.results.filter((x) => x.ok).map((x) => x.teamspaceId)).size;
    const msg = [made ? t("made", { made, teams: teamsN }) : "", sug ? t("suggestedN", { count: sug }) : ""].filter(Boolean).join(", ");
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
            {busy ? t("creating") : t("create", { count: ready.length })}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {!open.length ? <p className="text-sm text-ink-3">{t("allDone")}</p> : null}
        <ul className="flex max-h-[45dvh] flex-col overflow-y-auto">
          {open.map((i) => {
            const c = rows[i.id];
            if (!c) return null;
            const team = teamOf(c.teamspaceId);
            const hint = c.ownerUserId && team && !team.memberIds.includes(c.ownerUserId) && team ? t("notInTeam") : null;
            return (
              <li key={i.id} className="flex flex-col gap-1.5 border-b border-line-faint py-2.5">
                <div className="flex items-center gap-2">
                  <input type="checkbox" checked={c.on} onChange={(e) => patch(i.id, { on: e.target.checked })} aria-label={t("createFor", { text: i.text })} className="accent-(--color-accent)" />
                  <input value={c.text} maxLength={300} aria-label={t("task")} onChange={(e) => patch(i.id, { text: e.target.value })} className="h-8 min-w-0 flex-1 rounded-sm border border-transparent bg-transparent px-1.5 text-base text-ink hover:border-line-input focus:border-accent focus:outline-none" />
                </div>
                <div className="flex flex-wrap items-center gap-2 pl-6">
                  <select aria-label={t("team")} value={c.teamspaceId} onChange={(e) => patch(i.id, { teamspaceId: e.target.value })} className={sel}>
                    <option value="">{t("pickTeam")}</option>
                    {data.teams.map((t) => <option key={t.id} value={t.id}>{t.iconEmoji ? `${t.iconEmoji} ` : ""}{t.name}</option>)}
                  </select>
                  <select aria-label={t("assignee")} value={c.ownerUserId} onChange={(e) => patch(i.id, { ownerUserId: e.target.value })} className={sel}>
                    <option value="">{i.ownerName && !i.ownerUserId ? t("pickWho", { name: i.ownerName }) : t("noAssignee")}</option>
                    {data.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                  <input type="date" aria-label={t("due")} value={c.dueDate} onChange={(e) => patch(i.id, { dueDate: e.target.value })} className={`${sel} num`} />
                  <select aria-label={t("priorityLabel")} value={c.priority} onChange={(e) => patch(i.id, { priority: e.target.value })} className={sel}>
                    <option value="">{t("noPriority")}</option>
                    {["low", "medium", "high", "urgent"].map((p) => <option key={p} value={p}>{t(`priority.${p}`)}</option>)}
                  </select>
                </div>
                <p className="pl-6 text-xs text-ink-3">
                  {i.status === "suggested" ? t("waiting") : ""}
                  {hint ? <span className="text-warning-ink">{hint}. </span> : null}
                  {i.suggestionReason && c.teamspaceId === i.suggestedTeamspaceId ? i.suggestionReason : ""}
                  {errors[i.id] ? <span className="block text-danger-ink">{errors[i.id]}</span> : null}
                </p>
              </li>
            );
          })}
        </ul>
        {used.length ? (
          <div className="flex flex-col gap-1.5 border-t border-line pt-3 text-sm">
            {used.map((team) => (
              <div key={team.id} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="font-medium text-ink">{team.name}</span>
                <span className="text-ink-2 num">{t("toAdd", { count: ready.filter((i) => rows[i.id].teamspaceId === team.id).length })}</span>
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
                {team.canMap ? (
                  <select
                    aria-label={t("tableFor", { name: team.name })}
                    className={sel}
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

