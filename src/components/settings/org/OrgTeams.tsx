"use client";

/*
 * Settings ▸ Organisation ▸ People ▸ Teams: departments like Design or Finance. Owners and admins create, edit and
 * delete teams; everyone else reads.
 */
import { useTranslations } from "next-intl";
import { DropdownMenu as DM } from "radix-ui";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { itemClass, menuClass } from "@/components/database/AddMenu";
import { Button, IconButton } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { IconPicker } from "@/components/ui/IconPicker";
import { Field, Input, Textarea, fieldClass } from "@/components/ui/Input";
import { TeamspaceIcon } from "@/components/ui/TeamspaceIcon";
import { IconMore, IconPlus } from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";
import { TEAM_COLORS, type TeamColor } from "@/lib/org";
import { COLOR_VAR, TAG_BG } from "@/lib/props/registry";
import { deleteTeam, saveTeam } from "@/server/org-actions";
import type { OrgPerson, OrgTeam } from "@/server/org";
import { TeamChip } from "./TeamChip";
import { Avatar } from "@/components/ui/Avatar";
import { ItemMenu } from "@/components/ui/MenuAt";

type Draft = { id?: string; name: string; description: string; leadUserId: string; color: TeamColor; emoji: string | null; memberIds: string[]; kind: "members" | "clients" };
const blank: Draft = { kind: "members", name: "", description: "", leadUserId: "", color: "gray", emoji: null, memberIds: [] };
const asColor = (c: string): TeamColor => ((TEAM_COLORS as readonly string[]).includes(c) ? (c as TeamColor) : "gray");

