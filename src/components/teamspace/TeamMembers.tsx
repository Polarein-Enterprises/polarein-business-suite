"use client";

/*
 * The Team section of /t/[id]. Members drag out onto a Remove zone (shown while dragging) or press ×;
 * people dragged from any MemberList drop onto the list to join. "Add people" opens a two-column panel:
 * drag people across (left to right adds, right to left removes), or select and press Add.
 * Every removal shows Undo for about 5 s; the server keeps the last owner.
 */
import { useRouter } from "next/navigation";
import { useState, useTransition, type ReactNode } from "react";
import { addTeamspaceMember, addTeamspaceMembers, removeTeamspaceMember } from "@/server/actions";
import type { TeamspaceOverview } from "@/server/pages";
import { MemberList } from "@/components/people/MemberList";
import { TeamspaceDropTarget } from "@/components/people/TeamspaceDropTarget";
import { Button, IconButton } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { UndoStatus, useUndo } from "@/components/ui/UndoStatus";
import { IconClose, IconPlus } from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";
import { MEMBER_MIME, PEOPLE_MIME, carries, isIdList, isMemberRef, readDrag, type MemberRef } from "@/lib/dnd";
import { addedMessage } from "@/lib/people-selection";
import { Section } from "./TeamspaceView";

type Member = TeamspaceOverview["members"][number];

/** A box that takes one kind of drag and outlines itself while that drag hovers. */
function DropZone({ mime, onDrop, className, children }: { mime: string; onDrop: (dt: DataTransfer) => void; className?: string; children: ReactNode }) {
  const [over, setOver] = useState(false);
  return (
    <div
      onDragOver={(e) => {
        if (!carries(e.dataTransfer, mime)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = mime === MEMBER_MIME ? "move" : "copy";
        setOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(e) => {
        if (!carries(e.dataTransfer, mime)) return;
        e.preventDefault();
        setOver(false);
        onDrop(e.dataTransfer);
      }}
      className={cx("rounded-xs", over && "outline outline-1 -outline-offset-1 outline-ink", className)}
    >
      {children}
    </div>
  );
}

function MemberRows({ members, meId, pending, onRemove, onDragging }: { members: Member[]; meId: string; pending: boolean; onRemove: (m: MemberRef) => void; onDragging?: (on: boolean) => void }) {
  return (
    <ul className="flex flex-col">
      {members.map((m, i) => (
        <li
          key={m.userId}
          style={{ "--i": i } as React.CSSProperties}
          draggable
          onDragStart={(e) => {
            e.dataTransfer.effectAllowed = "move";
            e.dataTransfer.setData(MEMBER_MIME, JSON.stringify({ userId: m.userId, name: m.name }));
            // After this tick: changing the DOM inside dragstart can cancel the drag in Chrome.
            setTimeout(() => onDragging?.(true));
          }}
          onDragEnd={() => onDragging?.(false)}
          className="enter flex cursor-default items-center gap-3 border-b border-line py-2.5"
        >
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-base text-ink">
              {m.name}
              {m.userId === meId ? <span className="ml-2 text-sm text-ink-3">You</span> : null}
            </span>
            <span className="truncate text-sm text-ink-2">{[m.jobTitle, m.role === "owner" ? "Owner" : null].filter(Boolean).join(" · ") || "Member"}</span>
            <span className="truncate text-xs text-ink-3">{m.email}</span>
          </span>
          <IconButton label={`Remove ${m.name}`} icon={<IconClose size={14} />} size="sm" disabled={pending} onClick={() => onRemove({ userId: m.userId, name: m.name })} />
        </li>
      ))}
    </ul>
  );
}

export function TeamMembers({
  teamspaceId,
  teamspaceName,
  meId,
  members,
  candidates,
}: {
  teamspaceId: string;
  teamspaceName: string;
  meId: string;
  members: TeamspaceOverview["members"];
  candidates: TeamspaceOverview["candidates"];
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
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
      show(`Removed ${m.name} from ${teamspaceName}`, () =>
        start(async () => {
          const a = await addTeamspaceMember(teamspaceId, m.userId);
          show(a.ok ? `${m.name} is back in ${teamspaceName}` : a.error);
        }),
      );
    });
  const add = (ids: string[]) =>
    start(async () => {
      if (!ids.length) return;
      const r = await addTeamspaceMembers(teamspaceId, ids);
      show(r.ok ? addedMessage(r.data, ids.length, teamspaceName) : r.error);
    });
  const dropMember = (dt: DataTransfer) => {
    const m = readDrag(dt, MEMBER_MIME, isMemberRef);
    if (m) remove(m);
  };
  const errorLine = error ? (
    <p role="alert" className="text-sm text-off-track-ink">
      {error}
    </p>
  ) : null;

  return (
    <Section
      title="Team"
      action={
        <Dialog
          open={open}
          onOpenChange={(o) => {
            setOpen(o);
            setError(undefined);
          }}
          trigger={
            <Button size="sm" variant="ghost" icon={<IconPlus size={14} />}>
              Add people
            </Button>
          }
          title="Add people"
          description="Drag people across, or select and press Add."
          className="max-w-3xl"
        >
          <div className="grid gap-4 min-[640px]:grid-cols-2">
            <DropZone mime={MEMBER_MIME} onDrop={dropMember} className="flex min-w-0 flex-col gap-1 p-2">
              <h3 className="flex h-7 items-baseline gap-2 text-sm text-ink-3">
                Not in teamspace <span className="num">{candidates.length}</span>
              </h3>
              {candidates.length ? (
                <MemberList compact people={candidates} teamspaces={[ts]} addTo={ts} hint="" label="Not in teamspace" />
              ) : (
                <p className="py-2 text-base text-ink-3">Everyone in the workspace is already here.</p>
              )}
            </DropZone>
            <DropZone mime={PEOPLE_MIME} onDrop={(dt) => add(readDrag(dt, PEOPLE_MIME, isIdList) ?? [])} className="flex min-w-0 flex-col gap-1 p-2">
              <h3 className="flex h-7 items-baseline gap-2 text-sm text-ink-3">
                In teamspace <span className="num">{members.length}</span>
              </h3>
              <MemberRows members={members} meId={meId} pending={pending} onRemove={remove} />
            </DropZone>
          </div>
          <UndoStatus status={status} />
          {errorLine}
        </Dialog>
      }
    >
      <TeamspaceDropTarget teamspaceId={teamspaceId} name={teamspaceName} pages={false}>
        <MemberRows members={members} meId={meId} pending={pending} onRemove={remove} onDragging={setDragging} />
      </TeamspaceDropTarget>
      {dragging && !open ? (
        <DropZone mime={MEMBER_MIME} onDrop={dropMember} className="flex h-11 items-center justify-center border border-line text-sm text-ink-2">
          Drop here to remove
        </DropZone>
      ) : null}
      <UndoStatus status={open ? null : status} />
      {open ? null : errorLine}
    </Section>
  );
}
