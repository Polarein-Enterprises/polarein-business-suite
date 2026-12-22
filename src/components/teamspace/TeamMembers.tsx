"use client";

/*
 * The Team section of /t/[id]. Members drag out onto a Remove zone (shown while dragging) or press ×;
 * people dragged from any MemberList drop onto the list to join. "Add people" opens a two-column panel:
 * drag people across (left to right adds, right to left removes), or select and press Add.
 * Every removal shows Undo for about 5 s; the server keeps the last owner.
 */
import { useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useRef, useState, useTransition, type ReactNode, type Ref } from "react";
import { useDraggable } from "@dnd-kit/core";
import { addTeamToTeamspace, addTeamspaceMember, addTeamspaceMembers, removeTeamspaceMember } from "@/server/actions";
import { DisabledReason } from "@/components/ui/Tooltip";
import type { TeamspaceOverview } from "@/server/pages";
import { MemberList } from "@/components/people/MemberList";
import { PersonPanel } from "@/components/people/PersonPanel";
import { RoleMenu } from "@/components/people/RoleMenu";
import { TeamspaceDropTarget } from "@/components/people/TeamspaceDropTarget";
import { Button, IconButton } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { UndoStatus, useUndo } from "@/components/ui/UndoStatus";
import { IconClose, IconPlus } from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";
import { DragCard, handles, noNativeDrag, useActiveDrag, useDropTarget, type DragData, type DragKind } from "@/components/dnd/DndProvider";
import { addedMessage } from "@/lib/people-selection";
import { Section } from "./TeamspaceView";

type Member = TeamspaceOverview["members"][number];
type MemberRef = { userId: string; name: string };

/** A box that takes one kind of drag; an ink hairline fades and grows in while that drag hovers. */
function DropZone({ accepts, label, onDrop, className, children }: { accepts: DragKind[]; label: string; onDrop: (d: DragData) => void; className?: string; children: (over: boolean) => ReactNode }) {
  const { setNodeRef, isOver } = useDropTarget({ accepts, label, onDrop });
  return (
    <div ref={setNodeRef} data-over={isOver || undefined} className={cx("drop-target rounded-md", className)}>
      {children(isOver)}
    </div>
  );
}

/**
 * The members, each draggable (onto Remove, or the panel's "Not in teamspace" column). `gapAt` opens a gap of
 * one row before that index, sliding the rows below aside on the list spring: where dragged people will land.
 */
function MemberRows({ members, meId, pending, onRemove, scope, gapAt = null, canManage }: { members: Member[]; meId: string; pending: boolean; onRemove: (m: MemberRef) => void; scope: string; gapAt?: number | null; canManage: boolean }) {
  const first = useRef<HTMLLIElement>(null);
  const t = useTranslations("workspace.teamspace.team");
  const tt = useTranslations("workspace.teamspace");
  const gap = gapAt === null ? 0 : (first.current?.offsetHeight ?? 64);
  // Organisation owners/admins manage like a teamspace owner (the server checks the same).
  const myRole = canManage ? "owner" : (members.find((x) => x.userId === meId)?.role ?? null);
  return (
    <ul className="flex flex-col">
      {members.map((m, i) => (
        <MemberRow key={m.userId} ref={i === 0 ? first : undefined} m={m} i={i} scope={scope} shift={gapAt !== null && i >= gapAt ? gap : 0}>
          {/* Click opens the person panel; the role badge changes the role inline (owners). */}
          <PersonPanel
            userId={m.userId}
            name={m.name}
            teamspace={{ id: m.teamspaceId, myRole, meId, onRemove: () => onRemove({ userId: m.userId, name: m.name }) }}
            trigger={
              <button type="button" className="group flex min-w-0 flex-1 flex-col text-left">
                <span className="truncate text-base text-ink">
                  <span className="group-hover:underline group-hover:decoration-ink-3 group-hover:underline-offset-4">{m.name}</span>
                  {m.title ? <span className="text-ink-2"> · {m.title}</span> : null}
                  {m.userId === meId ? <span className="ml-2 text-sm text-ink-3">{t("you")}</span> : null}
                </span>
                <span className="truncate text-sm text-ink-2">{m.jobTitle ?? t("noJobTitle")}</span>
                <span className="truncate text-xs text-ink-3">{m.email}</span>
              </button>
            }
          />
          <RoleMenu teamspaceId={m.teamspaceId} userId={m.userId} role={m.role} editable={canManage} />
          {canManage || m.userId === meId ? (
            <span onMouseDown={(e) => e.stopPropagation()} onTouchStart={(e) => e.stopPropagation()}>
              <IconButton label={m.userId === meId ? t("leave") : tt("removeItem", { name: m.name })} icon={<IconClose size={14} />} size="sm" disabled={pending} onClick={() => onRemove({ userId: m.userId, name: m.name })} />
            </span>
          ) : null}
        </MemberRow>
      ))}
    </ul>
  );
}

