"use client";

/*
 * A person's card. PersonPanel is a right-side Sheet opened from a name anywhere people are listed; PersonDetails is
 * its body, also used full width on /people/[id]. Inside a teamspace the panel adds the role editor: role, role in
 * this project, Remove from teamspace.
 */
import { useTranslations } from "next-intl";
import { useUserLocale } from "@/i18n/user-locale";
import { formatDate } from "@/lib/format";
import Link from "next/link";
import { useCallback, useEffect, useState, useTransition, type ReactElement } from "react";
import { Button } from "@/components/ui/Button";
import { Sheet } from "@/components/ui/Dialog";
import { Skeleton, SkeletonGroup, SkeletonText } from "@/components/ui/Skeleton";
import { Field, Input } from "@/components/ui/Input";
import { TeamspaceIcon } from "@/components/ui/TeamspaceIcon";
import { IconPage } from "@/components/ui/icons";
import { canEdit, PROJECT_TITLE_MAX, type TeamspaceRole } from "@/lib/teamspace-roles";
import { getPerson, setTeamspaceMember } from "@/server/member-actions";
import type { PersonProfile } from "@/server/pages";
import { RoleMenu } from "./RoleMenu";

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0])
    .join("")
    .toUpperCase();
/**
 * React bubbles events from a portal through its parents, so presses in the open sheet would reach the row it sits
 * in (drag sensors, list selection, rubber band). Stop the ones whose target isn't in the trigger's own DOM.
 */
const fromPortal = (e: React.SyntheticEvent) => !e.currentTarget.contains(e.target as Node) && e.stopPropagation();
const portalGuard = { onPointerDown: fromPortal, onMouseDown: fromPortal, onTouchStart: fromPortal, onClick: fromPortal, onDoubleClick: fromPortal, onKeyDown: fromPortal };
/** These dates show in the browser's own zone. */
const zone = () => new Intl.DateTimeFormat().resolvedOptions().timeZone;

/** The teamspace the panel was opened from, and my role there (who may edit what). */
export type PanelTeamspace = { id: string; myRole: TeamspaceRole | null; meId: string; onRemove?: () => void };

