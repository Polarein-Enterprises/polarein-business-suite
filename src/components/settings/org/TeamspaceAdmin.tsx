"use client";

/*
 * 7.8 GP-9: what owners and admins get on top of Settings ▸ Teamspaces (OrgTeamspaces.tsx keeps every column and action):
 * the "No owner" notice, search and access filter, page counts, Manage, Add me, Make me owner, and bulk add and archive
 * on ticked rows. Active and Archived stay as the list and its folded section.
 */
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState, useTransition, type ComponentProps } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Input, checkClass } from "@/components/ui/Input";
import { Segmented } from "@/components/ui/Segmented";
import { addMeToTeamspace, archiveTeamspaces } from "@/server/general/teamspace-admin-actions";
import { OrgTeamspaces } from "./OrgTeamspaces";
import { TeamspaceAdminDrawer } from "./TeamspaceAdminDrawer";
import { TeamspaceAdminAdd, type Person } from "./TeamspaceAdminPeople";

export type AdminRow = { id: string; pages: number | null; noOwner: boolean; isMember: boolean };
type Props = Omit<ComponentProps<typeof OrgTeamspaces>, "admin"> & { rows: AdminRow[]; people: Person[]; meId: string };
type Access = "all" | "open" | "closed" | "private";
type Team = Props["teamspaces"][number];

const tall = "pointer-coarse:h-11";

