"use client";

/*
 * 7.8 GP-9: the Manage drawer: General and Members, with counts and the last edit. Every change is the existing 7.1
 * action. Name and access work for any admin; icon, description and roles need the admin to be in the teamspace.
 */
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useState, useTransition } from "react";
import { RoleMenu } from "@/components/people/RoleMenu";
import { TeamspaceIconEditor } from "@/components/teamspace/TeamspaceIconEditor";
import { Avatar } from "@/components/ui/Avatar";
import { Button, IconButton } from "@/components/ui/Button";
import { Sheet } from "@/components/ui/Dialog";
import { Field, Input, Textarea } from "@/components/ui/Input";
import { Segmented } from "@/components/ui/Segmented";
import { IconClose, IconInfo, IconPlus } from "@/components/ui/icons";
import { removeTeamspaceMember, updateTeamspace } from "@/server/actions";
import { getTeamspaceAdminDetail } from "@/server/general/teamspace-admin-actions";
import { updateOrgTeamspace } from "@/server/org-actions";
import type { TeamspaceRole } from "@/lib/teamspace-roles";
import { TeamspaceAdminAdd, type Person } from "./TeamspaceAdminPeople";

type Detail = Extract<Awaited<ReturnType<typeof getTeamspaceAdminDetail>>, { ok: true }>["data"];
type Access = "open" | "closed" | "private";
const day = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric" });
const tall = "pointer-coarse:h-11";