export function OrgTeams({ teams, people, canManage, isAdmin, query = "" }: { teams: OrgTeam[]; people: OrgPerson[]; canManage: boolean; isAdmin: boolean; query?: string }) {
  const t = useTranslations("settings.org_teams");
  const router = useRouter();
  const [editing, setEditing] = useState<Draft | null>(null);
  const [deleting, setDeleting] = useState<OrgTeam | null>(null);
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const byId = new Map(people.map((p) => [p.id, p]));
  const needle = query.trim().toLowerCase();
  // People search: a team matches by its name, description, lead or members.
  const shown = needle
    ? teams.filter((tm) => [tm.name, tm.description ?? "", ...[tm.leadUserId, ...tm.memberIds].map((id) => (id ? (byId.get(id)?.name ?? "") : ""))].some((s) => s.toLowerCase().includes(needle)))
    : teams;

  const remove = (tm: OrgTeam) =>
    start(async () => {
      setError(undefined);
      const r = await deleteTeam(tm.id);
      if (!r.ok) return setError(r.error);
      setDeleting(null);
      router.refresh();
    });

  return (
    <div className="flex flex-col gap-3">
      {canManage && teams.length ? (
        <Button className="self-end" icon={<IconPlus size={14} />} onClick={() => setEditing(blank)}>
          {t("newTeam")}
        </Button>
      ) : null}

      {error ? (
        <p role="alert" className="text-sm text-danger-ink">
          {error}
        </p>
      ) : null}

      {shown.length ? (
        <ul className="flex flex-col border-t border-line">
          {shown.map((tm) => {
            const lead = tm.leadUserId ? byId.get(tm.leadUserId) : undefined;
            const members = tm.memberIds.map((id) => byId.get(id)).filter((p): p is OrgPerson => !!p);
            return (
              <li key={tm.id} className="flex flex-wrap items-start gap-x-4 gap-y-2 border-b border-line py-3 text-sm">
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="flex min-w-0 items-center gap-2">
                    <TeamChip team={tm} className="h-6 max-w-64 text-sm" />
                    {tm.kind === "clients" ? <span className="text-ink-3">{t("kindClients")}</span> : null}
                  </span>
                  {tm.description ? <p className="line-clamp-2 text-ink-2">{tm.description}</p> : null}
                  <p className="text-ink-3">{t("leadColon")} {lead ? <span className="text-ink-2">{lead.name}</span> : t("none")}</p>
                </div>
                <div className="flex items-center gap-2">
                  <span className="flex -space-x-1.5" aria-hidden>
                    {members.slice(0, 4).map((p) => (
                      <Avatar key={p.id} name={p.name} className="ring-2 ring-canvas" />
                    ))}
                  </span>
                  <span className="num text-ink-2">
                    {t("memberCount", { count: members.length })}
                  </span>
                </div>
                {canManage && (isAdmin || tm.kind !== "clients") ? (
                  <ItemMenu item="li" trigger={<IconButton label={t("actionsFor", { name: tm.name })} noTooltip size="sm" icon={<IconMore size={16} />} />} className={menuClass}>
                        <DM.Item
                          className={itemClass}
                          onSelect={() =>
                            setEditing({ id: tm.id, name: tm.name, description: tm.description ?? "", leadUserId: tm.leadUserId ?? "", color: asColor(tm.color), emoji: tm.emoji, memberIds: tm.memberIds, kind: tm.kind })
                          }
                        >
                          {t("edit")}
                        </DM.Item>
                        <DM.Item className={cx(itemClass, "text-danger-ink data-[highlighted]:text-danger-ink")} onSelect={() => setDeleting(tm)}>
                          {t("delete")}
                        </DM.Item>
                      </ItemMenu>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : teams.length ? (
        <p className="border-t border-line py-6 text-sm text-ink-3">{t("noTeamMatches", { query: query.trim() })}</p>
      ) : (
        <div className="flex flex-col items-start gap-3 border-t border-line py-6">
          <p className="text-sm text-ink-3">{t("noTeamsYetGroup")}</p>
          {canManage ? (
            <Button variant="primary" icon={<IconPlus size={14} />} onClick={() => setEditing(blank)}>
              {t("newTeam")}
            </Button>
          ) : null}
        </div>
      )}

      {editing ? <TeamDialog draft={editing} people={people} isAdmin={isAdmin} onClose={() => setEditing(null)} onSaved={() => (setEditing(null), router.refresh())} /> : null}
      {deleting ? (
        <Dialog
          open
          onOpenChange={(o) => !o && setDeleting(null)}
          title={t("deleteName", { name: deleting.name })}
          description={t("theTeamGoesIts")}
          footer={
            <>
              <Button variant="ghost" onClick={() => setDeleting(null)}>
                {t("cancel")}
              </Button>
              <Button variant="danger" disabled={pending} onClick={() => remove(deleting)}>
                {t("deleteTeam")}
              </Button>
            </>
          }
        />
      ) : null}
    </div>
  );
}

function TeamDialog({ draft, people, isAdmin, onClose, onSaved }: { draft: Draft; people: OrgPerson[]; isAdmin: boolean; onClose: () => void; onSaved: () => void }) {
  const t = useTranslations("settings.org_teams");
  const [d, setD] = useState(draft);
  const [q, setQ] = useState("");
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const set = (patch: Partial<Draft>) => setD((x) => ({ ...x, ...patch }));
  // Active people, plus anyone already on the team (so a deactivated member can still be taken off).
  // A clients team picks from guests, a members team from everyone else.
  const pickable = people.filter((p) => draft.memberIds.includes(p.id) || (p.active && (p.role === "guest") === (d.kind === "clients")));
  const needle = q.trim().toLowerCase();
  const listed = needle ? pickable.filter((p) => `${p.name} ${p.email}`.toLowerCase().includes(needle)) : pickable;
  const chosen = new Set(d.memberIds);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    start(async () => {
      setError(undefined);
      const r = await saveTeam({ ...d, leadUserId: d.leadUserId || null, description: d.description });
      if (!r.ok) return setError(r.error);
      onSaved();
    });
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={draft.id ? t("editName", { name: draft.name }) : t("newTeam")}>
      <form onSubmit={submit} className="flex flex-col gap-4">
        <div className="flex items-end gap-2">
          <IconPicker
            value={{ emoji: d.emoji, url: null }}
            onChange={(v) => set({ emoji: v.emoji })}
            trigger={
              <button type="button" aria-label={d.emoji ? t("changeEmoji") : t("addEmoji")} className={cx(fieldClass, "border-line-input grid size-11 shrink-0 place-items-center min-[768px]:size-8")}>
                {d.emoji ? <TeamspaceIcon emoji={d.emoji} size={16} /> : <IconPlus size={14} className="text-ink-3" />}
              </button>
            }
          />
          <Field label={t("name")} className="flex-1">
            {(f) => <Input {...f} required maxLength={60} autoFocus value={d.name} onChange={(e) => set({ name: e.target.value })} placeholder={t("design")} />}
          </Field>
        </div>

        {!draft.id && isAdmin ? (
          <Field label={t("kind")}>
            {(f) => (
              <select {...f} value={d.kind} onChange={(e) => set({ kind: e.target.value as Draft["kind"], memberIds: [], leadUserId: "" })} className={cx(fieldClass, "border-line-input h-11 px-2.5 text-base min-[768px]:h-8")}>
                <option value="members">{t("kindMembers")}</option>
                <option value="clients">{t("kindClients")}</option>
              </select>
            )}
          </Field>
        ) : null}

        <fieldset className="flex flex-col gap-1.5">
          <legend className="mb-1.5 text-sm font-medium text-ink-2">{t("colour")}</legend>
          <div className="flex flex-wrap gap-1.5">
            {TEAM_COLORS.map((c) => (
              <label key={c} className="relative cursor-pointer">
                <input type="radio" name="team-color" value={c} checked={d.color === c} onChange={() => set({ color: c })} aria-label={c[0].toUpperCase() + c.slice(1)} className="peer sr-only" />
                <span
                  aria-hidden
                  className="block size-6 rounded-xs peer-checked:outline-2 peer-checked:outline-offset-2 peer-checked:outline-ink peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent"
                  style={{ background: TAG_BG[c], boxShadow: `inset 0 0 0 1.5px ${COLOR_VAR[c]}` }}
                />
              </label>
            ))}
          </div>
        </fieldset>

        <Field label={t("description")}>
          {(f) => <Textarea {...f} rows={2} maxLength={500} value={d.description} onChange={(e) => set({ description: e.target.value })} />}
        </Field>

        <Field label={t("lead")}>
          {(f) => (
            <select {...f} value={d.leadUserId} onChange={(e) => set({ leadUserId: e.target.value })} className={cx(fieldClass, "border-line-input h-11 px-2.5 text-base min-[768px]:h-8")}>
              <option value="">{t("noLead")}</option>
              {pickable.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          )}
        </Field>

        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1.5 flex w-full items-baseline justify-between text-sm font-medium text-ink-2">
            {t("members")} <span className="num font-normal text-ink-3">{t("selected", { count: chosen.size })}</span>
          </legend>
          <Input type="search" aria-label={t("searchPeople")} placeholder={t("searchPeople")} value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="flex max-h-56 flex-col overflow-y-auto rounded-sm border border-line p-1">
            {listed.map((p) => (
              <label key={p.id} className="flex min-h-8 cursor-pointer items-center gap-2.5 rounded-sm px-2 text-sm text-ink hover:bg-hover has-focus-visible:bg-hover">
                <input
                  type="checkbox"
                  checked={chosen.has(p.id)}
                  onChange={(e) => set({ memberIds: e.target.checked ? [...d.memberIds, p.id] : d.memberIds.filter((id) => id !== p.id) })}
                  className="size-4 shrink-0 accent-(--accent)"
                />
                <Avatar name={p.name} size="xs" />
                <span className="truncate">{p.name}</span>
                <span className="ml-auto truncate text-ink-3">{p.email}</span>
              </label>
            ))}
            {listed.length ? null : <p className="px-2 py-1.5 text-sm text-ink-3">{t("noOneMatches")}</p>}
          </div>
        </fieldset>

        {error ? (
          <p role="alert" className="text-sm text-danger-ink">
            {error}
          </p>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button type="submit" variant="primary" disabled={pending || !d.name.trim()}>
            {pending ? t("saving") : draft.id ? t("save") : t("createTeam")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