export function TeamspaceAdmin({ rows, people, meId, ...screen }: Props) {
  const t = useTranslations("teamspaceAdmin");
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  const [access, setAccess] = useState<Access>("all");
  const [q, setQ] = useState("");
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [adding, setAdding] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [joining, setJoining] = useState<{ team: Team; role: "member" | "owner" } | null>(null);
  const [managing, setManaging] = useState<Team | null>(null);

  const of = new Map(rows.map((r) => [r.id, r]));
  const needle = q.trim().toLowerCase();
  const filter = (x: Team) => (access === "all" || x.visibility === access) && x.name.toLowerCase().includes(needle);
  // Only what is on screen counts as ticked, so a filter can never hide something a bulk action would change.
  const picked = screen.teamspaces.filter((x) => !x.archived && ticked.has(x.id) && filter(x));
  const ownerless = screen.teamspaces.filter((x) => !x.archived && of.get(x.id)?.noOwner).length;

  const join = (team: Team, role: "member" | "owner") =>
    start(async () => {
      setError(undefined);
      const r = await addMeToTeamspace(team.id, role);
      setJoining(null);
      if (!r.ok) return setError(`${team.name}: ${r.error}`);
      router.refresh();
    });
  /** A private teamspace asks first, saying it is recorded. */
  const ask = (team: Team, role: "member" | "owner") => (team.visibility === "private" ? setJoining({ team, role }) : join(team, role));

  const archive = () =>
    start(async () => {
      setError(undefined);
      const r = await archiveTeamspaces(picked.map((x) => x.id));
      setArchiving(false);
      if (!r.ok) setError(r.error);
      else setTicked(new Set());
      router.refresh();
    });

  const tick = (checked: boolean, label: string, onChange: () => void, mixed = false) => (
    <label className="inline-flex items-center justify-center pointer-coarse:size-11">
      <input type="checkbox" className={checkClass} checked={checked} aria-label={label} ref={(el) => void (el && (el.indeterminate = mixed))} onChange={onChange} />
    </label>
  );

  return (
    <>
      <OrgTeamspaces
        {...screen}
        admin={{
          filter,
          toolbar: (
            <div className="flex flex-col gap-3">
              {ownerless ? (
                <p role="status" className="rounded-sm bg-warning-soft px-3 py-2 text-sm text-warning-ink">
                  {t("banner", { count: ownerless })}
                </p>
              ) : null}
              <div className="flex flex-wrap items-center gap-2">
                <Input type="search" aria-label={t("search")} placeholder={t("search")} value={q} maxLength={80} onChange={(e) => setQ(e.target.value)} className="max-w-64 min-w-48 flex-1" />
                <Segmented
                  label={t("access.label")}
                  value={access}
                  onChange={setAccess}
                  className="[&_button]:pointer-coarse:h-11"
                  options={(["all", "open", "closed", "private"] as const).map((v) => ({ value: v, label: t(`access.${v}`) }))}
                />
              </div>
              {picked.length ? (
                <div className="flex flex-wrap items-center gap-2" aria-busy={pending || undefined}>
                  <span role="status" className="num mr-1 text-sm text-ink-2">
                    {t("selected", { count: picked.length })}
                  </span>
                  <Button size="sm" className={tall} disabled={pending} onClick={() => setAdding(true)}>
                    {t("add.bulk")}
                  </Button>
                  <Button size="sm" className={tall} disabled={pending} onClick={() => setArchiving(true)}>
                    {t("archive.bulk")}
                  </Button>
                  <Button size="sm" variant="ghost" className={tall} onClick={() => setTicked(new Set())}>
                    {t("clear")}
                  </Button>
                </div>
              ) : null}
              {error ? (
                <p role="alert" className="text-sm text-danger-ink">
                  {error}
                </p>
              ) : null}
            </div>
          ),
          empty: (
            <p role="status" className="border-t border-line py-6 text-sm text-ink-3">
              {t("noMatch")}
            </p>
          ),
          selectAll: (list) => {
            const live = list.filter((x) => !x.archived);
            if (!live.length) return null;
            const all = live.every((x) => ticked.has(x.id));
            return tick(all, t("selectAll"), () => setTicked(all ? new Set() : new Set(live.map((x) => x.id))), !all && live.some((x) => ticked.has(x.id)));
          },
          select: (x) =>
            x.archived ? null : tick(ticked.has(x.id), t("select", { name: x.name }), () => setTicked((s) => (s.has(x.id) ? new Set([...s].filter((id) => id !== x.id)) : new Set(s).add(x.id)))),
          pagesHead: t("pages"),
          pages: (x) => of.get(x.id)?.pages ?? "—",
          owners: (x) =>
            !x.archived && of.get(x.id)?.noOwner ? <span className="ml-1.5 whitespace-nowrap rounded-xs bg-warning-soft px-1.5 py-0.5 text-xs font-medium text-warning-ink">{t("noOwner")}</span> : null,
          actions: (x) => {
            const row = of.get(x.id);
            if (!row) return null;
            const hidden = x.visibility === "private" && !row.isMember;
            return (
              <>
                {!x.archived && row.noOwner ? (
                  <Button size="sm" variant="ghost" className={tall} disabled={pending} aria-label={t("makeOwnerOf", { name: x.name })} onClick={() => ask(x, "owner")}>
                    {t("makeOwner")}
                  </Button>
                ) : null}
                {!x.archived && !row.isMember ? (
                  <Button size="sm" variant="ghost" className={tall} disabled={pending} aria-label={t("addMeTo", { name: x.name })} onClick={() => ask(x, "member")}>
                    {t("addMe")}
                  </Button>
                ) : null}
                {hidden ? null : (
                  <Button size="sm" variant="ghost" className={tall} aria-label={t("manageName", { name: x.name })} onClick={() => setManaging(x)}>
                    {t("manage")}
                  </Button>
                )}
              </>
            );
          },
        }}
      />

      {joining ? (
        <Dialog
          open
          onOpenChange={(o) => !o && setJoining(null)}
          title={t(joining.role === "owner" ? "join.ownerTitle" : "join.title", { name: joining.team.name })}
          description={t("join.recorded")}
          footer={
            <>
              <Button variant="ghost" className={tall} onClick={() => setJoining(null)}>
                {t("cancel")}
              </Button>
              <Button variant="primary" className={tall} disabled={pending} onClick={() => join(joining.team, joining.role)}>
                {joining.role === "owner" ? t("makeOwner") : t("addMe")}
              </Button>
            </>
          }
        />
      ) : null}

      {archiving ? (
        <Dialog
          open
          onOpenChange={(o) => !o && setArchiving(false)}
          title={t("archive.title", { count: picked.length })}
          footer={
            <>
              <Button variant="ghost" className={tall} onClick={() => setArchiving(false)}>
                {t("cancel")}
              </Button>
              <Button variant="primary" className={tall} disabled={pending} onClick={archive}>
                {t("archive.confirm")}
              </Button>
            </>
          }
        >
          <ul className="flex max-h-[40dvh] flex-col gap-1 overflow-y-auto text-sm">
            {picked.map((x) => {
              const count = of.get(x.id)?.pages;
              return (
                <li key={x.id} className="flex justify-between gap-3">
                  <span className="truncate text-ink">{x.name}</span>
                  <span className="num shrink-0 text-ink-3">{count == null ? "—" : t("pageCount", { count })}</span>
                </li>
              );
            })}
          </ul>
        </Dialog>
      ) : null}

      {adding ? <TeamspaceAdminAdd people={people} teamspaceIds={picked.map((x) => x.id)} withRole onClose={() => setAdding(false)} onAdded={() => router.refresh()} /> : null}

      {managing ? <TeamspaceAdminDrawer team={screen.teamspaces.find((x) => x.id === managing.id) ?? managing} meId={meId} people={people} onClose={() => setManaging(null)} /> : null}
    </>
  );
}