function MemberRow({ m, i, scope, shift, ref, children }: { m: Member; i: number; scope: string; shift: number; ref?: Ref<HTMLLIElement>; children: ReactNode }) {
  const { listeners, setNodeRef, isDragging } = useDraggable({
    id: `${scope}:${m.userId}`,
    data: {
      kind: "member",
      label: m.name,
      scope,
      member: { userId: m.userId, name: m.name },
      overlay: () => (
        <DragCard>
          <span className="truncate font-medium">{m.name}</span>
        </DragCard>
      ),
    } satisfies DragData,
  });
  return (
    <li
      ref={(el) => {
        setNodeRef(el);
        if (typeof ref === "function") ref(el);
        else if (ref) ref.current = el;
      }}
      style={{ "--i": i, transform: shift ? `translate3d(0, ${shift}px, 0)` : undefined, transition: "transform var(--duration-spring-list) var(--ease-spring-list)" } as React.CSSProperties}
      {...noNativeDrag}
      {...handles(listeners).pointer}
      className={cx("enter flex cursor-default touch-manipulation items-center gap-3 border-b border-line py-2.5 select-none", isDragging && "opacity-40")}
    >
      {children}
    </li>
  );
}

export function TeamMembers({
  teamspaceId,
  teamspaceName,
  meId,
  members,
  candidates,
  teams = [],
  canManage,
}: {
  teamspaceId: string;
  teamspaceName: string;
  meId: string;
  members: TeamspaceOverview["members"];
  candidates: TeamspaceOverview["candidates"];
  teams?: TeamspaceOverview["teams"];
  /** Teamspace owner or organisation owner/admin: may add, remove and change roles. */
  canManage: boolean;
}) {
  const router = useRouter();
  const t = useTranslations("workspace.teamspace.team");
  const [opened, setOpen] = useState(false);
  // The sidebar's "Add members" lands here with ?add=members: the dialog is open until it is closed, which drops the query.
  const fromMenu = useSearchParams().get("add") === "members";
  const open = opened || (fromMenu && canManage);
  const uid = useId();
  const drag = useActiveDrag();
  // Remove appears while a member of the main list is dragged.
  const dragging = drag?.kind === "member" && drag.scope === `${uid}:main`;
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const { status, show } = useUndo();
  const ts = { id: teamspaceId, name: teamspaceName, iconEmoji: null };

  // ponytail: Undo re-adds as a member; an owner removed by mistake must be made owner again by hand (roles land in 7.6).
  const remove = (m: MemberRef) =>
    start(async () => {
      const r = await removeTeamspaceMember(teamspaceId, m.userId);
      setError(r.ok ? undefined : r.error);
      if (!r.ok) return;
      if (m.userId === meId) return router.push("/");
      show(t("removed", { name: m.name, teamspace: teamspaceName }), () =>
        start(async () => {
          const a = await addTeamspaceMember(teamspaceId, m.userId);
          show(a.ok ? t("back", { name: m.name, teamspace: teamspaceName }) : a.error);
        }),
      );
    });
  const add = (ids: string[]) =>
    start(async () => {
      if (!ids.length) return;
      const r = await addTeamspaceMembers(teamspaceId, ids);
      show(r.ok ? addedMessage(r.data, ids.length, teamspaceName) : r.error);
    });
  const addTeam = (team: TeamspaceOverview["teams"][number]) =>
    start(async () => {
      const r = await addTeamToTeamspace(teamspaceId, team.id);
      show(r.ok ? (r.data ? t("added", { count: r.data, team: team.name }) : t("allHere", { team: team.name })) : r.error);
      if (r.ok) router.refresh();
    });
  const dropMember = (d: DragData) => d.member && remove(d.member);
  /** Where dragged people would land in the name-sorted member list. */
  const gapFor = (d: DragData | null) => {
    const name = d?.kind === "people" ? candidates.find((c) => c.id === d.ids?.()[0])?.name : undefined;
    if (!name) return null;
    const i = members.findIndex((m) => m.name.localeCompare(name) > 0);
    return i < 0 ? null : i;
  };
  const errorLine = error ? (
    <p role="alert" className="text-sm text-danger-ink">
      {error}
    </p>
  ) : null;

  return (
    <Section
      title={t("title")}
      action={
        !canManage ? (
          <DisabledReason reason={t("addOnlyOwners")}>
            <Button size="sm" variant="ghost" icon={<IconPlus size={14} />} disabled>
              {t("addPeople")}
            </Button>
          </DisabledReason>
        ) : (
        <Dialog
          open={open}
          onOpenChange={(o) => {
            setOpen(o);
            setError(undefined);
            if (!o && fromMenu) window.history.replaceState(null, "", window.location.pathname);
          }}
          trigger={
            <Button size="sm" variant="ghost" icon={<IconPlus size={14} />}>
              {t("addPeople")}
            </Button>
          }
          title={t("addPeople")}
          description={t("addPeopleHint")}
          className="max-w-3xl"
        >
          {/* Add a whole team (department) at once: its active people, not guests, join as members. */}
          {teams.length ? (
            <div className="flex flex-col gap-1.5">
              <h3 className="text-xs font-medium text-ink-3">{t("addTeam")}</h3>
              <div className="flex flex-wrap gap-1.5">
                {teams.map((x) => (
                  <Button key={x.id} size="sm" disabled={pending || !x.joiners} onClick={() => addTeam(x)} title={x.joiners ? t("addFrom", { count: x.joiners, team: x.name }) : t("allHere", { team: x.name })}>
                    {x.emoji ? <span aria-hidden>{x.emoji}</span> : null}
                    {x.name}
                    <span className="num text-ink-3">{x.joiners ? `+${x.joiners}` : "✓"}</span>
                  </Button>
                ))}
              </div>
            </div>
          ) : null}
          <div className="grid gap-4 min-[640px]:grid-cols-2">
            <DropZone accepts={["member"]} label={t("notIn")} onDrop={dropMember} className="flex min-w-0 flex-col gap-1 p-2">
              {() => (<>
              <h3 className="flex h-7 items-center gap-2 text-xs font-medium text-ink-3">
                {t("notIn")} <span className="num">{candidates.length}</span>
              </h3>
              {candidates.length ? (
                <MemberList compact people={candidates} teamspaces={[ts]} addTo={ts} hint="" label={t("notIn")} />
              ) : (
                <p className="py-2 text-base text-ink-3">{t("workspaceHere")}</p>
              )}
              </>)}
            </DropZone>
            <DropZone accepts={["people"]} label={t("inTeamspace")} onDrop={(d) => add(d.ids?.() ?? [])} className="flex min-w-0 flex-col gap-1 p-2">
              {(over) => (<>
              <h3 className="flex h-7 items-center gap-2 text-xs font-medium text-ink-3">
                {t("inTeamspace")} <span className="num">{members.length}</span>
              </h3>
              <MemberRows members={members} meId={meId} pending={pending} onRemove={remove} scope={`${uid}:panel`} gapAt={over ? gapFor(drag) : null} canManage={canManage} />
              </>)}
            </DropZone>
          </div>
          <UndoStatus status={status} />
          {errorLine}
        </Dialog>
        )
      }
    >
      <TeamspaceDropTarget teamspaceId={teamspaceId} name={teamspaceName} pages={false}>
        <MemberRows members={members} meId={meId} pending={pending} onRemove={remove} scope={`${uid}:main`} canManage={canManage} />
      </TeamspaceDropTarget>
      {dragging && !open && canManage ? (
        <DropZone accepts={["member"]} label={t("removeFrom")} onDrop={dropMember} className="pop-in flex h-11 items-center justify-center border border-dashed border-line-strong text-sm text-ink-2">
          {() => t("dropToRemove")}
        </DropZone>
      ) : null}
      <UndoStatus status={open ? null : status} />
      {open ? null : errorLine}
    </Section>
  );
}