/** Opens from `trigger`, or controlled with `open`/`onOpenChange` (one panel for a whole list). */
export function PersonPanel({
  userId,
  name,
  teamspace,
  trigger,
  open: openProp,
  onOpenChange,
}: {
  userId: string;
  name: string;
  teamspace?: PanelTeamspace;
  trigger?: ReactElement;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const t = useTranslations("workspaceTools.people");
  const [openState, setOpenState] = useState(false);
  const open = openProp ?? openState;
  const setOpen = (o: boolean) => {
    setOpenState(o);
    onOpenChange?.(o);
  };
  const [data, setData] = useState<PersonProfile | null>();
  const load = useCallback(() => getPerson(userId).then(setData), [userId]);
  useEffect(() => {
    if (open) void load();
  }, [open, load]);
  return (
    <span className="contents" {...portalGuard}>
    <Sheet
      open={open}
      onOpenChange={setOpen}
      trigger={trigger}
      title={data?.person.name ?? name}
    >
      {data === undefined ? (
        <PersonSkeleton panel />
      ) : data === null ? (
        <p className="text-base text-ink-3">{t("notInWorkspace")}</p>
      ) : (
        <PersonDetails
          data={data}
          teamspace={teamspace && { ...teamspace, onRemove: teamspace.onRemove && (() => (setOpen(false), teamspace.onRemove!())) }}
          onChanged={load}
          panel
        />
      )}
    </Sheet>
    </span>
  );
}

/** PersonDetails' shape while it loads (the panel, and the /people/[id] route with its h1). */
export function PersonSkeleton({ panel = false }: { panel?: boolean }) {
  const list = (h: string) => (
    <section className="flex flex-col gap-1">
      <div className="pb-1 text-xs">
        <SkeletonText lines={1} className="w-28" />
      </div>
      {["52%", "38%", "46%"].map((w) => (
        <div key={w} className={`-mx-2 flex items-center gap-2.5 px-2 ${h}`}>
          <Skeleton className="size-4 shrink-0" />
          <Skeleton className="h-2.5" w={w} />
        </div>
      ))}
    </section>
  );
  return (
    <SkeletonGroup className="flex flex-col gap-6">
      <div className="flex items-center gap-3">
        <Skeleton className="size-12 shrink-0 rounded-full" />
        <div className="flex min-w-0 flex-1 flex-col">
          {panel ? null : <SkeletonText lines={1} className="w-48 text-title" />}
          <SkeletonText lines={1} className="w-32 text-base" />
        </div>
      </div>
      <div className="grid grid-cols-[96px_minmax(0,1fr)] gap-x-4 gap-y-2 text-base">
        {["w-12", "w-52", "w-20", "w-16"].map((w) => (
          <SkeletonText key={w} lines={1} className={w} />
        ))}
      </div>
      {list("min-h-9")}
      {list("h-8")}
    </SkeletonGroup>
  );
}

function Heading({ children }: { children: React.ReactNode }) {
  return <h3 className="pb-1 text-xs font-medium text-ink-3">{children}</h3>;
}

export function PersonDetails({ data, teamspace, onChanged, panel = false }: { data: PersonProfile; teamspace?: PanelTeamspace; onChanged?: () => void; panel?: boolean }) {
  const t = useTranslations("workspaceTools.people");
  const loc = useUserLocale();
  const { person, teamspaces, recent } = data;
  const here = teamspace && teamspaces.find((s) => s.id === teamspace.id);
  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center gap-3">
        <span aria-hidden className="grid size-12 shrink-0 place-items-center rounded-full bg-active text-md font-semibold text-ink-2">
          {initials(person.name)}
        </span>
        <div className="flex min-w-0 flex-col">
          {panel ? null : <h1 className="truncate text-title font-semibold">{person.name}</h1>}
          <span className="truncate text-base text-ink-2">{person.jobTitle ?? t("noJobTitle")}</span>
          {person.active ? null : <span className="text-sm text-ink-3">{t("inactive")}</span>}
        </div>
      </div>

      <dl className="grid grid-cols-[96px_minmax(0,1fr)] gap-x-4 gap-y-2 text-base">
        <dt className="text-ink-3">{t("email")}</dt>
        <dd className="truncate">
          <a href={`mailto:${person.email}`} className="text-accent-text underline-offset-4 hover:underline pointer-coarse:inline-block pointer-coarse:py-3">
            {person.email}
          </a>
        </dd>
        <dt className="text-ink-3">{t("employeeId")}</dt>
        <dd className={person.employeeId ? "num text-ink" : "text-ink-3"}>{person.employeeId ?? t("notSet")}</dd>
      </dl>

      {teamspace && here ? <RoleEditor key={`${here.role}:${here.title}`} userId={person.id} here={here} teamspace={teamspace} onChanged={onChanged} /> : null}

      <section className="flex flex-col gap-1">
        <Heading>{t("teamspaces")}</Heading>
        {teamspaces.length ? (
          teamspaces.map((s) => (
            <Link key={s.id} href={`/t/${s.id}`} className="-mx-2 flex min-h-9 items-center gap-2.5 rounded-sm px-2 text-base text-ink-2 transition-colors hover:bg-hover hover:text-ink">
              <span className="flex w-4 shrink-0 justify-center">
                <TeamspaceIcon emoji={s.iconEmoji} url={s.iconUrl} />
              </span>
              <span className="min-w-0 flex-1 truncate">
                {s.name}
                {s.title ? <span className="text-ink-3"> · {s.title}</span> : null}
              </span>
              <span className="shrink-0 text-sm text-ink-3">{t(`role.${s.role}`)}</span>
            </Link>
          ))
        ) : (
          <p className="py-1 text-base text-ink-3">{t("noTeamspaces")}</p>
        )}
      </section>

      <section className="flex flex-col gap-1">
        <Heading>{t("recentlyEdited")}</Heading>
        {recent.length ? (
          recent.map((p) => (
            <Link key={p.id} href={`/p/${p.id}`} className="-mx-2 flex h-8 items-center gap-2 rounded-sm px-2 text-base text-ink-2 transition-colors hover:bg-hover hover:text-ink">
              <span className="w-4 shrink-0 text-center text-sm">{p.iconEmoji ?? <IconPage size={15} className="inline text-ink-3" />}</span>
              <span className="min-w-0 flex-1 truncate">{p.title || t("untitled")}</span>
              {p.lastEditedAt ? <span className="num shrink-0 text-sm text-ink-3">{formatDate(p.lastEditedAt, loc, { locale: "en-IN", timeZone: zone() }, { dateStyle: "medium" })}</span> : null}
            </Link>
          ))
        ) : (
          <p className="py-1 text-base text-ink-3">{t("noPages")}</p>
        )}
      </section>

      {panel ? (
        <Link href={`/people/${person.id}`} className="w-fit text-sm font-medium text-accent-text underline-offset-4 hover:underline">
          {t("viewProfile")}
        </Link>
      ) : null}
    </div>
  );
}

function RoleEditor({ userId, here, teamspace, onChanged }: { userId: string; here: PersonProfile["teamspaces"][number]; teamspace: PanelTeamspace; onChanged?: () => void }) {
  const t = useTranslations("workspaceTools.people");
  const [title, setTitle] = useState(here.title ?? "");
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const self = userId === teamspace.meId;
  const saveTitle = () =>
    title.trim() !== (here.title ?? "") &&
    start(async () => {
      const r = await setTeamspaceMember(teamspace.id, userId, { title });
      setError(r.ok ? undefined : r.error);
      if (r.ok) onChanged?.();
    });
  return (
    <section className="flex flex-col gap-3">
      <Heading>{t("inTeamspace")}</Heading>
      <div className="flex items-center justify-between gap-3 text-base">
        <span className="text-ink-3">{t("roleColumn")}</span>
        <RoleMenu teamspaceId={teamspace.id} userId={userId} role={here.role} editable={teamspace.myRole === "owner"} onChanged={onChanged} />
      </div>
      <Field label={t("projectRole")} hint={t("projectRoleHint", { max: PROJECT_TITLE_MAX })} error={error}>
        {(f) => (
          <Input
            {...f}
            value={title}
            maxLength={PROJECT_TITLE_MAX}
            placeholder={t("notSet")}
            disabled={pending || !(self || canEdit(teamspace.myRole))}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={saveTitle}
            onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
          />
        )}
      </Field>
      {/* Owners remove others (organisation admins come in as "owner"); anyone may leave. */}
      {teamspace.onRemove && (self || teamspace.myRole === "owner") ? (
        <Button variant="danger" size="sm" className="w-fit" onClick={teamspace.onRemove}>
          {self ? t("leave") : t("remove")}
        </Button>
      ) : null}
    </section>
  );
}