export function TeamspaceAdminDrawer({ team, meId, people, onClose }: { team: { id: string; name: string }; meId: string; people: Person[]; onClose: () => void }) {
  const t = useTranslations("teamspaceAdmin");
  const router = useRouter();
  const [pending, start] = useTransition();
  const [detail, setDetail] = useState<Detail>();
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState(false);
  const [tab, setTab] = useState<"general" | "members">("general");
  const [adding, setAdding] = useState(false);
  const [access, setAccess] = useState<Access>("open");

  const load = useCallback(async () => {
    const r = await getTeamspaceAdminDetail(team.id);
    if (!r.ok) return setError(r.error);
    setDetail(r.data);
    setAccess(r.data.visibility as Access);
  }, [team.id]);
  useEffect(() => void load(), [load]);

  /** Runs a change, then reads the drawer and the table again. */
  const act = (fn: () => Promise<{ ok: true } | { ok: false; error: string }>, onOk?: () => void) =>
    start(async () => {
      setError(undefined);
      setSaved(false);
      const r = await fn();
      if (!r.ok) return setError(r.error);
      onOk?.();
      await load();
      router.refresh();
    });

  const mine = detail?.members.find((m) => m.userId === meId);
  const inIt = new Set(detail?.members.map((m) => m.userId));
  const locked = !detail || detail.archived;

  return (
    <Sheet open onOpenChange={(o) => !o && onClose()} title={detail?.name ?? team.name} className="[&_[aria-label=Close]]:pointer-coarse:size-11">
      {!detail ? (
        error ? (
          <div className="flex flex-col items-start gap-3">
            <p role="alert" className="text-sm text-danger-ink">
              {error}
            </p>
            <Button className={tall} onClick={() => (setError(undefined), void load())}>
              {t("drawer.retry")}
            </Button>
          </div>
        ) : (
          <p role="status" className="text-sm text-ink-3">
            {t("drawer.loading")}
          </p>
        )
      ) : (
        <div className="flex flex-col gap-4" aria-busy={pending || undefined}>
          <Segmented label={t("drawer.tabs")} value={tab} onChange={setTab} fill className="[&_button]:pointer-coarse:h-11" options={(["general", "members"] as const).map((v) => ({ value: v, label: t(`drawer.${v}`) }))} />
          {error ? (
            <p role="alert" className="text-sm text-danger-ink">
              {error}
            </p>
          ) : null}
          {tab === "general" ? (
            <>
              <form
                className="flex flex-col gap-4"
                onSubmit={(e) => {
                  e.preventDefault();
                  const form = new FormData(e.currentTarget);
                  const name = String(form.get("name") ?? "");
                  const description = String(form.get("description") ?? "");
                  act(
                    async () => {
                      const r = await updateOrgTeamspace(detail.id, { name, visibility: access });
                      return !r.ok || !mine || description === (detail.description ?? "") ? r : updateTeamspace(detail.id, { description });
                    },
                    () => setSaved(true),
                  );
                }}
              >
                <TeamspaceIconEditor teamspaceId={detail.id} emoji={detail.iconEmoji} url={detail.iconUrl} editable={!!mine && !locked} />
                <Field label={t("drawer.name")}>{(p) => <Input {...p} name="name" defaultValue={detail.name} required maxLength={60} readOnly={locked} />}</Field>
                <div className="flex flex-col gap-1.5">
                  <span className="text-sm font-medium text-ink-2">{t("access.label")}</span>
                  <Segmented
                    label={t("access.label")}
                    value={access}
                    onChange={setAccess}
                    fill
                    className="[&_button]:pointer-coarse:h-11"
                    options={(["open", "closed", "private"] as const).map((v) => ({ value: v, label: t(`access.${v}`), disabled: locked || (detail.isDefault && v !== "open"), title: detail.isDefault && v !== "open" ? t("drawer.defaultOpen") : undefined }))}
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <span className="flex items-center gap-1">
                    <label htmlFor="ts-admin-description" className="text-sm font-medium text-ink-2">
                      {t("drawer.description")}
                    </label>
                    {mine ? null : <IconButton label={t("drawer.joinToEdit")} size="sm" className="pointer-coarse:size-11" icon={<IconInfo size={14} />} />}
                  </span>
                  <Textarea id="ts-admin-description" name="description" defaultValue={detail.description ?? ""} maxLength={4000} readOnly={!mine || locked} />
                </div>
                <div className="flex items-center gap-3">
                  <Button type="submit" variant="primary" className={tall} disabled={pending || locked}>
                    {pending ? t("drawer.saving") : t("drawer.save")}
                  </Button>
                  <span role="status" className="text-sm text-ink-3">
                    {saved ? t("drawer.saved") : null}
                  </span>
                </div>
              </form>
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 border-t border-line pt-3 text-sm">
                {(
                  [
                    ["members", detail.members.length],
                    ["pages", detail.pages],
                    ["lastEdit", detail.lastEditedAt ? day.format(new Date(detail.lastEditedAt)) : "—"],
                    ["created", day.format(new Date(detail.createdAt))],
                  ] as const
                ).map(([key, value]) => (
                  <div key={key} className="contents">
                    <dt className="text-ink-3">{t(`drawer.counts.${key}`)}</dt>
                    <dd className="num text-ink">{value}</dd>
                  </div>
                ))}
              </dl>
            </>
          ) : (
            <>
              <Button className={`self-start ${tall}`} icon={<IconPlus size={14} />} disabled={pending || locked} onClick={() => setAdding(true)}>
                {t("add.title")}
              </Button>
              {detail.members.length ? (
                <ul className="flex flex-col divide-y divide-line-faint">
                  {detail.members.map((m) => (
                    <li key={m.userId} className="flex items-center gap-2.5 py-1.5">
                      <Avatar name={m.name} size="sm" />
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate text-base text-ink">{m.name}</span>
                        <span className="truncate text-sm text-ink-3">{m.active ? m.email : t("drawer.inactive", { email: m.email })}</span>
                      </span>
                      <RoleMenu teamspaceId={detail.id} userId={m.userId} role={m.role as TeamspaceRole} editable={!!mine && !locked} onChanged={() => act(async () => ({ ok: true }))} className="pointer-coarse:h-11" />
                      <IconButton
                        label={t("drawer.remove", { name: m.name })}
                        size="sm"
                        className="pointer-coarse:size-11"
                        icon={<IconClose size={14} />}
                        disabled={pending || locked}
                        // Removing yourself from a private teamspace closes it to you, so the drawer closes too.
                        onClick={() => act(() => removeTeamspaceMember(detail.id, m.userId), () => m.userId === meId && detail.visibility === "private" && onClose())}
                      />
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-ink-3">{t("drawer.noMembers")}</p>
              )}
            </>
          )}
        </div>
      )}
      {adding ? <TeamspaceAdminAdd people={people.filter((p) => !inIt.has(p.id))} teamspaceIds={[team.id]} onClose={() => setAdding(false)} onAdded={() => (void load(), router.refresh())} /> : null}
    </Sheet>
  );
}
